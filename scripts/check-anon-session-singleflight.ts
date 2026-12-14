// ウィジェットの匿名セッション取得(src/lib/supabase/anonymous-session.ts)が、
// 同時に複数回呼ばれても signInAnonymously を1回しか実行しないことを確認するスクリプト。
// 通し稽古で見つかった「会話作成とメッセージ送信で別のauth.uidが使われ、messagesのINSERTが
// RLS違反(403)になる」バグの再発防止用(README/AGENTS.md相当の作業ログはコミットメッセージ参照)。
//
// Node.js (v22.6+/v24) の組み込みTypeScriptサポートでそのまま実行できる(ビルド不要)。
//   node scripts/check-anon-session-singleflight.ts
//
// 完了後、このスクリプトが作成したテスト用の匿名ユーザーをservice_roleで削除する。
// .env*の値は絶対にログに出力しない。
import { createClient } from "@supabase/supabase-js";
import { loadEnvLocal } from "./_env.mjs";
import { ensureAnonymousSession } from "../src/lib/supabase/anonymous-session.ts";

loadEnvLocal();

const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
const anonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
const serviceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY;

if (!supabaseUrl || !anonKey || !serviceRoleKey) {
  console.error(
    "NEXT_PUBLIC_SUPABASE_URL / NEXT_PUBLIC_SUPABASE_ANON_KEY / SUPABASE_SERVICE_ROLE_KEY が.env.localに必要です"
  );
  process.exit(1);
}

// ブラウザのlocalStorage相当(Node上にはlocalStorageが無いため、差し替え可能にした
// createWidgetClient/ensureAnonymousSessionの動作を1クライアント分だけ模擬する)。
function memoryStorage() {
  const map = new Map<string, string>();
  return {
    getItem: (key: string) => (map.has(key) ? (map.get(key) ?? null) : null),
    setItem: (key: string, value: string) => void map.set(key, value),
    removeItem: (key: string) => void map.delete(key),
  };
}

const serviceClient = createClient(supabaseUrl, serviceRoleKey, { auth: { persistSession: false } });

const results: { label: string; pass: boolean; detail?: string }[] = [];
function record(label: string, pass: boolean, detail?: string) {
  results.push({ label, pass, detail });
  console.log(`${pass ? "OK " : "NG "} ${label}${detail ? " - " + detail : ""}`);
}

async function countUsersCreatedAfter(iso: string) {
  const { data, error } = await serviceClient.auth.admin.listUsers({ page: 1, perPage: 200 });
  if (error) throw error;
  return data.users.filter((u) => u.created_at > iso);
}

let cleanupUserId: string | null = null;

async function main() {
  const startIso = new Date().toISOString();

  // 1台のブラウザ(=1つのクライアント、1つのstorage)を模擬する。
  const client = createClient(supabaseUrl!, anonKey!, {
    auth: { persistSession: true, autoRefreshToken: false, storage: memoryStorage() },
  });

  // React Strict Modeでeffectが2回走る状況を模した、同時2回呼び出し。
  const [sessionA, sessionB] = await Promise.all([ensureAnonymousSession(client), ensureAnonymousSession(client)]);

  record(
    "同時に2回呼んでも同じauth.uidのセッションが返る",
    Boolean(sessionA?.user?.id) && sessionA.user.id === sessionB?.user?.id,
    `A=...${sessionA?.user?.id?.slice(-4)} B=...${sessionB?.user?.id?.slice(-4)}`
  );
  cleanupUserId = sessionA?.user?.id ?? null;

  const createdUsers = await countUsersCreatedAfter(startIso);
  record(
    "同時に2回呼んでもauth.usersが1件しか増えない",
    createdUsers.length === 1 && createdUsers[0].id === sessionA?.user?.id,
    `新規作成件数=${createdUsers.length}`
  );

  // ロック解消後(signInAnonymously完了後)の再呼び出しでも、保存済みセッションが再利用され
  // 新規サインインが起きないことを確認する。
  const sessionC = await ensureAnonymousSession(client);
  record("完了後の再呼び出しでも新規サインインが起きない", sessionC?.user?.id === sessionA?.user?.id);
}

main()
  .catch((err) => {
    console.error("検証中にエラーが発生しました:", err?.message ?? err);
    results.push({ label: "実行エラー", pass: false });
  })
  .finally(async () => {
    if (cleanupUserId) {
      await serviceClient.auth.admin.deleteUser(cleanupUserId).catch(() => {});
    }
    const failed = results.filter((r) => !r.pass);
    console.log("---");
    console.log(`${results.length}件中 ${results.length - failed.length}件 OK`);
    process.exit(failed.length > 0 ? 1 : 0);
  });
