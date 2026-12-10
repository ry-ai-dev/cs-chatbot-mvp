import "server-only";
import { NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { isOperator } from "@/lib/api/auth";
import { serverConfig } from "@/lib/config";

// マジックリンクのPKCE codeを受け取り、Cookieセッションを確立する(docs/api-contract.md 4.2)。
// ログイン後にoperators名簿を確認し、名簿にいない人はセッションを破棄してログイン画面に戻す。
// リダイレクト先は常にserverConfig.siteUrl(固定値)起点にする(request.url由来のoriginは
// Hostヘッダーに依存するため使わない)。next等の外部遷移先パラメータは一切受け取らない。
export async function GET(request: Request) {
  const url = new URL(request.url);
  const code = url.searchParams.get("code");
  const loginUrl = new URL("/admin/login", serverConfig.siteUrl);

  if (!code) {
    loginUrl.searchParams.set("error", "invalid_link");
    return NextResponse.redirect(loginUrl);
  }

  const supabase = await createClient();
  const { data, error } = await supabase.auth.exchangeCodeForSession(code);
  if (error || !data.user) {
    loginUrl.searchParams.set("error", "invalid_link");
    return NextResponse.redirect(loginUrl);
  }

  const operator = await isOperator(data.user.id);
  if (!operator) {
    await supabase.auth.signOut();
    loginUrl.searchParams.set("error", "not_operator");
    return NextResponse.redirect(loginUrl);
  }

  return NextResponse.redirect(new URL("/admin", serverConfig.siteUrl));
}
