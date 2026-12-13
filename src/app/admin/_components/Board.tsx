"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { createClient } from "@/lib/supabase/client";
import type { ConversationRow } from "@/lib/types";

const STATUS_LABEL: Record<string, string> = {
  ai_handling: "AI対応中",
  waiting_operator: "対応待ち",
  operator_handling: "対応中",
  closed: "終了",
};

function ConversationList({ items, emptyLabel }: { items: ConversationRow[]; emptyLabel: string }) {
  if (items.length === 0) {
    return <p className="admin-empty">{emptyLabel}</p>;
  }
  return (
    <ul className="admin-conv-list">
      {items.map((conversation) => (
        <li key={conversation.id} className="admin-conv-item">
          <Link href={`/admin/conversations/${conversation.id}`}>
            {conversation.category ?? "未分類"} / {new Date(conversation.created_at).toLocaleString("ja-JP")}
          </Link>
          <span
            className={`admin-badge ${
              conversation.status === "waiting_operator" ? "waiting" : "mine"
            }`}
          >
            {STATUS_LABEL[conversation.status] ?? conversation.status}
          </span>
        </li>
      ))}
    </ul>
  );
}

export default function Board({ operatorId }: { operatorId: string }) {
  const [waiting, setWaiting] = useState<ConversationRow[]>([]);
  const [mine, setMine] = useState<ConversationRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const refetch = useCallback(async () => {
    const supabase = createClient();

    const [waitingResult, mineResult] = await Promise.all([
      supabase
        .from("conversations")
        .select("*")
        .eq("status", "waiting_operator")
        .is("assigned_operator_id", null)
        .order("created_at", { ascending: true }),
      supabase
        .from("conversations")
        .select("*")
        .eq("assigned_operator_id", operatorId)
        .neq("status", "closed")
        .order("updated_at", { ascending: false }),
    ]);

    if (waitingResult.error || mineResult.error) {
      setErrorMessage("会話一覧の取得に失敗しました。");
      return;
    }
    setErrorMessage(null);
    setWaiting(waitingResult.data ?? []);
    setMine(mineResult.data ?? []);
  }, [operatorId]);

  useEffect(() => {
    let isMounted = true;
    (async () => {
      await refetch();
      if (isMounted) setLoading(false);
    })();

    const supabase = createClient();
    // conversationsのstatus/assigned_operator_id変化をsubscribeして自動更新する(docs/api-contract.md 6章)。
    const channel = supabase
      .channel("admin-board-conversations")
      .on(
        "postgres_changes",
        { event: "*", schema: "public", table: "conversations" },
        () => {
          refetch();
        }
      )
      .subscribe();

    return () => {
      isMounted = false;
      supabase.removeChannel(channel);
    };
  }, [refetch]);

  if (loading) {
    return <p>読み込み中...</p>;
  }

  return (
    <div>
      {errorMessage && <p className="admin-message error">{errorMessage}</p>}
      <div className="admin-board-columns">
        <div className="admin-column">
          <h2>対応待ち({waiting.length})</h2>
          <ConversationList items={waiting} emptyLabel="対応待ちの会話はありません。" />
        </div>
        <div className="admin-column">
          <h2>自分の対応中({mine.length})</h2>
          <ConversationList items={mine} emptyLabel="対応中の会話はありません。" />
        </div>
      </div>
    </div>
  );
}
