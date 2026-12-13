import "server-only";
import { createClient as createSupabaseClient, type SupabaseClient } from "@supabase/supabase-js";
import { serverConfig } from "@/lib/config";
import type { Database } from "@/lib/supabase/database.types";

let cachedClient: SupabaseClient<Database> | undefined;

// RLSをバイパスするservice_role専用クライアント。ブラウザには絶対に渡さないこと。
export function createServiceRoleClient(): SupabaseClient<Database> {
  if (!cachedClient) {
    cachedClient = createSupabaseClient<Database>(
      serverConfig.supabaseUrl,
      serverConfig.supabaseServiceRoleKey,
      { auth: { persistSession: false } }
    );
  }
  return cachedClient;
}
