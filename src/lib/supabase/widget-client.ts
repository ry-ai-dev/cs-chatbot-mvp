import { createClient, type SupabaseClient, type SupportedStorage } from "@supabase/supabase-js";
import { publicConfig } from "@/lib/config.public";
import type { Database } from "@/lib/supabase/database.types";
import { ensureAnonymousSession, resetAnonymousSessionLockForTesting } from "./anonymous-session";

export { ensureAnonymousSession };

// ウィジェット(iframe)専用クライアント。Cookie(src/lib/supabase/client.tsのcreateBrowserClient)
// ではなくlocalStorageでセッションを保持する。iframe=サードパーティコンテキストでの
// Cookie制限(Safari ITP等)を避けるため(docs/api-contract.md 4.1)。
// APIへはこのクライアントのaccess_tokenをAuthorization: Bearerヘッダーで明示的に渡す。
let cachedClient: SupabaseClient<Database> | undefined;

// storageを省略するとsupabase-jsの既定(ブラウザのwindow.localStorage)を使う。
// Node上のテスト(scripts/)にはlocalStorageが無いため、そこだけ明示的に差し替える。
export function createWidgetClient(storage?: SupportedStorage): SupabaseClient<Database> {
  if (!cachedClient) {
    cachedClient = createClient<Database>(publicConfig.supabaseUrl, publicConfig.supabaseAnonKey, {
      auth: {
        persistSession: true,
        autoRefreshToken: true,
        storageKey: "cs-chatbot-widget-auth",
        ...(storage ? { storage } : {}),
      },
    });
  }
  return cachedClient;
}

// テスト専用: モジュールキャッシュをリセットする(Node上のテストでクライアントを作り直すため)。
export function resetWidgetClientForTesting(): void {
  cachedClient = undefined;
  resetAnonymousSessionLockForTesting();
}
