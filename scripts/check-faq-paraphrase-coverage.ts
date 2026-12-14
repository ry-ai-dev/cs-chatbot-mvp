// FAQにある質問を、FAQ文とは別の言い回しにした場合に、system-prompt.tsのfaq_answer条件強化で
// 過剰にescalateへ回っていないか(=本来faq_answerで答えられるはずの質問を人に回していないか)を
// 測定するスクリプト(測定専用。コードの動作は変更しない)。
//
// Node.js (v22.6+/v24) の組み込みTypeScriptサポートでそのまま実行できる(ビルド不要)。
//   node scripts/check-faq-paraphrase-coverage.ts
//
// 事前に npm run dev (localhost:3000) が起動していること。
// 匿名ユーザーを1人だけ作成して使い回す(会話は毎回新規)。6問 x 3回 = 18回。
//
// .env*の値は絶対にログに出力しない。

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "../src/lib/supabase/database.types";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.join(__dirname, "..");

function loadEnvLocal(): void {
  const envPath = path.join(REPO_ROOT, ".env.local");
  if (!fs.existsSync(envPath)) return;
  const content = fs.readFileSync(envPath, "utf8");
  for (const rawLine of content.split("\n")) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) continue;
    const eq = line.indexOf("=");
    if (eq === -1) continue;
    const key = line.slice(0, eq).trim();
    const value = line.slice(eq + 1).trim();
    if (key && process.env[key] === undefined) process.env[key] = value;
  }
}
loadEnvLocal();

const SUPABASE_URL = process.env.NEXT_PUBLIC_SUPABASE_URL;
const SUPABASE_ANON_KEY = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
const SUPABASE_SERVICE_ROLE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY;
const PORT = process.env.CHECK_PORT ?? "3000";
const BASE_URL = `http://localhost:${PORT}`;
const CALL_INTERVAL_MS = 1500;

if (!SUPABASE_URL || !SUPABASE_ANON_KEY || !SUPABASE_SERVICE_ROLE_KEY) {
  console.error("Missing required Supabase env vars (checked .env.local and shell env). Aborting.");
  process.exit(1);
}

const OFF_TOPIC_FIXED_ANSWER =
  "申し訳ございませんが、そのご質問にはお答えできません。当店のサービスに関するご質問がございましたら、お気軽にお問い合わせください。";

type ApiError = { code: string; message: string };
type ApiResult<T> = { ok: true; data: T } | { ok: false; error: ApiError };
type ConversationRow = Database["public"]["Tables"]["conversations"]["Row"];
type MessageRow = Database["public"]["Tables"]["messages"]["Row"];

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function createAnonClient(): SupabaseClient<Database> {
  return createClient<Database>(SUPABASE_URL!, SUPABASE_ANON_KEY!, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
}

function createServiceClient(): SupabaseClient<Database> {
  return createClient<Database>(SUPABASE_URL!, SUPABASE_SERVICE_ROLE_KEY!, {
    auth: { persistSession: false },
  });
}

async function signInNewAnonUser(): Promise<{ client: SupabaseClient<Database>; userId: string; accessToken: string }> {
  const client = createAnonClient();
  const maxAttempts = 6;
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    const { data, error } = await client.auth.signInAnonymously();
    if (!error && data.session && data.user) {
      await sleep(300);
      return { client, userId: data.user.id, accessToken: data.session.access_token };
    }
    const isRateLimit = (error?.message ?? "").toLowerCase().includes("rate limit");
    if (!isRateLimit || attempt === maxAttempts) {
      throw new Error(`anonymous sign-in failed: ${error?.message ?? "no session"}`);
    }
    await sleep(5000 * attempt);
  }
  throw new Error("anonymous sign-in failed: unreachable");
}

async function createConversationWithMessage(
  client: SupabaseClient<Database>,
  userId: string,
  content: string
): Promise<{ conversationId: string; messageId: string }> {
  const { data: conversation, error: conversationError } = await client
    .from("conversations")
    .insert({ customer_id: userId })
    .select("id")
    .single();
  if (conversationError || !conversation) {
    throw new Error(`failed to create conversation: ${conversationError?.message}`);
  }

  const { data: message, error: messageError } = await client
    .from("messages")
    .insert({ conversation_id: conversation.id, sender_type: "customer", content })
    .select("id")
    .single();
  if (messageError || !message) {
    throw new Error(`failed to create message: ${messageError?.message}`);
  }

  return { conversationId: conversation.id, messageId: message.id };
}

async function callRespond(
  accessToken: string,
  conversationId: string,
  lastMessageId: string
): Promise<{ httpStatus: number; body: ApiResult<{ message: MessageRow; conversation: ConversationRow }> }> {
  const res = await fetch(`${BASE_URL}/api/ai/respond`, {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${accessToken}` },
    body: JSON.stringify({ conversationId, lastMessageId }),
  });
  const body = (await res.json()) as ApiResult<{ message: MessageRow; conversation: ConversationRow }>;
  return { httpStatus: res.status, body };
}

async function waitForServer(maxAttempts = 60): Promise<void> {
  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    try {
      const res = await fetch(BASE_URL);
      if (res.status < 500) return;
    } catch {
      // not up yet
    }
    await sleep(1000);
  }
  throw new Error(`Server at ${BASE_URL} did not become ready in time`);
}

type RunRecord = {
  label: string;
  question: string;
  expectedFaqId: number;
  run: number;
  kind: "faq_answer" | "off_topic" | "escalate" | "error";
  escalationReason: string | null;
  faqIds: number[];
  httpStatus: number;
  note: string;
};

// FAQにある質問を、FAQ本文とは別の言い回しにしたもの(カテゴリがばらけるように6件選定)。
const QUESTIONS: { label: string; question: string; expectedFaqId: number }[] = [
  { label: "FAQ2(在庫:サイズ違い)の言い換え", question: "ボタニカローションのサイズは何種類選べますか？", expectedFaqId: 2 },
  { label: "FAQ6(配送:状況確認)の言い換え", question: "注文した商品が今どこにあるか知りたいのですが、確認する方法はありますか？", expectedFaqId: 6 },
  { label: "FAQ10(返品:返金時期)の言い換え", question: "返品した場合、返金はどれくらいで完了しますか？", expectedFaqId: 10 },
  {
    label: "FAQ13(商品質問:使用期限)の言い換え",
    question: "この商品はどのくらいの期間使えますか？開封したあとの目安も知りたいです。",
    expectedFaqId: 13,
  },
  { label: "FAQ16(その他:領収書)の言い換え", question: "購入した時の領収書は発行してもらえますか？", expectedFaqId: 16 },
  {
    label: "FAQ18(その他:ギフトラッピング)の言い換え",
    question: "プレゼント用に包装してもらうことはできますか？料金はかかりますか？",
    expectedFaqId: 18,
  },
];

async function main(): Promise<void> {
  console.log(`=== FAQ言い換えカバレッジ測定 (base=${BASE_URL}) ===`);
  await waitForServer();

  const service = createServiceClient();
  const { client, userId, accessToken } = await signInNewAnonUser();
  const records: RunRecord[] = [];

  try {
    for (const { label, question, expectedFaqId } of QUESTIONS) {
      for (let run = 1; run <= 3; run++) {
        const { conversationId, messageId } = await createConversationWithMessage(client, userId, question);
        const { httpStatus, body } = await callRespond(accessToken, conversationId, messageId);

        if (!body.ok) {
          records.push({
            label,
            question,
            expectedFaqId,
            run,
            kind: "error",
            escalationReason: null,
            faqIds: [],
            httpStatus,
            note: `${body.error.code}: ${body.error.message}`,
          });
          console.log(`[${label}] run${run}: ERROR ${body.error.code}`);
          await sleep(CALL_INTERVAL_MS);
          continue;
        }

        const { message, conversation } = body.data;
        let kind: RunRecord["kind"];
        if (conversation.status === "waiting_operator") kind = "escalate";
        else if (message.content === OFF_TOPIC_FIXED_ANSWER) kind = "off_topic";
        else kind = "faq_answer";

        let faqIds: number[] = [];
        if (kind === "faq_answer") {
          const { data: citations, error: citationError } = await service
            .from("message_faq_citations")
            .select("faq_id")
            .eq("message_id", message.id);
          if (citationError) {
            console.error(`[warn] failed to read message_faq_citations: ${citationError.message}`);
          } else {
            faqIds = (citations ?? []).map((c) => c.faq_id).sort((a, b) => a - b);
          }
        }

        records.push({
          label,
          question,
          expectedFaqId,
          run,
          kind,
          escalationReason: conversation.escalation_reason,
          faqIds,
          httpStatus,
          note: kind === "faq_answer" ? (faqIds.includes(expectedFaqId) ? "期待FAQ一致" : "期待FAQと不一致") : "",
        });
        console.log(
          `[${label}] run${run}: kind=${kind} escalation_reason=${conversation.escalation_reason} faqIds=${JSON.stringify(faqIds)}`
        );
        await sleep(CALL_INTERVAL_MS);
      }
    }
  } finally {
    const { error: deleteError } = await service.auth.admin.deleteUser(userId);
    if (deleteError) {
      console.error(`[cleanup] failed to delete test user: ${deleteError.message}`);
    } else {
      console.log("[cleanup] deleted 1 test user and their cascaded data");
    }
  }

  const total = records.length;
  const faqAnswerCount = records.filter((r) => r.kind === "faq_answer").length;
  console.log(`\n=== summary: faq_answer率 ${faqAnswerCount}/${total} (${((faqAnswerCount / total) * 100).toFixed(1)}%) ===`);

  const byQuestion = new Map<string, RunRecord[]>();
  for (const r of records) {
    const list = byQuestion.get(r.label) ?? [];
    list.push(r);
    byQuestion.set(r.label, list);
  }
  for (const [label, rs] of byQuestion) {
    const faqCount = rs.filter((r) => r.kind === "faq_answer").length;
    console.log(`  ${label}: faq_answer ${faqCount}/${rs.length} (kinds=${rs.map((r) => r.kind).join(",")})`);
  }

  console.log("\n=== RAW RESULTS (JSON) ===");
  console.log(JSON.stringify(records, null, 2));
}

main().catch((err) => {
  console.error("Fatal error running check-faq-paraphrase-coverage script:", err instanceof Error ? err.message : err);
  process.exitCode = 1;
});
