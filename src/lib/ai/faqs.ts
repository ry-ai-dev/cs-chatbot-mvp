import "server-only";
import { createServiceRoleClient } from "@/lib/db/client";
import type { FaqRow } from "@/lib/types";

// 有効なFAQ全件をservice_role経由で取得する(docs/api-contract.md 3.5)。
// クライアントには一切公開しない(db/001_init.sqlでGRANT/RLSともに非公開)。
// is_active=falseのFAQ(管理画面で無効化されたもの)はAIへの注入対象から除外する(db/004_faq_admin.sql)。
export async function fetchAllFaqs(): Promise<FaqRow[]> {
  const db = createServiceRoleClient();
  const { data, error } = await db
    .from("faqs")
    .select("*")
    .eq("is_active", true)
    .order("id", { ascending: true });
  if (error) throw error;
  return data ?? [];
}
