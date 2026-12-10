// 2人の匿名ユーザーが互いの会話を見れないこと(RLS・Realtimeの両方)を確認するスクリプト。
// docs/api-contract.md 9.2「他人の会話」/ 6章Realtime契約 の検証に相当。
// 作成したテストデータ(conversations/messages/匿名auth user)はservice_role経由で確認後に削除する。
//
// 事前条件: npm run dev -- -p 3003 で起動中、かつ.env.localにSupabaseプロジェクトの匿名サインインが
// 有効化されていること(Authentication > Providers > Anonymous Sign-ins)。
//
// 実行: node scripts/verify-widget-isolation.mjs
import { createClient } from "@supabase/supabase-js";
import { loadEnvLocal } from "./_env.mjs";

loadEnvLocal();

const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
const anonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
const serviceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY;

if (!supabaseUrl || !anonKey || !serviceRoleKey) {
  console.error("NEXT_PUBLIC_SUPABASE_URL / NEXT_PUBLIC_SUPABASE_ANON_KEY / SUPABASE_SERVICE_ROLE_KEY が.env.localに必要です");
  process.exit(1);
}

// 同一Node プロセス内で2クライアントのセッションを混在させないための、クライアントごとの
// 独立したメモリストレージ(ブラウザのlocalStorage相当。供給しないと内部で共有されうる)。
function memoryStorage() {
  const map = new Map();
  return {
    getItem: (key) => (map.has(key) ? map.get(key) : null),
    setItem: (key, value) => void map.set(key, value),
    removeItem: (key) => void map.delete(key),
  };
}

function makeAnonClient() {
  return createClient(supabaseUrl, anonKey, {
    auth: { persistSession: true, autoRefreshToken: false, storage: memoryStorage() },
  });
}

const results = [];
function record(label, pass, detail) {
  results.push({ label, pass, detail });
  console.log(`${pass ? "OK " : "NG "} ${label}${detail ? " - " + detail : ""}`);
}

function waitForEvent(channel, timeoutMs) {
  return new Promise((resolve) => {
    let settled = false;
    const timer = setTimeout(() => {
      if (!settled) {
        settled = true;
        resolve(null);
      }
    }, timeoutMs);
    channel._verifyResolve = (payload) => {
      if (!settled) {
        settled = true;
        clearTimeout(timer);
        resolve(payload);
      }
    };
  });
}

const serviceClient = createClient(supabaseUrl, serviceRoleKey, { auth: { persistSession: false } });

const cleanup = { conversationIds: [], userIds: [] };

async function main() {
  const clientA = makeAnonClient();
  const clientB = makeAnonClient();

  const { data: authA, error: authAErr } = await clientA.auth.signInAnonymously();
  const { data: authB, error: authBErr } = await clientB.auth.signInAnonymously();
  if (authAErr || authBErr || !authA.user || !authB.user) {
    throw new Error(
      "匿名サインインに失敗しました。Supabaseダッシュボードで匿名サインインが有効か確認してください: " +
        String(authAErr || authBErr)
    );
  }
  cleanup.userIds.push(authA.user.id, authB.user.id);

  const { data: convA, error: convAErr } = await clientA
    .from("conversations")
    .insert({ customer_id: authA.user.id })
    .select()
    .single();
  const { data: convB, error: convBErr } = await clientB
    .from("conversations")
    .insert({ customer_id: authB.user.id })
    .select()
    .single();
  if (convAErr || convBErr || !convA || !convB) {
    throw new Error("会話の作成に失敗しました: " + String(convAErr || convBErr));
  }
  cleanup.conversationIds.push(convA.id, convB.id);

  await clientA.from("messages").insert({ conversation_id: convA.id, sender_type: "customer", content: "Aのメッセージ" });
  await clientB.from("messages").insert({ conversation_id: convB.id, sender_type: "customer", content: "Bのメッセージ" });

  // --- REST(RLS)経由の一覧・単体取得での分離確認 ---
  const { data: listA } = await clientA.from("conversations").select("id");
  record(
    "一覧: Aの一覧にBの会話が含まれない",
    Array.isArray(listA) && listA.every((row) => row.id !== convB.id) && listA.some((row) => row.id === convA.id),
    `A一覧件数=${listA?.length ?? 0}`
  );

  const { data: crossRead } = await clientA.from("conversations").select("*").eq("id", convB.id).maybeSingle();
  record("単体取得: AがBの会話を直接IDで取得できない", crossRead === null);

  const { data: crossMessages } = await clientA.from("messages").select("*").eq("conversation_id", convB.id);
  record("メッセージ: AがBの会話のメッセージを取得できない", Array.isArray(crossMessages) && crossMessages.length === 0);

  // --- Realtime(postgres_changes)での分離確認 ---
  const channelA = clientA
    .channel(`verify-isolation-${convA.id}`)
    .on(
      "postgres_changes",
      { event: "INSERT", schema: "public", table: "messages", filter: `conversation_id=eq.${convA.id}` },
      (payload) => channelA._verifyResolve?.(payload)
    )
    .subscribe();

  await new Promise((resolve) => {
    channelA.on("system", {}, () => {});
    setTimeout(resolve, 1500); // subscribe完了を待つ簡易ウェイト
  });

  // Bの会話にservice_role経由でAI発言をINSERT(Aには届かないはず)
  const foreignWait = waitForEvent(channelA, 4000);
  await serviceClient.from("messages").insert({ conversation_id: convB.id, sender_type: "ai", content: "Bの会話へのAI応答" });
  const foreignPayload = await foreignWait;
  record("Realtime: Bの会話へのINSERTがAのチャンネルに届かない", foreignPayload === null);

  // Aの会話にservice_role経由でAI発言をINSERT(Aに届くはず)
  const ownWait = waitForEvent(channelA, 4000);
  await serviceClient.from("messages").insert({ conversation_id: convA.id, sender_type: "ai", content: "Aの会話へのAI応答" });
  const ownPayload = await ownWait;
  record("Realtime: Aの会話へのINSERTがAのチャンネルに届く", ownPayload !== null);

  await clientA.removeChannel(channelA);
}

async function cleanupTestData() {
  for (const id of cleanup.conversationIds) {
    await serviceClient.from("conversations").delete().eq("id", id); // messagesはFKのon delete cascadeで一緒に消える
  }
  for (const id of cleanup.userIds) {
    await serviceClient.auth.admin.deleteUser(id).catch(() => {});
  }
}

main()
  .catch((err) => {
    console.error("検証中にエラーが発生しました:", err?.message ?? err);
    results.push({ label: "実行エラー", pass: false });
  })
  .finally(async () => {
    await cleanupTestData();
    const failed = results.filter((r) => !r.pass);
    console.log("---");
    console.log(`${results.length}件中 ${results.length - failed.length}件 OK`);
    process.exit(failed.length > 0 ? 1 : 0);
  });
