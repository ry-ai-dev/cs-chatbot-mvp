"use client";

import type { ApiResult } from "@/lib/api/types";
import type { ConversationRow, MessageRow } from "@/lib/types";

async function callOperatorApi<T>(path: string, body?: unknown): Promise<ApiResult<T>> {
  try {
    const res = await fetch(path, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    return (await res.json()) as ApiResult<T>;
  } catch {
    return { ok: false, error: { code: "INTERNAL_ERROR", message: "通信に失敗しました" } };
  }
}

export function claimConversation(conversationId: string) {
  return callOperatorApi<{ conversation: ConversationRow }>(
    `/api/operator/conversations/${conversationId}/claim`
  );
}

export function closeConversation(conversationId: string) {
  return callOperatorApi<{ conversation: ConversationRow }>(
    `/api/operator/conversations/${conversationId}/close`
  );
}

export function sendOperatorMessage(conversationId: string, content: string) {
  return callOperatorApi<{ message: MessageRow }>(
    `/api/operator/conversations/${conversationId}/messages`,
    { content }
  );
}
