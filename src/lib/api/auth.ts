import "server-only";
import { createClient } from "@supabase/supabase-js";
import type { User } from "@supabase/supabase-js";
import { publicConfig } from "@/lib/config.public";
import { createServiceRoleClient } from "@/lib/db/client";

// ウィジェット(iframe)専用: Authorization: BearerヘッダーのJWTをSupabase Authに検証させる。
// Cookieには依存しない(docs/api-contract.md 4.1)。
export async function getUserFromBearerToken(request: Request): Promise<User | null> {
  const header = request.headers.get("authorization");
  if (!header?.startsWith("Bearer ")) return null;

  const token = header.slice("Bearer ".length).trim();
  if (!token) return null;

  const client = createClient(publicConfig.supabaseUrl, publicConfig.supabaseAnonKey);
  const { data, error } = await client.auth.getUser(token);
  if (error || !data.user) return null;
  return data.user;
}

// 管理画面向け: operatorsに行が存在するuidだけが「オペレーター」(docs/api-contract.md 4.2)。
export async function isOperator(userId: string): Promise<boolean> {
  const client = createServiceRoleClient();
  const { data, error } = await client.from("operators").select("id").eq("id", userId).maybeSingle();
  if (error) throw error;
  return data !== null;
}
