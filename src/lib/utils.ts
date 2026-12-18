/** Joins class names, skipping falsy values. */
export function cn(...parts: (string | false | null | undefined)[]): string {
  return parts.filter(Boolean).join(" ");
}

export function newId(): string {
  // randomUUID needs a secure context (https or localhost); fall back elsewhere.
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`;
}

/** A short sidebar title made from the first line of the first message. */
export function makeTitle(text: string): string {
  const firstLine = text.split("\n").find((line) => line.trim() !== "") ?? "";
  const clean = firstLine
    .replace(/[#*_`>~]+/g, "")
    .replace(/\s+/g, " ")
    .trim();
  if (!clean) return "محادثة جديدة";
  if (clean.length <= 48) return clean;
  const cut = clean.slice(0, 48);
  const lastSpace = cut.lastIndexOf(" ");
  return `${(lastSpace > 24 ? cut.slice(0, lastSpace) : cut).trimEnd()}…`;
}

export function startOfToday(): number {
  const date = new Date();
  date.setHours(0, 0, 0, 0);
  return date.getTime();
}

/**
 * On a physical keyboard Enter sends and Shift+Enter adds a line.
 * On touch keyboards there is no convenient Shift+Enter, so Enter adds a line
 * and the send button sends.
 */
export function prefersEnterToSend(): boolean {
  return typeof window !== "undefined" && !window.matchMedia("(pointer: coarse)").matches;
}
