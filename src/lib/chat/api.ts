import { createSseParser } from "@/lib/sse";
import {
  CHAT_ENDPOINT,
  type ChatErrorBody,
  type ChatRequestBody,
  type ChatStreamEvent,
  type WireMessage,
} from "./types";

/** Give up when the server has sent nothing for this long (dead mobile connections never error on their own). */
const STALL_TIMEOUT_MS = 45_000;

const MESSAGES = {
  offline: "لا يوجد اتصال بالإنترنت. تحقّق من الشبكة ثم أعد المحاولة.",
  network: "تعذّر الاتصال بالخادم. تحقّق من اتصالك ثم أعد المحاولة.",
  timeout: "توقّف الخادم عن الاستجابة. أعد المحاولة.",
  interrupted: "انقطع الاتصال قبل اكتمال الرد.",
  generic: "حدث خطأ غير متوقع. أعد المحاولة.",
} as const;

export class ChatRequestError extends Error {
  readonly code: string;

  constructor(code: string, message: string) {
    super(message);
    this.name = "ChatRequestError";
    this.code = code;
  }
}

interface StreamChatOptions {
  messages: WireMessage[];
  /** Aborting this signal stops the request; `streamChat` then rejects with code "aborted". */
  signal: AbortSignal;
  onDelta: (text: string) => void;
}

/**
 * Sends the conversation to the server and reports the reply as it is written.
 * Resolves when the reply is complete; rejects with a `ChatRequestError` whose
 * message is ready to show to the visitor. Text delivered before a failure has
 * already been passed to `onDelta`, so the caller can keep it.
 */
export async function streamChat({ messages, signal, onDelta }: StreamChatOptions): Promise<{ finishReason: string }> {
  const controller = new AbortController();
  const abort = () => controller.abort();
  if (signal.aborted) throw new ChatRequestError("aborted", "");
  signal.addEventListener("abort", abort, { once: true });

  let stalled = false;
  let stallTimer: ReturnType<typeof setTimeout> | undefined;
  const expectActivity = () => {
    clearTimeout(stallTimer);
    stallTimer = setTimeout(() => {
      stalled = true;
      controller.abort();
    }, STALL_TIMEOUT_MS);
  };

  /** Explains a failed fetch/read: stopped by the visitor, stalled, or the network. */
  const transportError = (duringStream: boolean): ChatRequestError => {
    if (signal.aborted) return new ChatRequestError("aborted", "");
    if (stalled) return new ChatRequestError("timeout", MESSAGES.timeout);
    if (duringStream) return new ChatRequestError("stream_interrupted", MESSAGES.interrupted);
    const offline = typeof navigator !== "undefined" && navigator.onLine === false;
    return new ChatRequestError("network", offline ? MESSAGES.offline : MESSAGES.network);
  };

  try {
    expectActivity();

    let response: Response;
    try {
      const body: ChatRequestBody = { messages };
      response = await fetch(CHAT_ENDPOINT, {
        method: "POST",
        headers: { "Content-Type": "application/json", Accept: "text/event-stream" },
        body: JSON.stringify(body),
        signal: controller.signal,
      });
    } catch {
      throw transportError(false);
    }

    if (!response.ok) throw await errorFromResponse(response);

    const outcome: { finishReason: string | null; error: ChatRequestError | null } = {
      finishReason: null,
      error: null,
    };
    const parser = createSseParser((data) => {
      let event: ChatStreamEvent;
      try {
        event = JSON.parse(data) as ChatStreamEvent;
      } catch {
        return;
      }
      if (event.type === "delta") onDelta(event.text);
      else if (event.type === "done") outcome.finishReason = event.finishReason;
      else if (event.type === "error") outcome.error = new ChatRequestError(event.code, event.message || MESSAGES.generic);
    });

    try {
      if (response.body) {
        const reader = response.body.getReader();
        const decoder = new TextDecoder();
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          expectActivity();
          // `stream: true` keeps multi-byte characters intact across chunk boundaries.
          parser.feed(decoder.decode(value, { stream: true }));
        }
        parser.feed(decoder.decode());
      } else {
        parser.feed(await response.text());
      }
      parser.end();
    } catch {
      throw transportError(true);
    }

    if (outcome.error) throw outcome.error;
    // The stream closed without a final status: the function was cut off.
    if (outcome.finishReason === null) throw new ChatRequestError("stream_interrupted", MESSAGES.interrupted);
    return { finishReason: outcome.finishReason };
  } finally {
    clearTimeout(stallTimer);
    signal.removeEventListener("abort", abort);
  }
}

async function errorFromResponse(response: Response): Promise<ChatRequestError> {
  try {
    const body = (await response.json()) as Partial<ChatErrorBody>;
    if (body.error && typeof body.error.message === "string" && body.error.message) {
      return new ChatRequestError(String(body.error.code ?? "error"), body.error.message);
    }
  } catch {
    // Not one of our JSON errors — e.g. an error page from the hosting platform.
  }

  const { status } = response;
  if (status === 429) {
    return new ChatRequestError("rate_limited", "أرسلت رسائل كثيرة خلال وقت قصير. انتظر قليلًا ثم أعد المحاولة.");
  }
  if (status === 404) {
    return new ChatRequestError("not_found", "خدمة المحادثة غير موجودة على الخادم. تأكّد من اكتمال نشر الموقع.");
  }
  if (status === 502 || status === 503 || status === 504) {
    return new ChatRequestError("unavailable", "الخادم غير متاح مؤقتًا أو تأخّر في الرد. أعد المحاولة.");
  }
  return new ChatRequestError("http_error", `حدث خطأ غير متوقع (${status}). أعد المحاولة.`);
  }
