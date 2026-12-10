import "server-only";
import { createServiceRoleClient } from "@/lib/db/client";
import { apiError, apiOk } from "@/lib/api/types";
import { isGuardResult, requireOperator, toResponse } from "../../../_lib/guard";

// POST /api/operator/conversations/:id/claim (docs/api-contract.md 5.2)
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

  // 原子的UPDATE: status='waiting_operator' かつ assigned_operator_id is nullのときのみ成功。
  // 2人のオペレーターが同時にclaimしても1件のUPDATE文で片方だけがマッチする(docs/api-contract.md 5.2)。
  const { data: updated, error: updateError } = await db
    .from("conversations")
    .update({ status: "operator_handling", assigned_operator_id: userId })
    .eq("id", conversationId)
    .eq("status", "waiting_operator")
    .is("assigned_operator_id", null)
    .select()
    .maybeSingle();
  if (updateError) {
    return toResponse(apiError("INTERNAL_ERROR", "担当の割当に失敗しました"));
  }
  if (!updated) {
    return toResponse(apiError("CONFLICT", "既に他のオペレーターが対応中、または対応待ち行列にありません"));
  }

  return toResponse(apiOk({ conversation: updated }));
}
