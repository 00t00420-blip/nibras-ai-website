"use client";

import { useSyncExternalStore } from "react";
import { LIMITS } from "@/config/site";
import { makeTitle, newId, startOfToday } from "@/lib/utils";
import { ChatRequestError, streamChat } from "./api";
import * as storage from "./storage";
import type { ChatFailure, ChatMessage, ChatState, Conversation, MessageStatus, WireMessage } from "./types";

/**
 * All chat state and behaviour, outside React.
 *
 * Components subscribe to just the slice they need (`useChatStore`), so a reply
 * that is streaming in re-renders only the message being written — not the
 * sidebar or the rest of the conversation.
 */

const INITIAL_STATE: ChatState = {
  ready: false,
  conversations: [],
  activeId: null,
  streams: {},
  errors: {},
  notice: null,
  todayStart: 0,
};

const NOTICES = {
  quota:
    "امتلأت مساحة التخزين في المتصفح، ولن تُحفظ الرسائل الجديدة. احذف بعض المحادثات القديمة لتحرير مساحة.",
  unavailable: "تعذّر الوصول إلى تخزين المتصفح، لذا لن تبقى المحادثات بعد إغلاق الصفحة.",
} as const;

/** How often streamed text is pushed to the screen. */
const STREAM_RENDER_INTERVAL_MS = 40;

function upsert(list: Conversation[], conversation: Conversation): Conversation[] {
  return [conversation, ...list.filter((item) => item.id !== conversation.id)].sort(
    (a, b) => b.updatedAt - a.updatedAt,
  );
}

function without<T>(record: Record<string, T>, key: string): Record<string, T> {
  if (!(key in record)) return record;
  const copy = { ...record };
  delete copy[key];
  return copy;
}

/** The most recent messages, newest kept first, within the request size bounds. */
function toWireMessages(messages: ChatMessage[]): WireMessage[] {
  const selected: WireMessage[] = [];
  let chars = 0;
  for (let i = messages.length - 1; i >= 0 && selected.length < LIMITS.clientHistoryMessages; i--) {
    const { role, content } = messages[i];
    if (!content.trim()) continue;
    chars += content.length;
    if (selected.length > 0 && chars > LIMITS.clientHistoryChars) break;
    selected.push({ role, content });
  }
  return selected.reverse();
}

function createChatStore() {
  let state = INITIAL_STATE;
  let initialized = false;
  const listeners = new Set<() => void>();
  /** One in-flight request per conversation, so separate chats can generate at the same time. */
  const requests = new Map<string, AbortController>();

  const setState = (update: (current: ChatState) => ChatState) => {
    const next = update(state);
    if (next === state) return;
    state = next;
    listeners.forEach((listener) => listener());
  };

  const find = (id: string) => state.conversations.find((conversation) => conversation.id === id);

  const persist = (conversation: Conversation) => {
    const result = storage.saveConversation(conversation);
    if (result.ok) return;
    const notice = NOTICES[result.reason];
    setState((current) => (current.notice === notice ? current : { ...current, notice }));
  };

  const replace = (conversation: Conversation) => {
    setState((current) => ({
      ...current,
      conversations: current.conversations.map((item) => (item.id === conversation.id ? conversation : item)),
    }));
    persist(conversation);
  };

  /** Another tab changed a conversation: mirror it here. */
  const onStorageChange = (event: StorageEvent) => {
    if (event.key === null) {
      // Storage was cleared elsewhere.
      requests.forEach((request) => request.abort());
      setState((current) => ({ ...current, conversations: [], activeId: null, errors: {} }));
      return;
    }
    if (!storage.isConversationKey(event.key)) return;
    const id = storage.conversationIdFromKey(event.key);
    if (requests.has(id)) return; // this tab is writing to it right now
    const incoming = storage.parseConversation(event.newValue);
    setState((current) =>
      incoming
        ? { ...current, conversations: upsert(current.conversations, incoming) }
        : {
            ...current,
            conversations: current.conversations.filter((item) => item.id !== id),
            activeId: current.activeId === id ? null : current.activeId,
          },
    );
  };

  function init(): void {
    if (initialized || typeof window === "undefined") return;
    initialized = true;
    const { conversations, available } = storage.loadConversations();
    const lastOpen = storage.readActiveId();
    setState((current) => ({
      ...current,
      ready: true,
      conversations,
      activeId: lastOpen && conversations.some((item) => item.id === lastOpen) ? lastOpen : null,
      notice: available ? null : NOTICES.unavailable,
      todayStart: startOfToday(),
    }));
    window.addEventListener("storage", onStorageChange);
  }

  async function generate(conversationId: string): Promise<void> {
    const conversation = find(conversationId);
    if (!conversation || requests.has(conversationId)) return;

    const request = new AbortController();
    requests.set(conversationId, request);
    // Set synchronously, in the same tick as the user's message, so the UI goes
    // straight to the "writing" state.
    setState((current) => ({
      ...current,
      streams: { ...current.streams, [conversationId]: { text: "" } },
      errors: without(current.errors, conversationId),
    }));

    let text = "";
    let renderTimer: ReturnType<typeof setTimeout> | undefined;
    const render = () => {
      renderTimer = undefined;
      setState((current) =>
        conversationId in current.streams
          ? { ...current, streams: { ...current.streams, [conversationId]: { text } } }
          : current,
      );
    };

    let status: MessageStatus | undefined;
    let failure: ChatFailure | null = null;
    try {
      const { finishReason } = await streamChat({
        messages: toWireMessages(conversation.messages),
        signal: request.signal,
        onDelta: (delta) => {
          text += delta;
          renderTimer ??= setTimeout(render, STREAM_RENDER_INTERVAL_MS);
        },
      });
      if (finishReason === "length" || finishReason === "timeout") status = "truncated";
    } catch (error) {
      if (error instanceof ChatRequestError && error.code === "aborted") {
        status = "stopped";
      } else {
        status = "interrupted";
        failure =
          error instanceof ChatRequestError
            ? { code: error.code, message: error.message }
            : { code: "unknown", message: "حدث خطأ غير متوقع. أعد المحاولة." };
      }
    } finally {
      clearTimeout(renderTimer);
      requests.delete(conversationId);
    }

    // Commit the reply and leave the "writing" state in a single update, so the
    // message never flickers. Partial text is kept even when the turn failed.
    const content = text.trim();
    let saved: Conversation | undefined;
    setState((current) => {
      const target = current.conversations.find((item) => item.id === conversationId);
      let conversations = current.conversations;
      if (target && content) {
        const now = Date.now();
        const message: ChatMessage = {
          id: newId(),
          role: "assistant",
          content,
          createdAt: now,
          ...(status ? { status } : {}),
        };
        saved = { ...target, messages: [...target.messages, message], updatedAt: now };
        conversations = upsert(conversations, saved);
      }
      return {
        ...current,
        conversations,
        streams: without(current.streams, conversationId),
        errors: target && failure ? { ...current.errors, [conversationId]: failure } : current.errors,
      };
    });
    if (saved) persist(saved);
  }

  return {
    subscribe(listener: () => void): () => void {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    getState: (): ChatState => state,
    init,

    /** `null` opens the "new chat" screen. */
    selectConversation(id: string | null): void {
      const target = id !== null && find(id) ? id : null;
      if (state.activeId === target) return;
      setState((current) => ({ ...current, activeId: target }));
      storage.writeActiveId(target);
    },

    /** Sends a message in the open conversation, creating one if none is open. */
    sendMessage(text: string): void {
      init();
      const content = text.trim();
      if (!content || content.length > LIMITS.maxMessageChars) return;
      const open = state.activeId ? find(state.activeId) : undefined;
      if (open && requests.has(open.id)) return;

      const now = Date.now();
      const message: ChatMessage = { id: newId(), role: "user", content, createdAt: now };
      const conversation: Conversation = open
        ? { ...open, messages: [...open.messages, message], updatedAt: now }
        : { id: newId(), title: makeTitle(content), createdAt: now, updatedAt: now, messages: [message] };

      setState((current) => ({
        ...current,
        conversations: upsert(current.conversations, conversation),
        activeId: conversation.id,
        errors: without(current.errors, conversation.id),
        todayStart: startOfToday(),
      }));
      storage.writeActiveId(conversation.id);
      persist(conversation);
      void generate(conversation.id);
    },

    /** Answers the last user message again — used for "regenerate" and for retrying a failed turn. */
    regenerate(id: string): void {
      const conversation = find(id);
      if (!conversation || requests.has(id)) return;
      let end = conversation.messages.length;
      while (end > 0 && conversation.messages[end - 1].role === "assistant") end--;
      if (end === 0) return;
      if (end < conversation.messages.length) {
        replace({ ...conversation, messages: conversation.messages.slice(0, end) });
      }
      void generate(id);
    },

    stop(id: string): void {
      requests.get(id)?.abort();
    },

    renameConversation(id: string, title: string): void {
      const conversation = find(id);
      const clean = title.replace(/\s+/g, " ").trim().slice(0, 80);
      if (!conversation || !clean || clean === conversation.title) return;
      replace({ ...conversation, title: clean });
    },

    deleteConversation(id: string): void {
      requests.get(id)?.abort();
      storage.removeConversation(id);
      const wasOpen = state.activeId === id;
      setState((current) => ({
        ...current,
        conversations: current.conversations.filter((item) => item.id !== id),
        activeId: wasOpen ? null : current.activeId,
        streams: without(current.streams, id),
        errors: without(current.errors, id),
      }));
      if (wasOpen) storage.writeActiveId(null);
    },

    clearAll(): void {
      requests.forEach((request) => request.abort());
      storage.clearConversations();
      storage.writeActiveId(null);
      setState((current) => ({ ...current, conversations: [], activeId: null, streams: {}, errors: {}, notice: null }));
    },

    dismissNotice(): void {
      setState((current) => (current.notice === null ? current : { ...current, notice: null }));
    },
  };
}

export const chatStore = createChatStore();

/**
 * Subscribes a component to one slice of the chat state.
 * The selector must return a value taken from the state as-is (not a freshly
 * built object or array), so unchanged slices do not cause re-renders.
 */
export function useChatStore<T>(selector: (state: ChatState) => T): T {
  return useSyncExternalStore(
    chatStore.subscribe,
    () => selector(chatStore.getState()),
    () => selector(INITIAL_STATE),
  );
}
