import "server-only";
import { createServiceRoleClient } from "@/lib/db/client";
import type { FaqRow } from "@/lib/types";

// FAQ18件をservice_role経由で全件取得する(docs/api-contract.md 3.5)。
// クライアントには一切公開しない(db/001_init.sqlでGRANT/RLSともに非公開)。
export async function fetchAllFaqs(): Promise<FaqRow[]> {
  const db = createServiceRoleClient();
  const { data, error } = await db.from("faqs").select("*").order("id", { ascending: true });
  if (error) throw error;
  return data ?? [];
}
