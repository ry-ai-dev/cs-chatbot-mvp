import "server-only";
import { createServiceRoleClient } from "@/lib/db/client";
import { apiError, apiOk } from "@/lib/api/types";
import { operatorMessageRequestSchema } from "@/lib/api/schemas";
import { isGuardResult, requireOperator, toResponse } from "../../../_lib/guard";

// POST /api/operator/conversations/:id/messages (docs/api-contract.md 5.4)
export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const guard = await requireOperator(request);
  if (isGuardResult(guard)) return toResponse(guard);
  const { userId } = guard;

  const { id: conversationId } = await params;

  let rawBody: unknown;
  try {
    rawBody = await request.json();
  } catch {
    return toResponse(apiError("VALIDATION_ERROR", "リクエストボディがJSONではありません"));
  }
  const parsed = operatorMessageRequestSchema.safeParse(rawBody);
  if (!parsed.success) {
    return toResponse(apiError("VALIDATION_ERROR", "contentは1〜2000文字で指定してください"));
  }

  const db = createServiceRoleClient();

  const { data: conversation, error: fetchError } = await db
    .from("conversations")
    .select("id, assigned_operator_id, status")
    .eq("id", conversationId)
    .maybeSingle();
  if (fetchError) {
    return toResponse(apiError("INTERNAL_ERROR", "会話の取得に失敗しました"));
  }
  if (!conversation) {
    return toResponse(apiError("NOT_FOUND", "会話が見つかりません"));
  }
  // 自分の担当でない/closed済みへの返信はFORBIDDEN(docs/api-contract.md 5.4, 5.5)。
  if (conversation.assigned_operator_id !== userId || conversation.status === "closed") {
    return toResponse(apiError("FORBIDDEN", "自分の担当ではない、または終了済みの会話です"));
  }

  // sender_type/sender_operator_idは呼び出し元のuidを明示指定する(他オペレーターとして記録される経路を作らない)。
  const { data: message, error: insertError } = await db
    .from("messages")
    .insert({
      conversation_id: conversationId,
      sender_type: "operator",
      sender_operator_id: userId,
      content: parsed.data.content,
    })
    .select()
    .single();
  if (insertError || !message) {
    return toResponse(apiError("INTERNAL_ERROR", "メッセージの保存に失敗しました"));
  }

  return toResponse(apiOk({ message }));
}
