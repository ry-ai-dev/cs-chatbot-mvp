import "server-only";
import { createServiceRoleClient } from "@/lib/db/client";
import { apiError, apiOk } from "@/lib/api/types";
import { faqUpsertRequestSchema } from "@/lib/api/schemas";
import { isGuardResult, requireOperator, toResponse } from "../_lib/guard";

// 全件をプロンプトに毎回埋め込む方式(src/lib/ai/system-prompt.ts)のため、
// 有効FAQの件数・合計文字数に上限を設ける。
const MAX_ACTIVE_FAQ_COUNT = 50;
const MAX_ACTIVE_FAQ_TOTAL_CHARS = 20000;

// POST /api/operator/faqs (FAQ新規作成)
export async function POST(request: Request) {
  const guard = await requireOperator(request);
  if (isGuardResult(guard)) return toResponse(guard);

  let rawBody: unknown;
  try {
    rawBody = await request.json();
  } catch {
    return toResponse(apiError("VALIDATION_ERROR", "リクエストボディがJSONではありません"));
  }
  const parsed = faqUpsertRequestSchema.safeParse(rawBody);
  if (!parsed.success) {
    return toResponse(
      apiError("VALIDATION_ERROR", "入力内容を確認してください(質問は200文字以内、回答は1000文字以内、カテゴリは必須です)")
    );
  }
  const { category, question, answer } = parsed.data;

  const db = createServiceRoleClient();

  const { data: activeFaqs, error: fetchError } = await db
    .from("faqs")
    .select("question, answer")
    .eq("is_active", true);
  if (fetchError || !activeFaqs) {
    return toResponse(apiError("INTERNAL_ERROR", "既存FAQの取得に失敗しました"));
  }

  if (activeFaqs.length + 1 > MAX_ACTIVE_FAQ_COUNT) {
    return toResponse(
      apiError(
        "VALIDATION_ERROR",
        `有効なFAQが上限の${MAX_ACTIVE_FAQ_COUNT}件に達しています。既存のFAQを無効化するか整理してから追加してください。`
      )
    );
  }

  const existingTotalChars = activeFaqs.reduce((sum, f) => sum + f.question.length + f.answer.length, 0);
  const newChars = question.length + answer.length;
  if (existingTotalChars + newChars > MAX_ACTIVE_FAQ_TOTAL_CHARS) {
    return toResponse(
      apiError(
        "VALIDATION_ERROR",
        `FAQ全体の文字数が上限(${MAX_ACTIVE_FAQ_TOTAL_CHARS}文字)を超えるため保存できません。`
      )
    );
  }

  // idはfaqs_id_seq(db/004_faq_admin.sql)に採番を任せる。新規作成時は常にis_active=trueで作る。
  const { data: faq, error: insertError } = await db
    .from("faqs")
    .insert({ category, question, answer, is_active: true })
    .select()
    .single();
  if (insertError || !faq) {
    return toResponse(apiError("INTERNAL_ERROR", "FAQの保存に失敗しました"));
  }

  return toResponse(apiOk({ faq }));
}
