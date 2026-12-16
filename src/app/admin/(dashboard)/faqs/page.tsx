import "server-only";
import { redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { isOperator } from "@/lib/api/auth";
import { createServiceRoleClient } from "@/lib/db/client";
import FaqAdmin from "../../_components/FaqAdmin";

export default async function AdminFaqsPage() {
  // (dashboard)/layout.tsxと同じガード。service_roleで機微なFAQ全件を読む前に
  // このページ自身でも確認する(layoutは画面遷移のたびに再実行されるとは限らないため)。
  const supabase = await createClient();
  const { data, error } = await supabase.auth.getUser();
  if (error || !data.user) {
    redirect("/admin/login");
  }

  const operator = await isOperator(data.user.id);
  if (!operator) {
    redirect("/admin/login?error=not_operator");
  }

  const db = createServiceRoleClient();
  const { data: faqs } = await db.from("faqs").select("*").order("id", { ascending: true });

  return <FaqAdmin initialFaqs={faqs ?? []} />;
}
