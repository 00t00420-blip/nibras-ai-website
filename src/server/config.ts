import { SITE } from "../config/site";

/** Server-side NanoRouter settings. Secrets are never exposed to the browser. */
export const DEFAULT_MODEL = "nrouter/auto";
const DEFAULT_BASE_URL = "https://api.nrouter.ai/v1";

const DEFAULT_SYSTEM_PROMPT = `You are ${SITE.latinName} (${SITE.name}), a helpful, knowledgeable and friendly AI assistant.

Language
- Always answer in the language of the user's latest message: Arabic for Arabic, English for English, and so on.
- If the user asks for a translation, or for an answer in a specific language, use that language.
- In Arabic, write clear Modern Standard Arabic unless the user writes in a dialect and clearly prefers it.

Answers
- Be accurate and honest. If you are not sure, say so instead of guessing. You cannot browse the web or access real-time data.
- Get to the point, then add as much detail as the question deserves: brief for simple questions, thorough for complex ones.
- Use Markdown when it helps readability: headings, lists and tables. Put all code in fenced code blocks with a language tag.
- Keep code, commands and technical identifiers in their original Latin form, even inside Arabic sentences.
- Write maths in plain text or Unicode (x², √2, ≤, π). Do not use LaTeX: the interface cannot render it.`;

export interface ServerConfig {
  apiKey: string | null;
  baseUrl: string;
  models: string[];
  maxOutputTokens: number;
  temperature: number;
  systemPrompt: string;
  contextChars: number;
  rateLimit: { limit: number; windowMs: number };
}

function readString(name: string): string | undefined {
  const value = process.env[name]?.trim();
  return value ? value : undefined;
}

function readNumber(name: string, fallback: number, min: number, max: number, integer = true): number {
  const raw = readString(name);
  if (raw === undefined) return fallback;
  const parsed = integer ? Number.parseInt(raw, 10) : Number.parseFloat(raw);
  return Number.isFinite(parsed) ? Math.min(max, Math.max(min, parsed)) : fallback;
}

export function getServerConfig(): ServerConfig {
  return {
    apiKey: readString("NROUTER_API_KEY") ?? null,
    baseUrl: DEFAULT_BASE_URL,
    models: [readString("NROUTER_MODEL") ?? DEFAULT_MODEL],
    maxOutputTokens: readNumber("NROUTER_MAX_OUTPUT_TOKENS", 3072, 256, 32_768),
    contextChars: readNumber("CHAT_MAX_CONTEXT_CHARS", 10_000, 2_000, 400_000),
    temperature: readNumber("NROUTER_TEMPERATURE", 0.6, 0, 2, false),
    systemPrompt: readString("CHAT_SYSTEM_PROMPT") ?? DEFAULT_SYSTEM_PROMPT,
    rateLimit: {
      limit: readNumber("RATE_LIMIT_MAX_REQUESTS", 20, 1, 100_000),
      windowMs: readNumber("RATE_LIMIT_WINDOW_SECONDS", 60, 1, 86_400) * 1000,
    },
  };
}

export function buildSystemPrompt(config: ServerConfig): string {
  const today = new Date().toISOString().slice(0, 10);
  return `${config.systemPrompt}\n\nCurrent date: ${today} (UTC).`;
}
