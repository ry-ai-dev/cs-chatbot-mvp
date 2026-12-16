import "server-only";
import { createServiceRoleClient } from "@/lib/db/client";
import { apiError, apiOk } from "@/lib/api/types";
import { faqUpsertRequestSchema } from "@/lib/api/schemas";
import { isGuardResult, requireOperator, toResponse } from "../../_lib/guard";

// 全件をプロンプトに毎回埋め込む方式(src/lib/ai/system-prompt.ts)のため、
// 有効FAQの件数・合計文字数に上限を設ける(route.tsと同じ値)。
const MAX_ACTIVE_FAQ_COUNT = 50;
const MAX_ACTIVE_FAQ_TOTAL_CHARS = 20000;

// POST /api/operator/faqs/:id (FAQ更新。is_activeの切替もこの1本で行う)
export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const guard = await requireOperator(request);
  if (isGuardResult(guard)) return toResponse(guard);

  const { id: idParam } = await params;
  const id = Number(idParam);
  // faqs.idはsmallint(最大32767)。範囲外はDBエラーになる前にVALIDATION_ERRORで弾く。
  if (!Number.isInteger(id) || id <= 0 || id > 32767) {
    return toResponse(apiError("VALIDATION_ERROR", "FAQのidが不正です"));
  }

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
  const { category, question, answer, isActive } = parsed.data;

  const db = createServiceRoleClient();

  const { data: existing, error: fetchError } = await db
    .from("faqs")
    .select("id, is_active")
    .eq("id", id)
    .maybeSingle();
  if (fetchError) {
    return toResponse(apiError("INTERNAL_ERROR", "FAQの取得に失敗しました"));
  }
  if (!existing) {
    return toResponse(apiError("NOT_FOUND", "FAQが見つかりません"));
  }

  if (isActive) {
    const { data: otherActiveFaqs, error: listError } = await db
      .from("faqs")
      .select("question, answer")
      .eq("is_active", true)
      .neq("id", id);
    if (listError || !otherActiveFaqs) {
      return toResponse(apiError("INTERNAL_ERROR", "既存FAQの取得に失敗しました"));
    }

    // 件数チェック: 「無効→有効」の切替時のみ(有効→有効の更新では件数が変わらないため不要)。
    if (!existing.is_active && otherActiveFaqs.length + 1 > MAX_ACTIVE_FAQ_COUNT) {
      return toResponse(
        apiError(
          "VALIDATION_ERROR",
          `有効なFAQが上限の${MAX_ACTIVE_FAQ_COUNT}件に達しています。既存のFAQを無効化するか整理してから有効化してください。`
        )
      );
    }

    // 文字数チェック: 更新後に有効のままになる場合は毎回行う(内容編集で文字数が増えるケースを捕まえるため)。
    const otherTotalChars = otherActiveFaqs.reduce((sum, f) => sum + f.question.length + f.answer.length, 0);
    const newChars = question.length + answer.length;
    if (otherTotalChars + newChars > MAX_ACTIVE_FAQ_TOTAL_CHARS) {
      return toResponse(
        apiError(
          "VALIDATION_ERROR",
          `FAQ全体の文字数が上限(${MAX_ACTIVE_FAQ_TOTAL_CHARS}文字)を超えるため保存できません。`
        )
      );
    }
  }

  // updated_atはfaqs_set_updated_atトリガー(db/001_init.sql)が自動更新する。
  const { data: faq, error: updateError } = await db
    .from("faqs")
    .update({ category, question, answer, is_active: isActive })
    .eq("id", id)
    .select()
    .single();
  if (updateError || !faq) {
    return toResponse(apiError("INTERNAL_ERROR", "FAQの更新に失敗しました"));
  }

  return toResponse(apiOk({ faq }));
}
