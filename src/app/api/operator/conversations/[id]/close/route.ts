import "server-only";
import { createServiceRoleClient } from "@/lib/db/client";
import { apiError, apiOk } from "@/lib/api/types";
import { isGuardResult, requireOperator, toResponse } from "../../../_lib/guard";

// POST /api/operator/conversations/:id/close (docs/api-contract.md 5.3)
export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const guard = await requireOperator(request);
  if (isGuardResult(guard)) return toResponse(guard);
  const { userId } = guard;

  const { id: conversationId } = await params;
  const db = createServiceRoleClient();

  const { data: existing, error: fetchError } = await db
    .from("conversations")
    .select("id")
    .eq("id", conversationId)
    .maybeSingle();
  if (fetchError) {
    return toResponse(apiError("INTERNAL_ERROR", "会話の取得に失敗しました"));
  }
  if (!existing) {
    return toResponse(apiError("NOT_FOUND", "会話が見つかりません"));
  }

  // 原子的UPDATE: assigned_operator_id=自分 かつ status<>'closed'のときのみ成功(docs/api-contract.md 5.3)。
  // 不一致・既にclosedの両ケースをCONFLICTに統一する(1回のUPDATEで区別しない)。
  const { data: updated, error: updateError } = await db
    .from("conversations")
    .update({ status: "closed" })
    .eq("id", conversationId)
    .eq("assigned_operator_id", userId)
    .neq("status", "closed")
    .select()
    .maybeSingle();
  if (updateError) {
    return toResponse(apiError("INTERNAL_ERROR", "対応完了の更新に失敗しました"));
  }
  if (!updated) {
    return toResponse(apiError("CONFLICT", "自分の担当ではない、または既に対応完了済みです"));
  }

  return toResponse(apiOk({ conversation: updated }));
}
