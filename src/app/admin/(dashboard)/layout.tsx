import "server-only";
import type { ReactNode } from "react";
import Link from "next/link";
import { redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { isOperator } from "@/lib/api/auth";
import { createServiceRoleClient } from "@/lib/db/client";
import LogoutButton from "../_components/LogoutButton";

// /admin配下(ログイン・callback以外)の共通ガード。名簿にいない人は/admin/loginへ戻す(要件2)。
export default async function AdminDashboardLayout({ children }: { children: ReactNode }) {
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
  const { data: operatorRow } = await db
    .from("operators")
    .select("display_name")
    .eq("id", data.user.id)
    .maybeSingle();

  return (
    <div className="admin-shell">
      <header className="admin-header">
        <nav className="admin-header-nav">
          <Link href="/admin">対応待ちボード</Link>
          <Link href="/admin/faqs">FAQ管理</Link>
        </nav>
        <div className="admin-header-right">
          <span>{operatorRow?.display_name ?? data.user.email}</span>
          <LogoutButton />
        </div>
      </header>
      <main className="admin-main">{children}</main>
    </div>
  );
}
