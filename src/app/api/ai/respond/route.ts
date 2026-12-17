import { NextResponse } from "next/server";
import { apiOk, apiError } from "@/lib/api/types";
import { aiRespondRequestSchema } from "@/lib/api/schemas";
import { getUserFromBearerToken } from "@/lib/api/auth";
import { createServiceRoleClient } from "@/lib/db/client";
import { createAnthropicClient } from "@/lib/ai/anthropic-client";
import { fetchAllFaqs } from "@/lib/ai/faqs";
import { isRateLimited } from "@/lib/ai/rate-limit";
import { requestAiStructuredResponse } from "@/lib/ai/claude-respond";
import { isWithinBusinessHours } from "@/lib/business-hours";
import {
  ESCALATE_AFTER_HOURS_ANSWER,
  ESCALATE_BUSINESS_HOURS_ANSWER,
  FALLBACK_AFTER_HOURS_ANSWER,
  FALLBACK_BUSINESS_HOURS_ANSWER,
  OFF_TOPIC_FIXED_ANSWER,
} from "@/lib/ai/fallback-texts";
import type { EscalationReason, MessageRow } from "@/lib/types";

// Claude呼び出しのタイムアウト(20秒、src/lib/ai/claude-respond.ts)より余裕を持たせる。
export const maxDuration = 30;

// ロック失効(30秒。db/003_ai_turn_guard.sql参照)より確実に短い猶予で判定する。
const LOCK_STALE_SECONDS = 30;
const HISTORY_LIMIT = 20;

type Db = ReturnType<typeof createServiceRoleClient>;

// Claude呼び出し失敗(パース失敗・zod検証失敗・API障害・タイムアウト)時の後始末(docs/api-contract.md 3.2/3.8)。
// ロックを明示的に解放し、営業時間を考慮したフォールバック文言でwaiting_operatorに遷移する。
// 顧客には生エラーを出さず、常にok応答として返す。
async function writeFallbackAndRespond(db: Db, conversationId: string): Promise<NextResponse> {
  const withinHours = isWithinBusinessHours();
  const fallbackAnswer = withinHours ? FALLBACK_BUSINESS_HOURS_ANSWER : FALLBACK_AFTER_HOURS_ANSWER;
  const fallbackReason: EscalationReason = withinHours ? "complex" : "after_hours";

  const { data: insertedMessage, error: insertError } = await db
    .from("messages")
    .insert({ conversation_id: conversationId, sender_type: "ai", content: fallbackAnswer })
    .select("*")
    .single();

  const { data: updatedConversation, error: updateError } = await db
    .from("conversations")
    .update({
      status: "waiting_operator",
      escalation_reason: fallbackReason,
      ai_responding_at: null,
    })
    .eq("id", conversationId)
    .select("*")
    .single();

  if (insertError || updateError || !insertedMessage || !updatedConversation) {
    console.error("[ai/respond] failed to record fallback response", insertError ?? updateError);
    const { status, body } = apiError("INTERNAL_ERROR", "Failed to record fallback response");
    return NextResponse.json(body, { status });
  }

  const { status, body } = apiOk({ message: insertedMessage, conversation: updatedConversation });
  return NextResponse.json(body, { status });
}

export async function POST(request: Request): Promise<NextResponse> {
  let bodyJson: unknown;
  try {
    bodyJson = await request.json();
  } catch {
    const { status, body } = apiError("VALIDATION_ERROR", "Request body must be valid JSON");
    return NextResponse.json(body, { status });
  }

  const parsedRequest = aiRespondRequestSchema.safeParse(bodyJson);
  if (!parsedRequest.success) {
    const { status, body } = apiError("VALIDATION_ERROR", parsedRequest.error.message);
    return NextResponse.json(body, { status });
  }
  const { conversationId, lastMessageId } = parsedRequest.data;

  // 1. 認証
  const user = await getUserFromBearerToken(request);
  if (!user) {
    const { status, body } = apiError("UNAUTHORIZED", "Missing or invalid access token");
    return NextResponse.json(body, { status });
  }

  const db = createServiceRoleClient();

  // 2. 所有者確認
  const { data: conversation, error: conversationError } = await db
    .from("conversations")
    .select("*")
    .eq("id", conversationId)
    .maybeSingle();
  if (conversationError) {
    console.error("[ai/respond] failed to load conversation", conversationError);
    const { status, body } = apiError("INTERNAL_ERROR", "Failed to load conversation");
    return NextResponse.json(body, { status });
  }
  if (!conversation || conversation.customer_id !== user.id) {
    const { status, body } = apiError("FORBIDDEN", "You do not own this conversation");
    return NextResponse.json(body, { status });
  }

  // 3. 状態確認・レート制限(Claudeを呼ぶ前にチェックする。docs/api-contract.md 3.3)
  let limited: boolean;
  try {
    limited = await isRateLimited(db, conversationId, user.id);
  } catch (err) {
    console.error("[ai/respond] rate limit check failed", err);
    const { status, body } = apiError("INTERNAL_ERROR", "Failed to evaluate rate limit");
    return NextResponse.json(body, { status });
  }
  if (limited) {
    const { status, body } = apiError("RATE_LIMITED", "Too many messages. Please wait before trying again.");
    return NextResponse.json(body, { status });
  }

  // 4. ロック取得(単一UPDATE。所有者確認と同じcustomer_id条件を重ねる。docs/api-contract.md 3.2)
  const nowIso = new Date().toISOString();
  const staleCutoffIso = new Date(Date.now() - LOCK_STALE_SECONDS * 1000).toISOString();
  const { data: lockedRows, error: lockError } = await db
    .from("conversations")
    .update({ ai_responding_at: nowIso })
    .eq("id", conversationId)
    .eq("customer_id", user.id)
    .eq("status", "ai_handling")
    .eq("last_message_sender_type", "customer")
    .eq("last_message_id", lastMessageId)
    .or(`ai_responding_at.is.null,ai_responding_at.lt.${staleCutoffIso}`)
    .select("id");
  if (lockError) {
    console.error("[ai/respond] failed to acquire lock", lockError);
    const { status, body } = apiError("INTERNAL_ERROR", "Failed to acquire response lock");
    return NextResponse.json(body, { status });
  }
  if (!lockedRows || lockedRows.length === 0) {
    const { status, body } = apiError(
      "CONFLICT",
      "Another response is already in progress, or this message has already been answered"
    );
    return NextResponse.json(body, { status });
  }

  // 5. Claude呼び出し(FAQ全件取得 + 直近20件の履歴取得 -> forced tool-use)
  let faqs: Awaited<ReturnType<typeof fetchAllFaqs>>;
  let history: MessageRow[];
  try {
    const [faqsResult, historyResult] = await Promise.all([
      fetchAllFaqs(),
      db
        .from("messages")
        .select("*")
        .eq("conversation_id", conversationId)
        .order("created_at", { ascending: false })
        .limit(HISTORY_LIMIT),
    ]);
    if (historyResult.error) throw historyResult.error;
    faqs = faqsResult;
    history = (historyResult.data ?? []).slice().reverse();
  } catch (err) {
    console.error("[ai/respond] failed to load context for Claude", err);
    return writeFallbackAndRespond(db, conversationId);
  }

  let aiOutput: Awaited<ReturnType<typeof requestAiStructuredResponse>>;
  try {
    const client = createAnthropicClient();
    aiOutput = await requestAiStructuredResponse({ client, faqs, history });
  } catch (err) {
    console.error(
      "[ai/respond] Claude call failed",
      err instanceof Error ? err.message : "unknown error"
    );
    return writeFallbackAndRespond(db, conversationId);
  }

  // 6. kindに応じた応答内容の決定(docs/api-contract.md 3.6/3.8)
  const validFaqIds = new Set(faqs.map((faq) => faq.id));
  let kind = aiOutput.kind;
  let escalationReason = aiOutput.escalationReason;
  let citationFaqIds: number[] = [];

  if (kind === "faq_answer") {
    const filteredFaqIds = aiOutput.faqIds.filter((faqId) => {
      const exists = validFaqIds.has(faqId);
      if (!exists) {
        console.warn(`[ai/respond] Claude cited a non-existent FAQ id ${faqId}; dropping it`);
      }
      return exists;
    });
    if (filteredFaqIds.length === 0) {
      // 根拠FAQが実在しない場合はfaq_answerのまま返さず、escalate/no_faq_matchとして扱う。
      kind = "escalate";
      escalationReason = "no_faq_match";
    } else {
      citationFaqIds = filteredFaqIds;
    }
  }

  let finalAnswer: string;
  let finalStatus: "ai_handling" | "waiting_operator";
  let finalEscalationReason: EscalationReason | null;

  if (kind === "off_topic") {
    finalAnswer = OFF_TOPIC_FIXED_ANSWER;
    finalStatus = "ai_handling";
    finalEscalationReason = null;
  } else if (kind === "escalate") {
    const withinHours = isWithinBusinessHours();
    finalAnswer = withinHours ? ESCALATE_BUSINESS_HOURS_ANSWER : ESCALATE_AFTER_HOURS_ANSWER;
    finalStatus = "waiting_operator";
    finalEscalationReason = withinHours ? escalationReason : "after_hours";
  } else {
    finalAnswer = aiOutput.answer;
    finalStatus = "ai_handling";
    finalEscalationReason = null;
  }

  // 7. 書き込み + 返却
  const { data: insertedMessage, error: insertError } = await db
    .from("messages")
    .insert({ conversation_id: conversationId, sender_type: "ai", content: finalAnswer })
    .select("*")
    .single();
  if (insertError || !insertedMessage) {
    console.error("[ai/respond] failed to insert ai message", insertError);
    return writeFallbackAndRespond(db, conversationId);
  }

  if (citationFaqIds.length > 0) {
    const { error: citationError } = await db
      .from("message_faq_citations")
      .insert(citationFaqIds.map((faqId) => ({ message_id: insertedMessage.id, faq_id: faqId })));
    if (citationError) {
      // メッセージは既に記録済みなので、引用の保存失敗は非致命的として記録のみ行う。
      console.error("[ai/respond] failed to insert faq citations", citationError);
    }
  }

  const { data: updatedConversation, error: updateError } = await db
    .from("conversations")
    .update({
      category: aiOutput.category,
      status: finalStatus,
      escalation_reason: finalEscalationReason,
    })
    .eq("id", conversationId)
    .select("*")
    .single();
  if (updateError || !updatedConversation) {
    console.error("[ai/respond] failed to update conversation after writing ai message", updateError);
    const { status, body } = apiError("INTERNAL_ERROR", "Failed to finalize conversation state");
    return NextResponse.json(body, { status });
  }

  const { status, body } = apiOk({ message: insertedMessage, conversation: updatedConversation });
  return NextResponse.json(body, { status });
}
