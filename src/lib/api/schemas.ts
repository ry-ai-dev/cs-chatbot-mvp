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

// Claudeのforced tool-use出力をこのスキーマで検証する(text.includes判定は使わない)。
export const aiRespondOutputSchema = z.object({
  answer: z.string().min(1).max(2000),
  category: faqCategorySchema.nullable(),
  faqIds: z.array(z.number().int().positive()).max(18),
  escalate: z.boolean(),
  escalationReason: aiEscalationReasonSchema.nullable(),
});
export type AiRespondOutput = z.infer<typeof aiRespondOutputSchema>;

export const operatorMessageRequestSchema = z.object({
  content: z.string().trim().min(1).max(2000),
});
export type OperatorMessageRequest = z.infer<typeof operatorMessageRequestSchema>;
