import { LIMITS } from "../config/site";
import type { ChatErrorBody, ChatStreamEvent } from "../lib/chat/types";

interface ErrorSpec {
  status: number;
  /** Shown to the visitor. Never contains upstream details, keys or stack traces. */
  message: string;
  /** Append a "try again in …" hint built from the Retry-After value. */
  retryHint?: boolean;
}

const CATALOG = {
  // Problems with the incoming request
  method_not_allowed: { status: 405, message: "طريقة الطلب غير مدعومة." },
  forbidden_origin: { status: 403, message: "لا يُسمح باستخدام هذه الخدمة من موقع آخر." },
  unsupported_media_type: { status: 415, message: "صيغة الطلب غير مدعومة." },
  payload_too_large: { status: 413, message: "حجم الطلب أكبر من الحد المسموح." },
  invalid_request: { status: 400, message: "تعذّر فهم الطلب. حدّث الصفحة ثم حاول مجددًا." },
  message_too_long: {
    status: 413,
    message: `الرسالة أطول من الحد المسموح (${LIMITS.maxMessageChars} حرف). اختصرها أو قسّمها على أكثر من رسالة.`,
  },
  rate_limited: { status: 429, message: "أرسلت رسائل كثيرة خلال وقت قصير.", retryHint: true },

  // Problems with the server's own setup
  not_configured: {
    status: 503,
    message:
      "لم يُضبط مفتاح NanoRouter على الخادم بعد. أضف المتغيّر NROUTER_API_KEY في إعدادات البيئة ثم أعد نشر الموقع.",
  },
  invalid_api_key: {
    status: 502,
    message: "مفتاح NanoRouter غير صالح أو ملغى. على مالك الموقع تحديث قيمة NROUTER_API_KEY ثم إعادة النشر.",
  },
  forbidden: {
    status: 502,
    message: "حساب NanoRouter الحالي لا يملك صلاحية استخدام هذا النموذج. على مالك الموقع مراجعة قيمة NROUTER_MODEL.",
  },
  model_unavailable: {
    status: 502,
    message: "النموذج المحدّد غير متاح حاليًا. على مالك الموقع تحديث قيمة NROUTER_MODEL.",
  },

  // Problems reported by, or while talking to, the AI provider
  context_too_large: {
    status: 413,
    message: "المحادثة أطول مما تسمح به حدود النموذج الحالية. ابدأ محادثة جديدة أو اختصر رسالتك.",
  },
  upstream_rate_limited: {
    status: 429,
    message: "بلغ الموقع حدّ الاستخدام المتاح لدى مزوّد الذكاء الاصطناعي.",
    retryHint: true,
  },
  upstream_unavailable: { status: 503, message: "خدمة الذكاء الاصطناعي غير متاحة مؤقتًا.", retryHint: true },
  upstream_unreachable: {
    status: 502,
    message: "تعذّر على الخادم الاتصال بخدمة الذكاء الاصطناعي. حاول مجددًا بعد لحظات.",
  },
  upstream_timeout: { status: 504, message: "تأخّرت خدمة الذكاء الاصطناعي في الرد. حاول مجددًا." },
  upstream_error: { status: 502, message: "تعذّر الحصول على رد من خدمة الذكاء الاصطناعي. حاول مجددًا." },
  stream_interrupted: { status: 502, message: "انقطع الرد قبل اكتماله. حاول مجددًا." },
  empty_response: { status: 502, message: "لم يُرجِع النموذج أي نص. حاول مجددًا أو أعد صياغة سؤالك." },

  internal_error: { status: 500, message: "حدث خطأ غير متوقع في الخادم. حاول مجددًا." },
} as const satisfies Record<string, ErrorSpec>;

export type ChatErrorCode = keyof typeof CATALOG;

/** Arabic needs a different noun form for 1, 2, 3–10 and 11+. */
function countPhrase(n: number, one: string, two: string, few: string, many: string): string {
  if (n === 1) return one;
  if (n === 2) return two;
  return n <= 10 ? `${n} ${few}` : `${n} ${many}`;
}

function retryHint(seconds: number | undefined): string {
  if (!seconds) return "حاول مجددًا بعد قليل.";
  if (seconds > 3600) return "حاول مجددًا لاحقًا.";
  if (seconds >= 90) {
    const minutes = Math.round(seconds / 60);
    return `حاول مجددًا بعد ${countPhrase(minutes, "دقيقة واحدة", "دقيقتين", "دقائق", "دقيقة")}.`;
  }
  return `حاول مجددًا بعد ${countPhrase(seconds, "ثانية واحدة", "ثانيتين", "ثوانٍ", "ثانية")}.`;
}

/** A JSON error response for requests that fail before any text is streamed. */
export function errorResponse(
  code: ChatErrorCode,
  options: { retryAfter?: number; headers?: Record<string, string> } = {},
): Response {
  const spec: ErrorSpec = CATALOG[code];
  const retryAfter =
    options.retryAfter && options.retryAfter > 0 ? Math.ceil(options.retryAfter) : undefined;

  const body: ChatErrorBody = {
    error: {
      code,
      message: spec.retryHint ? `${spec.message} ${retryHint(retryAfter)}` : spec.message,
      ...(retryAfter ? { retryAfter } : {}),
    },
  };

  return Response.json(body, {
    status: spec.status,
    headers: {
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
      ...(retryAfter ? { "Retry-After": String(retryAfter) } : {}),
      ...options.headers,
    },
  });
}

/** The same catalogue, for failures that happen after streaming has begun. */
export function errorEvent(code: ChatErrorCode): ChatStreamEvent {
  return { type: "error", code, message: CATALOG[code].message };
}
