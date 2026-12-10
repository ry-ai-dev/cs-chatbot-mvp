import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { publicConfig } from "@/lib/config.public";
import type { Database } from "@/lib/supabase/database.types";

// ウィジェット(iframe)専用クライアント。Cookie(src/lib/supabase/client.tsのcreateBrowserClient)
// ではなくlocalStorageでセッションを保持する。iframe=サードパーティコンテキストでの
// Cookie制限(Safari ITP等)を避けるため(docs/api-contract.md 4.1)。
// APIへはこのクライアントのaccess_tokenをAuthorization: Bearerヘッダーで明示的に渡す。
let cachedClient: SupabaseClient<Database> | undefined;

export function createWidgetClient(): SupabaseClient<Database> {
  if (!cachedClient) {
    cachedClient = createClient<Database>(publicConfig.supabaseUrl, publicConfig.supabaseAnonKey, {
      auth: {
        persistSession: true,
        autoRefreshToken: true,
        storageKey: "cs-chatbot-widget-auth",
      },
    });
  }
  return cachedClient;
}
