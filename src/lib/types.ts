import type { Database } from "@/lib/supabase/database.types";

export type ConversationRow = Database["public"]["Tables"]["conversations"]["Row"];
export type MessageRow = Database["public"]["Tables"]["messages"]["Row"];
export type FaqRow = Database["public"]["Tables"]["faqs"]["Row"];
export type OperatorRow = Database["public"]["Tables"]["operators"]["Row"];

export type ConversationStatus =
  | "ai_handling"
  | "waiting_operator"
  | "operator_handling"
  | "closed";

export type EscalationReason = "complex" | "complaint" | "no_faq_match" | "after_hours";

export type SenderType = "customer" | "ai" | "operator";

export type FaqCategory = "在庫" | "配送" | "返品" | "商品質問" | "その他";
