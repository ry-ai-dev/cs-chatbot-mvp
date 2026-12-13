// 案件4(管理画面レーン)の契約適合性チェック(docs/api-contract.md 5章・9.2)。
//
// 実行方法: node --env-file=.env.local scripts/check-admin-api.ts
// (Node 24のネイティブTypeScript実行を使う。tsx/ts-nodeは追加しない。package.jsonは変更しない。)
// 事前に別ターミナルで `npm run dev -- -p 3002` を起動しておくこと。
//
// Cookieセッションの作り方(方針):
//   1. service_roleで auth.admin.generateLink({type:'magiclink'}) → token_hash取得 →
//      匿名クライアントで auth.verifyOtp({token_hash, type:'magiclink'}) を呼び、実際にメール
//      リンクを送信・クリックせずに access_token/refresh_token を取得する。
//   2. 得たSessionを、本物の @supabase/ssr の createServerClient(インメモリCookieストア)に
//      auth.setSession() で渡し、ライブラリ自身にCookie名・値(チャンク分割・base64url化を含む)
//      を生成させる(自前では再実装しない。src/lib/supabase/server.ts と同じCookie形式になる)。
//   3. 生成されたCookieをそのまま Cookie ヘッダーとして付け、localhost:3002 に直接fetchする。
//
// このスクリプトが作成したテストデータ(operators/auth.users/conversations)だけを
// finally で片づける。他レーンのデータは一切クエリ・削除しない。

import { createClient as createServiceClient } from "@supabase/supabase-js";
import { createServerClient } from "@supabase/ssr";

const SUPABASE_URL = requireEnv("NEXT_PUBLIC_SUPABASE_URL");
const SUPABASE_ANON_KEY = requireEnv("NEXT_PUBLIC_SUPABASE_ANON_KEY");
const SERVICE_ROLE_KEY = requireEnv("SUPABASE_SERVICE_ROLE_KEY");
const BASE_URL = requireEnv("NEXT_PUBLIC_SITE_URL");

function requireEnv(name: string): string {
  const value = process.env[name];
  if (!value) {
    console.error(`環境変数 ${name} が設定されていません。--env-file=.env.local を指定してください。`);
    process.exit(1);
  }
  return value;
}

type ApiResult<T> =
  | { ok: true; data: T }
  | { ok: false; error: { code: string; message: string } };

type Session = { access_token: string; refresh_token: string };

type CookieEntry = { name: string; value: string };

const RUN_ID = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;

const results: { name: string; pass: boolean; detail?: string }[] = [];

function record(name: string, pass: boolean, detail?: string) {
  results.push({ name, pass, detail });
  const mark = pass ? "OK " : "FAIL";
  console.log(`[${mark}] ${name}${detail ? " - " + detail : ""}`);
}

function assert(name: string, condition: boolean, detail?: string) {
  record(name, condition, detail);
}

// 本物の@supabase/ssrにCookie生成を任せる(src/lib/supabase/server.tsと同じCookie形式)。
async function sessionToCookieHeader(session: Session): Promise<string> {
  const store = new Map<string, string>();
  const client = createServerClient(SUPABASE_URL, SUPABASE_ANON_KEY, {
    cookies: {
      getAll(): CookieEntry[] {
        return Array.from(store.entries()).map(([name, value]) => ({ name, value }));
      },
      setAll(cookiesToSet: { name: string; value: string; options: { maxAge?: number } }[]) {
        for (const { name, value, options } of cookiesToSet) {
          if (!value || options?.maxAge === 0) {
            store.delete(name);
          } else {
            store.set(name, value);
          }
        }
      },
    },
  });

  const { error } = await client.auth.setSession({
    access_token: session.access_token,
    refresh_token: session.refresh_token,
  });
  if (error) {
    throw new Error(`setSession失敗: ${error.message}`);
  }
  if (store.size === 0) {
    throw new Error("Cookieストアが空です(setSessionがCookieを書き込みませんでした)");
  }
  return Array.from(store.entries())
    .map(([name, value]) => `${name}=${value}`)
    .join("; ");
}

async function postOperator(
  path: string,
  options: { cookie?: string; origin?: string | null; body?: unknown } = {}
): Promise<{ status: number; json: ApiResult<unknown> | null }> {
  const headers: Record<string, string> = { "Content-Type": "application/json" };
  if (options.cookie) headers.Cookie = options.cookie;
  if (options.origin) headers.Origin = options.origin;

  const res = await fetch(`${BASE_URL}${path}`, {
    method: "POST",
    headers,
    body: options.body === undefined ? undefined : JSON.stringify(options.body),
  });
  let json: ApiResult<unknown> | null = null;
  try {
    json = (await res.json()) as ApiResult<unknown>;
  } catch {
    json = null;
  }
  return { status: res.status, json };
}

async function getAdminPage(
  path: string,
  options: { cookie?: string } = {}
): Promise<{ status: number; location: string | null }> {
  const headers: Record<string, string> = {};
  if (options.cookie) headers.Cookie = options.cookie;
  const res = await fetch(`${BASE_URL}${path}`, { headers, redirect: "manual" });
  return { status: res.status, location: res.headers.get("location") };
}

async function waitForServer(): Promise<void> {
  const deadline = Date.now() + 30_000;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`${BASE_URL}/admin/login`);
      if (res.ok) return;
    } catch {
      // サーバー起動待ち
    }
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
  throw new Error(`開発サーバー(${BASE_URL})に接続できませんでした。npm run dev -- -p 3002 を起動してください。`);
}

async function main() {
  const service = createServiceClient(SUPABASE_URL, SERVICE_ROLE_KEY, {
    auth: { persistSession: false },
  });
  const anon = createServiceClient(SUPABASE_URL, SUPABASE_ANON_KEY, {
    auth: { persistSession: false },
  });

  const createdUserIds: string[] = [];
  let conversationId: string | null = null;

  try {
    await waitForServer();

    // --- テストデータ作成 ---
    async function createTestUser(label: string) {
      const email = `case4-admin-console-check-${label}-${RUN_ID}@example.invalid`;
      const { data, error } = await service.auth.admin.createUser({
        email,
        email_confirm: true,
      });
      if (error || !data.user) throw new Error(`テストユーザー作成失敗(${label}): ${error?.message}`);
      createdUserIds.push(data.user.id);
      return { id: data.user.id, email };
    }

    async function signInAsTestUser(email: string): Promise<Session> {
      const { data: linkData, error: linkError } = await service.auth.admin.generateLink({
        type: "magiclink",
        email,
      });
      if (linkError || !linkData) throw new Error(`generateLink失敗: ${linkError?.message}`);
      const tokenHash = linkData.properties?.hashed_token;
      if (!tokenHash) throw new Error("hashed_tokenが取得できませんでした");

      const { data: verifyData, error: verifyError } = await anon.auth.verifyOtp({
        token_hash: tokenHash,
        type: "magiclink",
      });
      if (verifyError || !verifyData.session) {
        throw new Error(`verifyOtp失敗: ${verifyError?.message}`);
      }
      return {
        access_token: verifyData.session.access_token,
        refresh_token: verifyData.session.refresh_token,
      };
    }

    const operatorA = await createTestUser("operatorA");
    const operatorB = await createTestUser("operatorB");
    const nonOperator = await createTestUser("nonoperator");
    const customer = await createTestUser("customer");

    const { error: opAInsertError } = await service
      .from("operators")
      .insert({ id: operatorA.id, display_name: "検証用オペレーターA" });
    if (opAInsertError) throw new Error(`operators insert失敗(A): ${opAInsertError.message}`);
    const { error: opBInsertError } = await service
      .from("operators")
      .insert({ id: operatorB.id, display_name: "検証用オペレーターB" });
    if (opBInsertError) throw new Error(`operators insert失敗(B): ${opBInsertError.message}`);
    // nonOperatorはoperatorsに登録しない(非オペレーター検証用)。

    const operatorACookie = await sessionToCookieHeader(await signInAsTestUser(operatorA.email));
    const operatorBCookie = await sessionToCookieHeader(await signInAsTestUser(operatorB.email));
    const nonOperatorCookie = await sessionToCookieHeader(await signInAsTestUser(nonOperator.email));

    const { data: conversation, error: convError } = await service
      .from("conversations")
      .insert({
        customer_id: customer.id,
        status: "waiting_operator",
        category: "配送",
        escalation_reason: "no_faq_match",
      })
      .select()
      .single();
    if (convError || !conversation) throw new Error(`テスト会話作成失敗: ${convError?.message}`);
    conversationId = conversation.id;

    const { error: msgError } = await service.from("messages").insert({
      conversation_id: conversationId,
      sender_type: "customer",
      content: "検証用: 配送状況について教えてください。",
    });
    if (msgError) throw new Error(`テストメッセージ作成失敗: ${msgError.message}`);

    console.log(`\n--- テストデータ作成完了 (conversationId=${conversationId}) ---\n`);

    // --- 1. 非オペレーターの拒否 ---
    {
      const res = await postOperator(`/api/operator/conversations/${conversationId}/claim`, {
        cookie: nonOperatorCookie,
        origin: BASE_URL,
      });
      const json = res.json as ApiResult<unknown> | null;
      assert(
        "非オペレーターのAPI呼び出しはFORBIDDEN",
        json !== null && !json.ok && json.error.code === "FORBIDDEN",
        `status=${res.status} body=${JSON.stringify(res.json)}`
      );
    }
    {
      const res = await getAdminPage("/admin", { cookie: nonOperatorCookie });
      assert(
        "非オペレーターの/adminアクセスはログイン画面へリダイレクト",
        res.status >= 300 && res.status < 400 && (res.location ?? "").includes("/admin/login"),
        `status=${res.status} location=${res.location}`
      );
    }
    {
      const res = await getAdminPage("/admin");
      assert(
        "未ログインの/adminアクセスはログイン画面へリダイレクト",
        res.status >= 300 && res.status < 400 && (res.location ?? "").includes("/admin/login"),
        `status=${res.status} location=${res.location}`
      );
    }

    // --- 2. Origin不一致・欠落の拒否(DBを変更しないことを確認するため適当なidで良い) ---
    {
      const res = await postOperator(`/api/operator/conversations/${conversationId}/claim`, {
        cookie: operatorACookie,
        origin: "http://evil.example.com",
      });
      const json = res.json as ApiResult<unknown> | null;
      assert(
        "Origin不一致はFORBIDDEN",
        json !== null && !json.ok && json.error.code === "FORBIDDEN",
        `status=${res.status} body=${JSON.stringify(res.json)}`
      );
    }
    {
      const res = await postOperator(`/api/operator/conversations/${conversationId}/claim`, {
        cookie: operatorACookie,
        origin: null,
      });
      const json = res.json as ApiResult<unknown> | null;
      assert(
        "Origin欠落はFORBIDDEN",
        json !== null && !json.ok && json.error.code === "FORBIDDEN",
        `status=${res.status} body=${JSON.stringify(res.json)}`
      );
    }

    // --- NOT_FOUND(存在しない会話id) ---
    {
      const res = await postOperator(`/api/operator/conversations/00000000-0000-0000-0000-000000000000/claim`, {
        cookie: operatorACookie,
        origin: BASE_URL,
      });
      const json = res.json as ApiResult<unknown> | null;
      assert(
        "存在しない会話idのclaimはNOT_FOUND",
        json !== null && !json.ok && json.error.code === "NOT_FOUND",
        `status=${res.status} body=${JSON.stringify(res.json)}`
      );
    }

    // --- 3. 2人が同時claim、1人だけ成功 ---
    const [claimAResult, claimBResult] = await Promise.all([
      postOperator(`/api/operator/conversations/${conversationId}/claim`, {
        cookie: operatorACookie,
        origin: BASE_URL,
      }),
      postOperator(`/api/operator/conversations/${conversationId}/claim`, {
        cookie: operatorBCookie,
        origin: BASE_URL,
      }),
    ]);
    const claimAJson = claimAResult.json as ApiResult<{ conversation: { assigned_operator_id: string } }> | null;
    const claimBJson = claimBResult.json as ApiResult<{ conversation: { assigned_operator_id: string } }> | null;
    const aWon = claimAJson?.ok === true;
    const bWon = claimBJson?.ok === true;
    assert(
      "同時claimは1人だけ成功",
      aWon !== bWon,
      `A: ok=${claimAJson?.ok} ${JSON.stringify(claimAJson)} / B: ok=${claimBJson?.ok} ${JSON.stringify(claimBJson)}`
    );
    const loserJson = aWon ? claimBJson : claimAJson;
    assert(
      "claimに敗れた側はCONFLICT",
      loserJson !== null && !loserJson.ok && loserJson.error.code === "CONFLICT",
      JSON.stringify(loserJson)
    );
    const winnerCookie = aWon ? operatorACookie : operatorBCookie;
    const loserCookie = aWon ? operatorBCookie : operatorACookie;
    const winnerLabel = aWon ? "A" : "B";
    console.log(`  (claim勝者: operator${winnerLabel})`);

    // --- 4. 担当外のcloseはCONFLICT ---
    {
      const res = await postOperator(`/api/operator/conversations/${conversationId}/close`, {
        cookie: loserCookie,
        origin: BASE_URL,
      });
      const json = res.json as ApiResult<unknown> | null;
      assert(
        "担当外のcloseはCONFLICT",
        json !== null && !json.ok && json.error.code === "CONFLICT",
        `status=${res.status} body=${JSON.stringify(res.json)}`
      );
    }

    // --- VALIDATION_ERROR(空文字content) ---
    {
      const res = await postOperator(`/api/operator/conversations/${conversationId}/messages`, {
        cookie: winnerCookie,
        origin: BASE_URL,
        body: { content: "" },
      });
      const json = res.json as ApiResult<unknown> | null;
      assert(
        "空のcontentはVALIDATION_ERROR",
        json !== null && !json.ok && json.error.code === "VALIDATION_ERROR",
        `status=${res.status} body=${JSON.stringify(res.json)}`
      );
    }

    // --- 5. 返信とcloseの一連 ---
    {
      const res = await postOperator(`/api/operator/conversations/${conversationId}/messages`, {
        cookie: winnerCookie,
        origin: BASE_URL,
        body: { content: "検証用の返信です。配送状況を確認しますので少々お待ちください。" },
      });
      const json = res.json as
        | ApiResult<{ message: { sender_type: string; sender_operator_id: string | null; content: string } }>
        | null;
      const winnerId = aWon ? operatorA.id : operatorB.id;
      assert(
        "返信は成功しsender_type=operator/sender_operator_id=自分",
        json !== null &&
          json.ok &&
          json.data.message.sender_type === "operator" &&
          json.data.message.sender_operator_id === winnerId,
        JSON.stringify(json)
      );
    }
    {
      const res = await postOperator(`/api/operator/conversations/${conversationId}/close`, {
        cookie: winnerCookie,
        origin: BASE_URL,
      });
      const json = res.json as ApiResult<{ conversation: { status: string } }> | null;
      assert(
        "担当者本人のcloseは成功しstatus=closed",
        json !== null && json.ok && json.data.conversation.status === "closed",
        JSON.stringify(json)
      );
    }
    {
      const res = await postOperator(`/api/operator/conversations/${conversationId}/messages`, {
        cookie: winnerCookie,
        origin: BASE_URL,
        body: { content: "close後の返信(拒否されるはず)" },
      });
      const json = res.json as ApiResult<unknown> | null;
      assert(
        "close後の返信はFORBIDDEN",
        json !== null && !json.ok && json.error.code === "FORBIDDEN",
        `status=${res.status} body=${JSON.stringify(res.json)}`
      );
    }
    {
      const res = await postOperator(`/api/operator/conversations/${conversationId}/close`, {
        cookie: winnerCookie,
        origin: BASE_URL,
      });
      const json = res.json as ApiResult<unknown> | null;
      assert(
        "close後の再closeはCONFLICT",
        json !== null && !json.ok && json.error.code === "CONFLICT",
        `status=${res.status} body=${JSON.stringify(res.json)}`
      );
    }
  } finally {
    console.log("\n--- 片付け中(このスクリプトが作成したデータのみ) ---");
    if (conversationId) {
      const { error } = await service.from("conversations").delete().eq("id", conversationId);
      if (error) console.error(`conversations削除失敗: ${error.message}`);
    }
    for (const id of createdUserIds) {
      const { error } = await service.auth.admin.deleteUser(id);
      if (error) console.error(`auth.users削除失敗(${id}): ${error.message}`);
    }
    console.log("片付け完了。");
  }

  console.log("\n=== 結果一覧 ===");
  for (const r of results) {
    console.log(`${r.pass ? "OK  " : "FAIL"} ${r.name}`);
  }
  const failed = results.filter((r) => !r.pass);
  console.log(`\n合計 ${results.length} 件 / 失敗 ${failed.length} 件`);
  if (failed.length > 0) {
    process.exitCode = 1;
  }
}

main().catch((error) => {
  console.error("スクリプト実行エラー:", error);
  process.exitCode = 1;
});
