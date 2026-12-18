import type { ServerConfig } from "./config";
import type { ChatErrorCode } from "./errors";

export interface ProviderMessage {
  role: "system" | "user" | "assistant";
  content: string;
}

export interface ProviderRequest {
  model: string;
  messages: ProviderMessage[];
  maxTokens: number;
}

export interface UpstreamFailure {
  code: ChatErrorCode;
  /** Seconds, when NanoRouter says how long to wait. */
  retryAfter?: number;
}

export type UpstreamResult =
  | { status: "ok"; body: ReadableStream<Uint8Array>; cancel: () => void }
  | { status: "failed"; failure: UpstreamFailure }
  /** The visitor went away before NanoRouter answered. */
  | { status: "aborted" };

/**
 * Starts a streaming chat completion.
 *
 * This is the only place the API key is used. It travels in the Authorization
 * header of a server-to-server request and is never logged or returned.
 */
export async function openProviderStream(
  config: ServerConfig,
  request: ProviderRequest,
  clientSignal: AbortSignal,
  timeoutMs: number,
): Promise<UpstreamResult> {
  const controller = new AbortController();
  const cancel = () => controller.abort();
  if (clientSignal.aborted) return { status: "aborted" };
  clientSignal.addEventListener("abort", cancel, { once: true });

  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, timeoutMs);

  try {
    const response = await fetch(`${config.baseUrl}/chat/completions`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${config.apiKey}`,
        "Content-Type": "application/json",
        Accept: "text/event-stream",
      },
      body: JSON.stringify({
        model: request.model,
        messages: request.messages,
        stream: true,
        temperature: config.temperature,
        max_tokens: request.maxTokens,
      }),
      signal: controller.signal,
      cache: "no-store",
    });

    if (response.ok && response.body) {
      // Keep the abort listener attached: it cancels the stream if the visitor leaves.
      return { status: "ok", body: response.body, cancel };
    }

    clientSignal.removeEventListener("abort", cancel);
    return { status: "failed", failure: await classifyFailure(response, request.model) };
  } catch {
    clientSignal.removeEventListener("abort", cancel);
    if (clientSignal.aborted) return { status: "aborted" };
    console.error("[chat] Could not reach NanoRouter", { model: request.model, timedOut });
    return { status: "failed", failure: { code: timedOut ? "upstream_timeout" : "upstream_unreachable" } };
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Turns a failed NanoRouter response into one of our own error codes.
 * The upstream message goes to the server log only — it can contain account
 * identifiers that visitors have no business seeing.
 */
async function classifyFailure(response: Response, model: string): Promise<UpstreamFailure> {
  const { status } = response;
  let code = "";
  let message = "";
  try {
    const parsed = JSON.parse(await response.text()) as { error?: { code?: unknown; message?: unknown } };
    if (typeof parsed.error?.code === "string") code = parsed.error.code;
    if (typeof parsed.error?.message === "string") message = parsed.error.message;
  } catch {
    // Not JSON: classify by status alone.
  }

  console.error("[chat] NanoRouter request failed", { status, code, model, message: message.slice(0, 300) });

  const detail = `${code} ${message}`.toLowerCase();
  const retryAfter = parseRetryAfter(response.headers.get("retry-after"));

  if (status === 401) return { code: "invalid_api_key" };
  // NanoRouter answers 413 when one request alone exceeds the per-minute token limit.
  if (status === 413 || /context_length|too large|reduce the length|maximum context/.test(detail)) {
    return { code: "context_too_large" };
  }
  if (status === 429) return { code: "upstream_rate_limited", retryAfter };
  if (status === 404 || /model_not_found|decommissioned|does not exist/.test(detail)) {
    return { code: "model_unavailable" };
  }
  if (status === 403) return { code: "forbidden" };
  if (status >= 500 || status === 498) return { code: "upstream_unavailable", retryAfter };
  // Anything else (typically 400: the request itself was rejected).
  return { code: "upstream_error" };
}

function parseRetryAfter(value: string | null): number | undefined {
  if (!value) return undefined;
  const seconds = Number(value);
  if (Number.isFinite(seconds)) return seconds > 0 ? Math.ceil(seconds) : undefined;
  const date = Date.parse(value);
  if (Number.isNaN(date)) return undefined;
  const wait = Math.ceil((date - Date.now()) / 1000);
  return wait > 0 ? wait : undefined;
}

/**
 * Removes a leading `<think>…</think>` block from streamed text.
 *
 * Some reasoning models put their private reasoning inline, at the start of the
 * answer. The tags can be split across chunks, so text is held back until it is
 * clear whether the answer starts with one.
 */
export function createReasoningFilter() {
  const OPEN = "<think>";
  const CLOSE = "</think>";
  let state: "undecided" | "reasoning" | "answer" = "undecided";
  let held = "";

  return {
    /** Returns the part of `text` that should be shown. */
    push(text: string): string {
      if (state === "answer") return text;
      held += text;

      if (state === "undecided") {
        const start = held.trimStart();
        const couldBeTag = start.length < OPEN.length ? OPEN.startsWith(start) : start.startsWith(OPEN);
        if (!couldBeTag) {
          state = "answer";
          const visible = held;
          held = "";
          return visible;
        }
        if (start.length < OPEN.length) return ""; // need more text to decide
        state = "reasoning";
        held = start.slice(OPEN.length);
      }

      const end = held.indexOf(CLOSE);
      if (end === -1) {
        // Drop the reasoning, keeping just enough to recognise a split closing tag.
        held = held.slice(-(CLOSE.length - 1));
        return "";
      }
      state = "answer";
      const visible = held.slice(end + CLOSE.length).trimStart();
      held = "";
      return visible;
    },
    /** Call at the end of the stream: text still awaiting a decision is ordinary text. */
    flush(): string {
      if (state !== "undecided") return "";
      const visible = held;
      held = "";
      return visible;
    },
  };
}
