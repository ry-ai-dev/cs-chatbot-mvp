"use client";

import { useEffect, useRef, useState } from "react";
import type { KeyboardEvent } from "react";
import type { MessageRow } from "@/lib/types";
import { useWidgetConversation } from "./useWidgetConversation";

const SENDER_LABEL: Record<string, string> = {
  ai: "AIアシスタント",
  operator: "オペレーター",
};

const STATUS_BANNER: Record<string, string | null> = {
  ai_handling: null,
  waiting_operator: "オペレーターの対応をお待ちください。",
  operator_handling: "オペレーターが対応中です。",
  closed: "このお問い合わせは終了しました。",
};

function MessageBubble({ message }: { message: MessageRow }) {
  const senderType = message.sender_type;
  return (
    <div className={`cs-widget__bubble-row cs-widget__bubble-row--${senderType}`}>
      <div>
        {senderType !== "customer" && (
          <span className="cs-widget__sender-label">{SENDER_LABEL[senderType] ?? senderType}</span>
        )}
        <div className="cs-widget__bubble">{message.content}</div>
      </div>
    </div>
  );
}

export default function WidgetChat() {
  const {
    loadState,
    conversation,
    messages,
    sending,
    aiResponding,
    errorMessage,
    sendMessage,
    startNewConversation,
    dismissError,
  } = useWidgetConversation();

  const [draft, setDraft] = useState("");
  const rootRef = useRef<HTMLDivElement>(null);
  const messagesRef = useRef<HTMLDivElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);

  // ホストページへ高さを通知(postMessage)。iframeの自動リサイズ用。
  useEffect(() => {
    const el = rootRef.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver((entries) => {
      const height = entries[0]?.contentRect.height;
      if (height) {
        window.parent.postMessage({ source: "cs-widget", type: "resize", height }, "*");
      }
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  // ホスト(loader)からの'open'通知で入力欄へフォーカスする。
  useEffect(() => {
    function handleMessage(event: MessageEvent) {
      if (event.data?.source === "cs-widget-host" && event.data?.type === "open") {
        textareaRef.current?.focus();
      }
    }
    window.addEventListener("message", handleMessage);
    return () => window.removeEventListener("message", handleMessage);
  }, []);

  useEffect(() => {
    messagesRef.current?.scrollTo({ top: messagesRef.current.scrollHeight });
  }, [messages]);

  function handleClose() {
    window.parent.postMessage({ source: "cs-widget", type: "close" }, "*");
  }

  async function handleSend() {
    const content = draft;
    setDraft("");
    await sendMessage(content);
  }

  function handleKeyDown(event: KeyboardEvent<HTMLTextAreaElement>) {
    if (event.key === "Enter" && !event.shiftKey) {
      event.preventDefault();
      void handleSend();
    }
  }

  if (loadState === "loading") {
    return (
      <div className="cs-widget" ref={rootRef}>
        <div className="cs-widget__status">読み込み中です…</div>
      </div>
    );
  }

  if (loadState === "error" || !conversation) {
    return (
      <div className="cs-widget" ref={rootRef}>
        <div className="cs-widget__status">
          接続できませんでした。時間を置いてページを再読み込みしてください。
        </div>
      </div>
    );
  }

  const isClosed = conversation.status === "closed";
  const canType = !isClosed;
  const canSend = canType && draft.trim().length > 0 && !sending && !aiResponding;
  const banner = STATUS_BANNER[conversation.status] ?? null;

  return (
    <div className="cs-widget" ref={rootRef}>
      <header className="cs-widget__header">
        <div className="cs-widget__brand">
          <span className="cs-widget__brand-name">ボタニカ</span>
          <span className="cs-widget__brand-sub">お問い合わせ</span>
        </div>
        <button type="button" className="cs-widget__close" onClick={handleClose} aria-label="閉じる">
          ×
        </button>
      </header>

      {banner && !isClosed && <div className="cs-widget__banner">{banner}</div>}

      {isClosed && (
        <div className="cs-widget__banner cs-widget__banner--closed">
          <span>{banner}</span>
          <button type="button" className="cs-widget__new-conversation" onClick={() => void startNewConversation()}>
            新しいお問い合わせを始める
          </button>
        </div>
      )}

      <div className="cs-widget__messages" ref={messagesRef}>
        {messages.map((message) => (
          <MessageBubble key={message.id} message={message} />
        ))}
      </div>

      {aiResponding && <div className="cs-widget__typing">AIアシスタントが入力中…</div>}

      {errorMessage && (
        <div className="cs-widget__error">
          <span>{errorMessage}</span>
          <button type="button" className="cs-widget__error-dismiss" onClick={dismissError} aria-label="閉じる">
            ×
          </button>
        </div>
      )}

      <div className="cs-widget__composer">
        <textarea
          ref={textareaRef}
          className="cs-widget__textarea"
          placeholder={canType ? "メッセージを入力…" : "このお問い合わせは終了しました"}
          value={draft}
          disabled={!canType}
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={handleKeyDown}
        />
        <button type="button" className="cs-widget__send" disabled={!canSend} onClick={() => void handleSend()}>
          送信
        </button>
      </div>
    </div>
  );
}
