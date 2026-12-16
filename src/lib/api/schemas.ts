import { z } from "zod";
import type { FaqCategory, EscalationReason } from "@/lib/types";

export const faqCategorySchema: z.ZodType<FaqCategory> = z.enum([
  "在庫",
  "配送",
  "返品",
  "商品質問",
  "その他",
]);

// after_hours はサーバー(src/lib/business-hours.ts)が決める。AIには出力させない(docs/api-contract.md 3.8)。
export const aiEscalationReasonSchema: z.ZodType<Exclude<EscalationReason, "after_hours">> = z.enum([
  "complex",
  "complaint",
  "no_faq_match",
]);

export const aiRespondRequestSchema = z.object({
  conversationId: z.string().uuid(),
  // 二重応答防止の冪等性キー。直前にクライアントがINSERTした自分(customer)のメッセージid(docs/api-contract.md 3.2)。
  lastMessageId: z.string().uuid(),
});
export type AiRespondRequest = z.infer<typeof aiRespondRequestSchema>;

export const aiRespondKindSchema = z.enum(["faq_answer", "off_topic", "escalate"]);

// Claudeのforced tool-use出力をこのスキーマで検証する(text.includes判定は使わない、docs/api-contract.md 3.6)。
// kind='faq_answer'はfaqIds1件以上、kind='escalate'はescalationReason必須(いずれもrefineで検証)。
// faqIdsの実在確認(DBの実在id・is_active=trueと突き合わせ)はzodの範囲外のためAPIハンドラ側で行う。
export const aiRespondOutputSchema = z
  .object({
    kind: aiRespondKindSchema,
    answer: z.string().min(1).max(2000),
    category: faqCategorySchema.nullable(),
    faqIds: z.array(z.number().int().positive()),
    escalationReason: aiEscalationReasonSchema.nullable(),
  })
  .refine((v) => v.kind !== "faq_answer" || v.faqIds.length >= 1, {
    message: "kind='faq_answer' には1件以上のfaqIdsが必要",
    path: ["faqIds"],
  })
  .refine((v) => v.kind !== "escalate" || v.escalationReason !== null, {
    message: "kind='escalate' にはescalationReasonが必要",
    path: ["escalationReason"],
  });
export type AiRespondOutput = z.infer<typeof aiRespondOutputSchema>;

export const operatorMessageRequestSchema = z.object({
  content: z.string().trim().min(1).max(2000),
});
export type OperatorMessageRequest = z.infer<typeof operatorMessageRequestSchema>;

// claim/closeはリクエストボディを持たない(docs/api-contract.md 5.1)。request schemaは不要。
// レスポンス({ message: MessageRow } / { conversation: ConversationRow })は自分で作る値なので
// zod検証は不要(src/lib/types.tsの型で十分)。

// FAQ管理(/api/operator/faqs系)。質問・回答は空白のみ不可、カテゴリは既存5種のみ。
// 件数(50件)・合計文字数(20,000文字)の上限はDBアクセスを伴うためAPIハンドラ側でチェックする(zodの範囲外)。
export const faqQuestionSchema = z.string().trim().min(1).max(200);
export const faqAnswerSchema = z.string().trim().min(1).max(1000);

// 追加・更新共通。中途半端な保存を防ぐため部分更新は許さず全項目必須にする。
export const faqUpsertRequestSchema = z.object({
  category: faqCategorySchema,
  question: faqQuestionSchema,
  answer: faqAnswerSchema,
  isActive: z.boolean(),
});
export type FaqUpsertRequest = z.infer<typeof faqUpsertRequestSchema>;
