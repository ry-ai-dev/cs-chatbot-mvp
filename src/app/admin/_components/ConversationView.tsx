"use client";

import { useCallback, useEffect, useState, type FormEvent } from "react";
import Link from "next/link";
import { createClient } from "@/lib/supabase/client";
import type { ConversationRow, MessageRow } from "@/lib/types";
import { claimConversation, closeConversation, sendOperatorMessage } from "../_lib/operator-api";

const SENDER_LABEL: Record<string, string> = {
  customer: "顧客",
  ai: "AI",
  operator: "オペレーター",
};

export default function ConversationView({
  conversationId,
  operatorId,
}: {
  conversationId: string;
  operatorId: string;
}) {
  const [conversation, setConversation] = useState<ConversationRow | null>(null);
  const [messages, setMessages] = useState<MessageRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [replyText, setReplyText] = useState("");
  const [claiming, setClaiming] = useState(false);
  const [closing, setClosing] = useState(false);
  const [sending, setSending] = useState(false);

  const refetchConversation = useCallback(async () => {
    const supabase = createClient();
    const { data } = await supabase
      .from("conversations")
      .select("*")
      .eq("id", conversationId)
      .maybeSingle();
    setConversation(data ?? null);
  }, [conversationId]);

  const refetchMessages = useCallback(async () => {
    const supabase = createClient();
    const { data } = await supabase
      .from("messages")
      .select("*")
      .eq("conversation_id", conversationId)
      .order("created_at", { ascending: true });
    setMessages(data ?? []);
  }, [conversationId]);

  useEffect(() => {
    let isMounted = true;
    (async () => {
      await Promise.all([refetchConversation(), refetchMessages()]);
      if (isMounted) setLoading(false);
    })();

    const supabase = createClient();
    // 現在開いている会話のmessagesと、この会話のconversations変化をsubscribeする(docs/api-contract.md 6章)。
    const channel = supabase
      .channel(`admin-conversation-${conversationId}`)
      .on(
        "postgres_changes",
        { event: "*", schema: "public", table: "messages", filter: `conversation_id=eq.${conversationId}` },
        () => {
          refetchMessages();
        }
      )
      .on(
        "postgres_changes",
        { event: "*", schema: "public", table: "conversations", filter: `id=eq.${conversationId}` },
        () => {
          refetchConversation();
        }
      )
      .subscribe();

    return () => {
      isMounted = false;
      supabase.removeChannel(channel);
    };
  }, [conversationId, refetchConversation, refetchMessages]);

  async function handleClaim() {
    setClaiming(true);
    setErrorMessage(null);
    const result = await claimConversation(conversationId);
    setClaiming(false);
    if (!result.ok) {
      setErrorMessage(`担当開始に失敗しました(${result.error.code}): ${result.error.message}`);
      return;
    }
    setConversation(result.data.conversation);
  }

  async function handleClose() {
    setClosing(true);
    setErrorMessage(null);
    const result = await closeConversation(conversationId);
    setClosing(false);
    if (!result.ok) {
      setErrorMessage(`対応完了に失敗しました(${result.error.code}): ${result.error.message}`);
      return;
    }
    setConversation(result.data.conversation);
  }

  async function handleReply(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (replyText.trim().length === 0) return;
    setSending(true);
    setErrorMessage(null);
    const result = await sendOperatorMessage(conversationId, replyText);
    setSending(false);
    if (!result.ok) {
      setErrorMessage(`返信に失敗しました(${result.error.code}): ${result.error.message}`);
      return;
    }
    setReplyText("");
    setMessages((prev) => [...prev, result.data.message]);
  }

  if (loading) {
    return <p>読み込み中...</p>;
  }

  if (!conversation) {
    return (
      <div>
        <Link href="/admin" className="admin-back-link">
          ← 対応待ちボードへ
        </Link>
        <p className="admin-empty">会話が見つかりません。</p>
      </div>
    );
  }

  const isMine = conversation.assigned_operator_id === operatorId;
  const isClosed = conversation.status === "closed";
  const canClaim = conversation.status === "waiting_operator" && conversation.assigned_operator_id === null;
  const canReplyOrClose = isMine && !isClosed;

  return (
    <div>
      <Link href="/admin" className="admin-back-link">
        ← 対応待ちボードへ
      </Link>

      <div className="admin-conv-header">
        <div>
          <strong>{conversation.category ?? "未分類"}</strong>{" "}
          <span className={`admin-badge ${isClosed ? "closed" : isMine ? "mine" : "waiting"}`}>
            {conversation.status}
          </span>
        </div>
        <div className="admin-conv-header-actions">
          {canClaim && (
            <button type="button" className="admin-button" onClick={handleClaim} disabled={claiming}>
              {claiming ? "担当開始中..." : "担当する"}
            </button>
          )}
          {canReplyOrClose && (
            <button type="button" className="admin-button danger" onClick={handleClose} disabled={closing}>
              {closing ? "完了処理中..." : "対応完了"}
            </button>
          )}
        </div>
      </div>

      {errorMessage && <p className="admin-message error">{errorMessage}</p>}

      <div className="admin-messages">
        {messages.length === 0 && <p className="admin-empty">メッセージはまだありません。</p>}
        {messages.map((message) => (
          <div key={message.id} className={`admin-message-bubble ${message.sender_type}`}>
            <div className="admin-message-meta">
              {SENDER_LABEL[message.sender_type] ?? message.sender_type} ·{" "}
              {new Date(message.created_at).toLocaleString("ja-JP")}
            </div>
            <div>{message.content}</div>
          </div>
        ))}
      </div>

      {canReplyOrClose ? (
        <form className="admin-reply-form" onSubmit={handleReply}>
          <textarea
            value={replyText}
            onChange={(e) => setReplyText(e.target.value)}
            placeholder="返信内容を入力..."
            maxLength={2000}
          />
          <button type="submit" className="admin-button" disabled={sending || replyText.trim().length === 0}>
            {sending ? "送信中..." : "返信する"}
          </button>
        </form>
      ) : (
        <p className="admin-empty">
          {isClosed
            ? "この会話は対応完了済みです。"
            : "担当すると返信・対応完了ができるようになります。"}
        </p>
      )}
    </div>
  );
}
