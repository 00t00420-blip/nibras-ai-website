/**
 * Site-wide settings shared by the browser and the server.
 *
 * Nothing in this file is secret. Secrets (the NanoRouter API key) live only in
 * server environment variables — see `src/server/config.ts`.
 */

export const SITE = {
  name: "نبراس",
  latinName: "Nibras",
  tagline: "مساعدك الذكي",
  description:
    "مساعد ذكاء اصطناعي للمحادثة والكتابة والبرمجة والترجمة والتلخيص، يجيبك باللغة التي تكتب بها.",
} as const;

/** Browser storage key that remembers the light/dark choice. */
export const THEME_STORAGE_KEY = "nibras.theme";

export const LIMITS = {
  /** Longest single message a visitor may send, in characters. Enforced in the composer and on the server. */
  maxMessageChars: 6000,
  /**
   * Upper bounds on the history the browser attaches to each request.
   * The server applies its own, stricter context budget on top of these.
   */
  clientHistoryMessages: 40,
  clientHistoryChars: 60_000,
} as const;

/** Starter prompts shown on the empty chat screen. */
export const SUGGESTIONS = [
  {
    id: "write",
    label: "كتابة",
    prompt: "اكتب رسالة بريد إلكتروني رسمية ومهذبة أطلب فيها إجازة لمدة أسبوع.",
  },
  {
    id: "code",
    label: "برمجة",
    prompt: "اكتب دالة بلغة Python تتحقق مما إذا كانت الكلمة متناظرة (Palindrome)، مع شرح مختصر.",
  },
  {
