// 案件4(FAQ編集UI) /api/operator/faqs系の契約適合性チェック(docs/api-contract.md 5.6)。
//
// 実行方法: node --env-file=.env.local scripts/check-faq-admin-api.ts
// (Node 24のネイティブTypeScript実行を使う。tsx/ts-nodeは追加しない。package.jsonは変更しない。)
// 事前に別ターミナルで `npm run dev -- -p 3002` を起動しておくこと。
//
// 【重要】このスクリプトは有効FAQの件数・合計文字数を一時的に上限(50件/20,000文字)付近まで操作する。
// 同時に他のFAQ依存テスト(check-ai-api.ts / check-faq-paraphrase-coverage.ts /
// check-faq-adjacent-robustness.ts)を並行実行しないこと(AIの応答が不安定になる)。
//
// テスト用に作成するFAQはquestionの先頭に必ず "[TEST] " を付ける。実行開始時に前回の残骸
// ("[TEST] "始まりのFAQ)があれば先に削除してから本体のテストを始め、finallyでも同様に
// "[TEST] "始まりのFAQを全て削除する。他の既存FAQ(通常運用のもの)には一切触れない。
//
// Cookieセッションの作り方はscripts/check-admin-api.tsと同じ方針
// (service_roleでgenerateLink→匿名クライアントでverifyOtp→@supabase/ssrのcreateServerClientに
// setSessionさせてCookieを生成し、実サーバーにfetchする)。

import { createClient as createServiceClient } from "@supabase/supabase-js";
import { createServerClient } from "@supabase/ssr";

const SUPABASE_URL = requireEnv("NEXT_PUBLIC_SUPABASE_URL");
const SUPABASE_ANON_KEY = requireEnv("NEXT_PUBLIC_SUPABASE_ANON_KEY");
const SERVICE_ROLE_KEY = requireEnv("SUPABASE_SERVICE_ROLE_KEY");
const BASE_URL = requireEnv("NEXT_PUBLIC_SITE_URL");

const TEST_PREFIX = "[TEST] ";
const MAX_ACTIVE_FAQ_COUNT = 50;
const MAX_ACTIVE_FAQ_TOTAL_CHARS = 20000;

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

type FaqRow = { id: number; category: string; question: string; answer: string; is_active: boolean };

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

  // "[TEST] "始まりのFAQを全て物理delete(他の既存FAQには一切触れない)。
  async function cleanupTestFaqs(label: string) {
    const { error } = await service.from("faqs").delete().like("question", `${TEST_PREFIX}%`);
    if (error) console.error(`${label}: [TEST]FAQ削除失敗: ${error.message}`);
  }

  async function countActiveFaqs(): Promise<number> {
    const { count, error } = await service
      .from("faqs")
      .select("id", { count: "exact", head: true })
      .eq("is_active", true);
    if (error) throw new Error(`有効FAQ件数取得失敗: ${error.message}`);
    return count ?? 0;
  }

  async function totalActiveFaqChars(): Promise<number> {
    const { data, error } = await service.from("faqs").select("question, answer").eq("is_active", true);
    if (error) throw new Error(`有効FAQ文字数取得失敗: ${error.message}`);
    return (data ?? []).reduce((sum, f) => sum + f.question.length + f.answer.length, 0);
  }

  try {
    await waitForServer();

    // --- 実行開始時のクリーンアップ(前回の異常終了の残骸対策) ---
    await cleanupTestFaqs("開始時");

    // --- テストユーザー作成 ---
    async function createTestUser(label: string) {
      const email = `case4-faq-admin-check-${label}-${RUN_ID}@example.invalid`;
      const { data, error } = await service.auth.admin.createUser({ email, email_confirm: true });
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
      if (verifyError || !verifyData.session) throw new Error(`verifyOtp失敗: ${verifyError?.message}`);
      return {
        access_token: verifyData.session.access_token,
        refresh_token: verifyData.session.refresh_token,
      };
    }

    const operator = await createTestUser("operator");
    const nonOperator = await createTestUser("nonoperator");

    const { error: opInsertError } = await service
      .from("operators")
      .insert({ id: operator.id, display_name: "検証用オペレーター(FAQ)" });
    if (opInsertError) throw new Error(`operators insert失敗: ${opInsertError.message}`);
    // nonOperatorはoperatorsに登録しない(非オペレーター検証用)。

    const operatorCookie = await sessionToCookieHeader(await signInAsTestUser(operator.email));
    const nonOperatorCookie = await sessionToCookieHeader(await signInAsTestUser(nonOperator.email));

    console.log("\n--- テストデータ作成完了 ---\n");

    const validBody = {
      category: "その他",
      question: `${TEST_PREFIX}検証用の質問です`,
      answer: "検証用の回答です。",
      isActive: true,
    };

    // --- 1. 非オペレーターの拒否 ---
    {
      const res = await postOperator("/api/operator/faqs", {
        cookie: nonOperatorCookie,
        origin: BASE_URL,
        body: validBody,
      });
      const json = res.json as ApiResult<unknown> | null;
      assert(
        "非オペレーターのFAQ作成はFORBIDDEN",
        json !== null && !json.ok && json.error.code === "FORBIDDEN",
        `status=${res.status} body=${JSON.stringify(res.json)}`
      );
    }

    // --- 2. 未ログイン(Cookie無し)の拒否 ---
    {
      const res = await postOperator("/api/operator/faqs", { origin: BASE_URL, body: validBody });
      const json = res.json as ApiResult<unknown> | null;
      assert(
        "未ログインのFAQ作成はUNAUTHORIZED",
        json !== null && !json.ok && json.error.code === "UNAUTHORIZED",
        `status=${res.status} body=${JSON.stringify(res.json)}`
      );
    }

    // --- 3. Origin不一致・欠落の拒否 ---
    {
      const res = await postOperator("/api/operator/faqs", {
        cookie: operatorCookie,
        origin: "http://evil.example.com",
        body: validBody,
      });
      const json = res.json as ApiResult<unknown> | null;
      assert(
        "Origin不一致はFORBIDDEN",
        json !== null && !json.ok && json.error.code === "FORBIDDEN",
        `status=${res.status} body=${JSON.stringify(res.json)}`
      );
    }
    {
      const res = await postOperator("/api/operator/faqs", {
        cookie: operatorCookie,
        origin: null,
        body: validBody,
      });
      const json = res.json as ApiResult<unknown> | null;
      assert(
        "Origin欠落はFORBIDDEN",
        json !== null && !json.ok && json.error.code === "FORBIDDEN",
        `status=${res.status} body=${JSON.stringify(res.json)}`
      );
    }

    // --- 4. 検証エラー ---
    const validationCases: { label: string; body: unknown }[] = [
      { label: "空白のみのquestion", body: { ...validBody, question: "   " } },
      { label: "不正なcategory", body: { ...validBody, category: "不正カテゴリ" } },
      { label: "201文字のquestion", body: { ...validBody, question: TEST_PREFIX + "あ".repeat(201) } },
      { label: "1001文字のanswer", body: { ...validBody, answer: "あ".repeat(1001) } },
    ];
    for (const { label, body } of validationCases) {
      const res = await postOperator("/api/operator/faqs", { cookie: operatorCookie, origin: BASE_URL, body });
      const json = res.json as ApiResult<unknown> | null;
      assert(
        `${label}はVALIDATION_ERROR`,
        json !== null && !json.ok && json.error.code === "VALIDATION_ERROR",
        `status=${res.status} body=${JSON.stringify(res.json)}`
      );
    }

    // --- 5. 正常な新規作成 ---
    let testFaqId: number | null = null;
    {
      const res = await postOperator("/api/operator/faqs", {
        cookie: operatorCookie,
        origin: BASE_URL,
        body: validBody,
      });
      const json = res.json as ApiResult<{ faq: FaqRow }> | null;
      assert(
        "正常な新規作成は成功しis_active=true",
        json !== null && json.ok && json.data.faq.is_active === true,
        JSON.stringify(json)
      );
      if (json?.ok) testFaqId = json.data.faq.id;
    }
    if (testFaqId === null) throw new Error("新規作成に失敗したため以降のテストを中断します");

    // --- 6. 正常な更新 ---
    {
      const updatedBody = { ...validBody, answer: "検証用の回答です(更新後)。" };
      const res = await postOperator(`/api/operator/faqs/${testFaqId}`, {
        cookie: operatorCookie,
        origin: BASE_URL,
        body: updatedBody,
      });
      const json = res.json as ApiResult<{ faq: FaqRow }> | null;
      assert(
        "正常な更新は成功し内容が反映される",
        json !== null && json.ok && json.data.faq.answer === updatedBody.answer,
        JSON.stringify(json)
      );
    }

    // --- 7. 更新時のVALIDATION_ERROR(他項目は維持されるので全項目必須での検証) ---
    {
      const res = await postOperator(`/api/operator/faqs/${testFaqId}`, {
        cookie: operatorCookie,
        origin: BASE_URL,
        body: { ...validBody, question: "" },
      });
      const json = res.json as ApiResult<unknown> | null;
      assert(
        "更新時の空questionはVALIDATION_ERROR",
        json !== null && !json.ok && json.error.code === "VALIDATION_ERROR",
        `status=${res.status} body=${JSON.stringify(res.json)}`
      );
    }

    // --- 8. 存在しないidの更新はNOT_FOUND(smallint範囲内の値を使う) ---
    {
      const res = await postOperator("/api/operator/faqs/9999", {
        cookie: operatorCookie,
        origin: BASE_URL,
        body: validBody,
      });
      const json = res.json as ApiResult<unknown> | null;
      assert(
        "存在しないidの更新はNOT_FOUND",
        json !== null && !json.ok && json.error.code === "NOT_FOUND",
        `status=${res.status} body=${JSON.stringify(res.json)}`
      );
    }

    // --- 8b. smallint範囲外のidはVALIDATION_ERROR(DBエラーで500にならないことの確認) ---
    {
      const res = await postOperator("/api/operator/faqs/999999", {
        cookie: operatorCookie,
        origin: BASE_URL,
        body: validBody,
      });
      const json = res.json as ApiResult<unknown> | null;
      assert(
        "smallint範囲外のidの更新はVALIDATION_ERROR",
        json !== null && !json.ok && json.error.code === "VALIDATION_ERROR",
        `status=${res.status} body=${JSON.stringify(res.json)}`
      );
    }

    // --- 9. 無効化すると一覧(is_active=true)から外れる(AIへの注入から外れることの確認) ---
    {
      const res = await postOperator(`/api/operator/faqs/${testFaqId}`, {
        cookie: operatorCookie,
        origin: BASE_URL,
        body: { ...validBody, isActive: false },
      });
      const json = res.json as ApiResult<{ faq: FaqRow }> | null;
      assert(
        "無効化への更新は成功しis_active=false",
        json !== null && json.ok && json.data.faq.is_active === false,
        JSON.stringify(json)
      );
    }
    {
      // fetchAllFaqs()相当のクエリ(is_active=trueフィルタ)で対象が含まれないことを直接DBで確認。
      const { data: activeFaqs, error } = await service.from("faqs").select("id").eq("is_active", true);
      if (error) throw new Error(`有効FAQ取得失敗: ${error.message}`);
      assert(
        "無効化したFAQはis_active=trueの一覧(AI注入対象)に含まれない",
        !(activeFaqs ?? []).some((f) => f.id === testFaqId),
        `testFaqId=${testFaqId}`
      );
    }

    // --- 10. 件数上限(50件) ---
    {
      // 直接service roleで、現在の有効件数が50件に達するまで最小限のテストFAQを追加する(セットアップ)。
      let seedIndex = 0;
      while ((await countActiveFaqs()) < MAX_ACTIVE_FAQ_COUNT) {
        const { error } = await service.from("faqs").insert({
          category: "その他",
          question: `${TEST_PREFIX}件数上限seed ${seedIndex}`,
          answer: "x",
          is_active: true,
        });
        if (error) throw new Error(`件数上限テスト用seed insert失敗: ${error.message}`);
        seedIndex += 1;
      }

      // 51件目の新規作成はVALIDATION_ERROR。
      const res = await postOperator("/api/operator/faqs", {
        cookie: operatorCookie,
        origin: BASE_URL,
        body: { ...validBody, question: `${TEST_PREFIX}51件目` },
      });
      const json = res.json as ApiResult<unknown> | null;
      assert(
        "有効FAQが50件の状態での新規作成はVALIDATION_ERROR",
        json !== null && !json.ok && json.error.code === "VALIDATION_ERROR",
        `status=${res.status} body=${JSON.stringify(res.json)}`
      );

      // 無効→有効の切替でも同様に件数チェックされることの確認(testFaqIdは手順9でis_active=falseにした)。
      const res2 = await postOperator(`/api/operator/faqs/${testFaqId}`, {
        cookie: operatorCookie,
        origin: BASE_URL,
        body: { ...validBody, isActive: true },
      });
      const json2 = res2.json as ApiResult<unknown> | null;
      assert(
        "有効FAQが50件の状態での無効→有効の切替はVALIDATION_ERROR",
        json2 !== null && !json2.ok && json2.error.code === "VALIDATION_ERROR",
        `status=${res2.status} body=${JSON.stringify(res2.json)}`
      );
    }

    // --- 件数上限テストで作成したFAQを片付け、文字数上限テストのために件数を空ける ---
    await cleanupTestFaqs("件数上限テスト後");

    // --- 11. 合計文字数上限(20,000文字) ---
    {
      // 直接service roleで、残り許容文字数が1200文字(質問200+回答1000の最大)未満になるまで埋める。
      let seedIndex = 0;
      while (MAX_ACTIVE_FAQ_TOTAL_CHARS - (await totalActiveFaqChars()) >= 1200) {
        const { error } = await service.from("faqs").insert({
          category: "その他",
          question: `${TEST_PREFIX}文字数上限seed ${seedIndex} ` + "あ".repeat(180),
          answer: "い".repeat(1000),
          is_active: true,
        });
        if (error) throw new Error(`文字数上限テスト用seed insert失敗: ${error.message}`);
        seedIndex += 1;
      }

      // 質問200文字+回答1000文字(最大)の新規作成は、残り許容文字数を超えるためVALIDATION_ERROR。
      const res = await postOperator("/api/operator/faqs", {
        cookie: operatorCookie,
        origin: BASE_URL,
        body: {
          category: "その他",
          question: TEST_PREFIX + "う".repeat(193),
          answer: "え".repeat(1000),
          isActive: true,
        },
      });
      const json = res.json as ApiResult<unknown> | null;
      assert(
        "有効FAQの合計文字数が上限付近での新規作成はVALIDATION_ERROR",
        json !== null && !json.ok && json.error.code === "VALIDATION_ERROR",
        `status=${res.status} body=${JSON.stringify(res.json)}`
      );
    }
  } finally {
    console.log("\n--- 片付け中(このスクリプトが作成した[TEST]付きFAQ・ユーザーのみ) ---");
    await cleanupTestFaqs("終了時");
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
