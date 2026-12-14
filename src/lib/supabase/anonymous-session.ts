import type { Session, SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/lib/supabase/database.types";

// publicConfigに依存しない(=env読み込みなしで)Node上からも直接importできるよう、
// widget-client.tsから分離している(scripts/配下のテストから相対パスでimportするため)。

let signInPromise: Promise<Session> | null = null;

function startAnonymousSignIn(client: SupabaseClient<Database>): Promise<Session> {
  return client.auth.signInAnonymously().then(({ data, error }) => {
    if (error || !data.session) throw error ?? new Error("anonymous sign-in failed");
    return data.session;
  });
}

// ブラウザ(=このクライアント)ごとに匿名セッションを1つだけにする。
// (a) まず保存済みセッションを確認し、あればそれを返す。なければsignInAnonymouslyを1回だけ実行する。
// (b) 同時に複数回呼ばれても、進行中の1つのPromiseを共有する(モジュールレベルのsignInPromise)。
// これにより React Strict Mode でeffectが2回走っても匿名ユーザーが2件作られず、
// 会話作成・メッセージ送信・/api/ai/respondのBearer・Realtimeが常に同じauth.uid()を使う。
export async function ensureAnonymousSession(client: SupabaseClient<Database>): Promise<Session> {
  const { data } = await client.auth.getSession();
  if (data.session) return data.session;

  if (!signInPromise) {
    signInPromise = startAnonymousSignIn(client).catch((err) => {
      signInPromise = null;
      throw err;
    });
  }
  return signInPromise;
}

// テスト専用: 進行中/確定済みのロックをリセットする。
export function resetAnonymousSessionLockForTesting(): void {
  signInPromise = null;
}
