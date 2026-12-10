import { createServerClient } from "@supabase/ssr";
import { NextResponse, type NextRequest } from "next/server";
import { publicConfig } from "@/lib/config.public";

// 管理画面(Cookieベースのセッション)のトークンリフレッシュ用。
// Next.js 16で middleware.ts は proxy.ts に名称変更された(エクスポート関数名も proxy)。
// /widget と /api/ai はCookieを使わない(docs/api-contract.md 4.1, 4.3)ためmatcherで除外する。
export async function proxy(request: NextRequest) {
  let response = NextResponse.next({ request });

  const supabase = createServerClient(publicConfig.supabaseUrl, publicConfig.supabaseAnonKey, {
    cookies: {
      getAll() {
        return request.cookies.getAll();
      },
      setAll(cookiesToSet) {
        for (const { name, value } of cookiesToSet) {
          request.cookies.set(name, value);
        }
        response = NextResponse.next({ request });
        for (const { name, value, options } of cookiesToSet) {
          response.cookies.set(name, value, options);
        }
      },
    },
  });

  // getSession()だけではトークンは更新されないため、getUser()を呼んでリフレッシュを発生させる。
  await supabase.auth.getUser();

  return response;
}

export const config = {
  matcher: ["/((?!_next/static|_next/image|favicon.ico|widget|api/ai).*)"],
};
