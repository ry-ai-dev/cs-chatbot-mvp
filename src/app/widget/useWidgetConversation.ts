"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import type { RealtimeChannel } from "@supabase/supabase-js";
import { createWidgetClient } from "@/lib/supabase/widget-client";
import type { ConversationRow, MessageRow } from "@/lib/types";
import { messageForErrorCode } from "./errorMessages";

const CONVERSATION_ID_STORAGE_KEY = "cs-chatbot-widget-conversation-id";

type LoadState = "loading" | "ready" | "error";

function upsertMessage(messages: MessageRow[], next: MessageRow): MessageRow[] {
  if (messages.some((m) => m.id === next.id)) return messages;
  return [...messages, next].sort((a, b) => a.created_at.localeCompare(b.created_at));
}

export function useWidgetConversation() {
  const [loadState, setLoadState] = useState<LoadState>("loading");
  const [conversation, setConversation] = useState<ConversationRow | null>(null);
  const [messages, setMessages] = useState<MessageRow[]>([]);
  const [sending, setSending] = useState(false);
  const [aiResponding, setAiResponding] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const clientRef = useRef(createWidgetClient());
  const channelRef = useRef<RealtimeChannel | null>(null);
  const userIdRef = useRef<string | null>(null);

  const teardownRealtime = useCallback(() => {
    const channel = channelRef.current;
    if (channel) {
      clientRef.current.removeChannel(channel);
      channelRef.current = null;
    }
  }, []);

  const subscribeRealtime = useCallback((conversationId: string) => {
    teardownRealtime();
    const channel = clientRef.current
      .channel(`widget-conversation-${conversationId}`)
      .on(
        "postgres_changes",
        {
          event: "INSERT",
          schema: "public",
          table: "messages",
          filter: `conversation_id=eq.${conversationId}`,
        },
        (payload) => {
          setMessages((prev) => upsertMessage(prev, payload.new as MessageRow));
        }
      )
      .on(
        "postgres_changes",
        {
          event: "UPDATE",
          schema: "public",
          table: "conversations",
          filter: `id=eq.${conversationId}`,
        },
        (payload) => {
          setConversation(payload.new as ConversationRow);
        }
      )
      .subscribe();
    channelRef.current = channel;
  }, [teardownRealtime]);

  const loadMessages = useCallback(async (conversationId: string) => {
    const { data } = await clientRef.current
      .from("messages")
      .select("*")
      .eq("conversation_id", conversationId)
      .order("created_at", { ascending: true });
    setMessages(data ?? []);
  }, []);

  const activate = useCallback(
    async (row: ConversationRow) => {
      setConversation(row);
      localStorage.setItem(CONVERSATION_ID_STORAGE_KEY, row.id);
      await loadMessages(row.id);
      subscribeRealtime(row.id);
    },
    [loadMessages, subscribeRealtime]
  );

  const createConversation = useCallback(async (customerId: string) => {
    const { data, error } = await clientRef.current
      .from("conversations")
      .insert({ customer_id: customerId })
      .select()
      .single();
    if (error || !data) {
      throw error ?? new Error("failed to create conversation");
    }
    return data;
  }, []);

  // 初回マウント時: 匿名サインイン → localStorageのconversationIdから復元(失敗時は新規作成)
  useEffect(() => {
    let cancelled = false;
    const client = clientRef.current;

    async function init() {
      try {
        const { data: sessionData } = await client.auth.getSession();
        let userId = sessionData.session?.user.id ?? null;
        if (!userId) {
          const { data, error } = await client.auth.signInAnonymously();
          if (error || !data.user) throw error ?? new Error("anonymous sign-in failed");
          userId = data.user.id;
        }
        if (cancelled) return;
        userIdRef.current = userId;

        const storedId = localStorage.getItem(CONVERSATION_ID_STORAGE_KEY);
        let row: ConversationRow | null = null;
        if (storedId) {
          const { data } = await client.from("conversations").select("*").eq("id", storedId).maybeSingle();
          row = data ?? null;
          if (!row) localStorage.removeItem(CONVERSATION_ID_STORAGE_KEY);
        }
        if (!row) {
          row = await createConversation(userId);
        }
        if (cancelled) return;
        await activate(row);
        setLoadState("ready");
      } catch {
        if (!cancelled) setLoadState("error");
      }
    }

    void init();
    return () => {
      cancelled = true;
      teardownRealtime();
    };
    // 初回マウント時のみ実行する(依存先は安定したrefベースのコールバック)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const callAiRespond = useCallback(async (conversationId: string, lastMessageId: string) => {
    setAiResponding(true);
    try {
      const { data: sessionData } = await clientRef.current.auth.getSession();
      const token = sessionData.session?.access_token;
      if (!token) {
        setErrorMessage(messageForErrorCode("UNAUTHORIZED"));
        return;
      }
      const res = await fetch("/api/ai/respond", {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
        body: JSON.stringify({ conversationId, lastMessageId }),
      });
      const body = await res.json().catch(() => null);
      if (!res.ok || !body?.ok) {
        const code: string | undefined = body?.error?.code;
        // CONFLICT(二重応答防止・応答不可の事前判定)はお客様には何も表示しない(契約3.2)
        if (code !== "CONFLICT") {
          setErrorMessage(messageForErrorCode(code));
        }
        return;
      }
      setMessages((prev) => upsertMessage(prev, body.data.message as MessageRow));
      setConversation(body.data.conversation as ConversationRow);
    } catch {
      setErrorMessage(messageForErrorCode(undefined));
    } finally {
      setAiResponding(false);
    }
  }, []);

  const sendMessage = useCallback(
    async (content: string) => {
      const trimmed = content.trim();
      if (!trimmed || !conversation || sending || aiResponding) return;
      setSending(true);
      setErrorMessage(null);
      try {
        const { data: inserted, error } = await clientRef.current
          .from("messages")
          .insert({ conversation_id: conversation.id, sender_type: "customer", content: trimmed })
          .select()
          .single();
        if (error || !inserted) {
          setErrorMessage("送信に失敗しました。もう一度お試しください。");
          return;
        }
        setMessages((prev) => upsertMessage(prev, inserted));
        if (conversation.status === "ai_handling") {
          await callAiRespond(conversation.id, inserted.id);
        }
      } finally {
        setSending(false);
      }
    },
    [conversation, sending, aiResponding, callAiRespond]
  );

  const startNewConversation = useCallback(async () => {
    const userId = userIdRef.current;
    if (!userId) return;
    setErrorMessage(null);
    try {
      const row = await createConversation(userId);
      await activate(row);
    } catch {
      setErrorMessage("新しいお問い合わせを開始できませんでした。もう一度お試しください。");
    }
  }, [createConversation, activate]);

  return {
    loadState,
    conversation,
    messages,
    sending,
    aiResponding,
    errorMessage,
    sendMessage,
    startNewConversation,
    dismissError: () => setErrorMessage(null),
  };
}
