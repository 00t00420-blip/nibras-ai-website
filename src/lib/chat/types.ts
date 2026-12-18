/* ------------------------------------------------------------------ */
/* Wire protocol between the browser and POST /api/chat                */
/* ------------------------------------------------------------------ */

export const CHAT_ENDPOINT = "/api/chat";

export type Role = "user" | "assistant";

export interface WireMessage {
  role: Role;
  content: string;
}

export interface ChatRequestBody {
  messages: WireMessage[];
}

/** Events the server sends over its `text/event-stream` response. */
export type ChatStreamEvent =
  | { type: "delta"; text: string }
  | { type: "done"; finishReason: string }
  | { type: "error"; code: string; message: string };

/** JSON body of every non-streaming (failed) response. */
export interface ChatErrorBody {
  error: { code: string; message: string; retryAfter?: number };
}

/* ------------------------------------------------------------------ */
/* Conversations as kept in the browser                                */
/* ------------------------------------------------------------------ */

/**
 * How an assistant message ended when it did not finish normally:
 * - stopped:     the visitor pressed "stop"
 * - truncated:   the model hit its output limit
 * - interrupted: the connection failed part-way through
 */
export type MessageStatus = "stopped" | "truncated" | "interrupted";

export interface ChatMessage {
  id: string;
  role: Role;
  content: string;
  createdAt: number;
  status?: MessageStatus;
}

export interface Conversation {
  id: string;
  title: string;
  createdAt: number;
  updatedAt: number;
  messages: ChatMessage[];
}

export interface ChatFailure {
  code: string;
  message: string;
}

export interface ChatState {
  /** True once conversations have been loaded from browser storage. */
  ready: boolean;
  /** Newest first. */
  conversations: Conversation[];
  /** `null` means the "new chat" screen. */
  activeId: string | null;
  /** Replies currently being generated, keyed by conversation id. */
  streams: Record<string, { text: string }>;
  /** The last failed turn of each conversation, until it is retried. */
  errors: Record<string, ChatFailure>;
  /** A storage warning to show the visitor, if any. */
  notice: string | null;
  /** Local midnight, used to group conversations by date. */
  todayStart: number;
}
