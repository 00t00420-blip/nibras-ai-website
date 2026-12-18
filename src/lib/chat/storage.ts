import type { ChatMessage, Conversation } from "./types";

/**
 * Conversations are kept in this browser's localStorage, one entry per
 * conversation. Nothing is stored on a server, so no database or account is
 * needed — and each visitor sees only their own chats.
 *
 * Browser storage can be unavailable (private mode, blocked site data) or full,
 * so every function here fails softly and reports what happened.
 */

const CONVERSATION_PREFIX = "nibras.chat.v1.";
const ACTIVE_KEY = "nibras.active";

export type SaveResult = { ok: true } | { ok: false; reason: "quota" | "unavailable" };

function getStorage(kind: "local" | "session"): Storage | null {
  try {
    return kind === "local" ? window.localStorage : window.sessionStorage;
  } catch {
    return null; // merely touching the property can throw when site data is blocked
  }
}

function isMessage(value: unknown): value is ChatMessage {
  if (typeof value !== "object" || value === null) return false;
  const message = value as Record<string, unknown>;
  return (
    typeof message.id === "string" &&
    (message.role === "user" || message.role === "assistant") &&
    typeof message.content === "string" &&
    typeof message.createdAt === "number"
  );
}

function isConversation(value: unknown): value is Conversation {
  if (typeof value !== "object" || value === null) return false;
  const conversation = value as Record<string, unknown>;
  return (
    typeof conversation.id === "string" &&
    typeof conversation.title === "string" &&
    typeof conversation.createdAt === "number" &&
    typeof conversation.updatedAt === "number" &&
    Array.isArray(conversation.messages) &&
    conversation.messages.every(isMessage)
  );
}

function isQuotaError(error: unknown): boolean {
  return (
    error instanceof DOMException &&
    (error.name === "QuotaExceededError" || error.name === "NS_ERROR_DOM_QUOTA_REACHED")
  );
}

export function isConversationKey(key: string | null): key is string {
  return key !== null && key.startsWith(CONVERSATION_PREFIX);
}

export function conversationIdFromKey(key: string): string {
  return key.slice(CONVERSATION_PREFIX.length);
}

/** Returns `null` for missing or damaged entries instead of throwing. */
export function parseConversation(raw: string | null): Conversation | null {
  if (!raw) return null;
  try {
    const value: unknown = JSON.parse(raw);
    return isConversation(value) ? value : null;
  } catch {
    return null;
  }
}

export function loadConversations(): { conversations: Conversation[]; available: boolean } {
  const storage = getStorage("local");
  if (!storage) return { conversations: [], available: false };

  const conversations: Conversation[] = [];
  try {
    for (let index = 0; index < storage.length; index++) {
      const key = storage.key(index);
      if (!isConversationKey(key)) continue;
      const conversation = parseConversation(storage.getItem(key));
      if (conversation) conversations.push(conversation);
    }
  } catch {
    return { conversations: [], available: false };
  }
  conversations.sort((a, b) => b.updatedAt - a.updatedAt);
  return { conversations, available: true };
}

export function saveConversation(conversation: Conversation): SaveResult {
  const storage = getStorage("local");
  if (!storage) return { ok: false, reason: "unavailable" };
  try {
    storage.setItem(CONVERSATION_PREFIX + conversation.id, JSON.stringify(conversation));
    return { ok: true };
  } catch (error) {
    return { ok: false, reason: isQuotaError(error) ? "quota" : "unavailable" };
  }
}

export function removeConversation(id: string): void {
  try {
    getStorage("local")?.removeItem(CONVERSATION_PREFIX + id);
  } catch {
    // Nothing useful to do.
  }
}

export function clearConversations(): void {
  const storage = getStorage("local");
  if (!storage) return;
  try {
    const keys: string[] = [];
    for (let index = 0; index < storage.length; index++) {
      const key = storage.key(index);
      if (isConversationKey(key)) keys.push(key);
    }
    for (const key of keys) storage.removeItem(key);
  } catch {
    // Nothing useful to do.
  }
}

/** The open conversation is remembered per tab, so a reload returns to it. */
export function readActiveId(): string | null {
  try {
    return getStorage("session")?.getItem(ACTIVE_KEY) ?? null;
  } catch {
    return null;
  }
}

export function writeActiveId(id: string | null): void {
  try {
    const storage = getStorage("session");
    if (!storage) return;
    if (id) storage.setItem(ACTIVE_KEY, id);
    else storage.removeItem(ACTIVE_KEY);
  } catch {
    // Nothing useful to do.
  }
}
