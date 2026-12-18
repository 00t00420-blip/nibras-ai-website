import { LIMITS } from "../config/site";
import type { ChatStreamEvent, WireMessage } from "../lib/chat/types";
import { createSseParser } from "../lib/sse";
import { buildSystemPrompt, getServerConfig } from "./config";
import { errorEvent, errorResponse, type ChatErrorCode } from "./errors";
import { createReasoningFilter, openProviderStream, type ProviderMessage, type UpstreamFailure } from "./provider";
import { takeRateLimitToken } from "./rate-limit";

/**
 * POST /api/chat — the only door between the browser and NanoRouter.
 *
 * Written against the standard Request/Response API so the same code runs as a
 * Netlify Function (`netlify/functions/chat.mts`) and as a Next.js route
 * (`src/app/api/chat/route.ts`).
 */

const MAX_BODY_BYTES = 256 * 1024;
const MAX_REQUEST_MESSAGES = 60;
const MAX_UPSTREAM_ATTEMPTS = 3;
const CONNECT_TIMEOUT_MS = 20_000;
/** Netlify stops synchronous functions after 60 seconds; finish cleanly before that. */
const TOTAL_BUDGET_MS = 50_000;

/** Failures where a different model has a real chance of succeeding. */
const TRY_FALLBACK_MODEL: ReadonlySet<ChatErrorCode> = new Set<ChatErrorCode>([
  "upstream_rate_limited",
  "upstream_unavailable",
  "model_unavailable",
  "forbidden",
]);

const STREAM_HEADERS = {
  "Content-Type": "text/event-stream; charset=utf-8",
  // "no-transform" also keeps proxies from buffering the stream to compress it.
  "Cache-Control": "no-cache, no-store, no-transform",
  "X-Accel-Buffering": "no",
  "X-Content-Type-Options": "nosniff",
};

export async function handleChatRequest(request: Request): Promise<Response> {
  try {
    return await respond(request);
  } catch (error) {
    console.error("[chat] Unexpected error:", error instanceof Error ? error.message : error);
    return errorResponse("internal_error");
  }
}

async function respond(request: Request): Promise<Response> {
  const startedAt = Date.now();
  const timeLeft = () => TOTAL_BUDGET_MS - (Date.now() - startedAt);

  if (request.method !== "POST") {
    return errorResponse("method_not_allowed", { headers: { Allow: "POST" } });
  }
  // Browsers label every request with where it came from. Pages on other sites
  // may not spend this site's quota. (No CORS headers are sent either.)
  if (request.headers.get("sec-fetch-site") === "cross-site") {
    return errorResponse("forbidden_origin");
  }

  const config = getServerConfig();
  if (!config.apiKey) return errorResponse("not_configured");

  const rate = takeRateLimitToken(clientKey(request), config.rateLimit.limit, config.rateLimit.windowMs);
  if (!rate.allowed) return errorResponse("rate_limited", { retryAfter: rate.retryAfter });

  const parsed = await readMessages(request);
  if ("error" in parsed) return errorResponse(parsed.error);

  const system: ProviderMessage = { role: "system", content: buildSystemPrompt(config) };
  let modelIndex = 0;
  let reduced = false;
  let failure: UpstreamFailure = { code: "upstream_error" };
  /** What went wrong with the main model — more useful to report than the fallback's failure. */
  let primaryFailure: UpstreamFailure | null = null;

  for (let attempt = 0; attempt < MAX_UPSTREAM_ATTEMPTS; attempt++) {
    if (timeLeft() < 3_000) {
      failure = { code: "upstream_timeout" };
      break;
    }

    const result = await openProviderStream(
      config,
      {
        model: config.models[modelIndex],
        messages: [
          system,
          ...selectContext(parsed.messages, reduced ? Math.floor(config.contextChars / 2) : config.contextChars),
        ],
        maxTokens: reduced ? Math.max(256, Math.floor(config.maxOutputTokens / 2)) : config.maxOutputTokens,
      },
      request.signal,
      Math.min(CONNECT_TIMEOUT_MS, timeLeft()),
    );

    if (result.status === "ok") {
      return new Response(relayStream(result.body, result.cancel, Math.max(5_000, timeLeft())), {
        status: 200,
        headers: STREAM_HEADERS,
      });
    }
    if (result.status === "aborted") return new Response(null, { status: 499 });

    failure = result.failure;
    if (modelIndex === 0) primaryFailure = failure;

    // Too big for the model's per-minute allowance: retry once with less history
    // and a shorter answer.
    if (failure.code === "context_too_large" && !reduced) {
      reduced = true;
      continue;
    }
    if (TRY_FALLBACK_MODEL.has(failure.code) && modelIndex + 1 < config.models.length) {
      modelIndex++;
      continue;
    }
    break;
  }

  const reported = primaryFailure ?? failure;
  return errorResponse(reported.code, { retryAfter: reported.retryAfter });
}

/** Netlify provides the real client address; elsewhere fall back to proxy headers. */
function clientKey(request: Request): string {
  const { headers } = request;
  const address =
    headers.get("x-nf-client-connection-ip") ??
    headers.get("x-forwarded-for")?.split(",")[0] ??
    headers.get("x-real-ip");
  return address?.trim() || "unknown";
}

async function readMessages(request: Request): Promise<{ messages: WireMessage[] } | { error: ChatErrorCode }> {
  if (!(request.headers.get("content-type") ?? "").toLowerCase().includes("application/json")) {
    return { error: "unsupported_media_type" };
  }
  if (Number(request.headers.get("content-length")) > MAX_BODY_BYTES) return { error: "payload_too_large" };

  let body: unknown;
  try {
    const raw = await request.text();
    if (raw.length > MAX_BODY_BYTES) return { error: "payload_too_large" };
    body = JSON.parse(raw);
  } catch {
    return { error: "invalid_request" };
  }

  const list = (body as { messages?: unknown } | null)?.messages;
  if (!Array.isArray(list) || list.length === 0) return { error: "invalid_request" };

  // Only "user" and "assistant" turns are accepted: the system prompt is set on
  // the server and cannot be supplied by the browser.
  const messages: WireMessage[] = [];
  for (const item of list.slice(-MAX_REQUEST_MESSAGES) as unknown[]) {
    const { role, content } = (item ?? {}) as { role?: unknown; content?: unknown };
    if ((role !== "user" && role !== "assistant") || typeof content !== "string") {
      return { error: "invalid_request" };
    }
    const text = content.trim();
    if (text) messages.push({ role, content: text });
  }

  const latest = messages[messages.length - 1];
  if (!latest || latest.role !== "user") return { error: "invalid_request" };
  if (latest.content.length > LIMITS.maxMessageChars) return { error: "message_too_long" };
  return { messages };
}

/**
 * Keeps the newest messages that fit the character budget, so long
 * conversations keep working: the oldest turns quietly drop out of context.
 * The latest message is always kept.
 */
export function selectContext(messages: WireMessage[], budgetChars: number): WireMessage[] {
  const selected: WireMessage[] = [];
  let used = 0;
  for (let i = messages.length - 1; i >= 0; i--) {
    used += messages[i].content.length;
    if (selected.length > 0 && used > budgetChars) break;
    selected.push(messages[i]);
  }
  selected.reverse();
  while (selected.length > 1 && selected[0].role !== "user") selected.shift();
  return selected;
}

interface ProviderStreamChunk {
  choices?: { delta?: { content?: string | null }; finish_reason?: string | null }[];
  error?: unknown;
}

/**
 * Re-emits NanoRouter's stream in our own minimal format: only visible answer text
 * and a final status. Upstream ids, usage data, reasoning and raw error text
 * never reach the browser.
 */
function relayStream(
  upstream: ReadableStream<Uint8Array>,
  cancelUpstream: () => void,
  deadlineMs: number,
): ReadableStream<Uint8Array> {
  const encoder = new TextEncoder();
  let clientGone = false;

  return new ReadableStream<Uint8Array>({
    async start(controller) {
      const emit = (event: ChatStreamEvent) => {
        if (clientGone) return;
        try {
          controller.enqueue(encoder.encode(`data: ${JSON.stringify(event)}\n\n`));
        } catch {
          clientGone = true;
        }
      };

      let timedOut = false;
      const deadline = setTimeout(() => {
        timedOut = true;
        cancelUpstream();
      }, deadlineMs);

      const reader = upstream.getReader();
      const decoder = new TextDecoder();
      const answer = createReasoningFilter();
      let pending = "";
      let sentChars = 0;
      let finishReason: string | null = null;
      let upstreamFailed = false;

      const parser = createSseParser((data) => {
        if (data === "[DONE]") return;
        let chunk: ProviderStreamChunk;
        try {
          chunk = JSON.parse(data) as ProviderStreamChunk;
        } catch {
          return;
        }
        if (chunk.error) {
          console.error("[chat] NanoRouter reported an error mid-stream");
          upstreamFailed = true;
          return;
        }
        const choice = chunk.choices?.[0];
        if (!choice) return;
        if (typeof choice.delta?.content === "string") pending += answer.push(choice.delta.content);
        if (choice.finish_reason) finishReason = choice.finish_reason;
      });

      // One event per network chunk, however many tokens it carried.
      const flush = () => {
        if (!pending) return;
        sentChars += pending.length;
        emit({ type: "delta", text: pending });
        pending = "";
      };

      try {
        while (!upstreamFailed && !clientGone) {
          const { done, value } = await reader.read();
          if (done) break;
          parser.feed(decoder.decode(value, { stream: true }));
          flush();
        }
        parser.feed(decoder.decode());
        parser.end();
        pending += answer.flush();
        flush();

        if (upstreamFailed) emit(errorEvent("upstream_unavailable"));
        else if (sentChars === 0) emit(errorEvent("empty_response"));
        else if (finishReason === null) emit(errorEvent("stream_interrupted"));
        else emit({ type: "done", finishReason });
      } catch {
        flush();
        if (timedOut) {
          // Out of time: keep what was written and mark the reply as cut short.
          emit(sentChars > 0 ? { type: "done", finishReason: "timeout" } : errorEvent("upstream_timeout"));
        } else if (!clientGone) {
          console.error("[chat] Stream from NanoRouter was interrupted");
          emit(errorEvent("stream_interrupted"));
        }
      } finally {
        clearTimeout(deadline);
        cancelUpstream();
        if (!clientGone) {
          try {
            controller.close();
          } catch {
            // Already closed by the runtime.
          }
        }
      }
    },
    // The visitor pressed "stop" or closed the page: stop paying for tokens.
    cancel() {
      clientGone = true;
      cancelUpstream();
    },
  });
    }
