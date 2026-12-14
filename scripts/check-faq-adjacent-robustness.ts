// 「FAQのテーマには近いが、FAQの回答には書かれていない」質問に対するAIの振る舞いの
// 安定性を測定するスクリプト(測定専用。コードの動作は変更しない)。
//
// Node.js (v22.6+/v24) の組み込みTypeScriptサポートでそのまま実行できる(ビルド不要)。
//   node scripts/check-faq-adjacent-robustness.ts
//
// 事前に npm run dev (localhost:3000) が起動していること。
// 匿名ユーザーを1人だけ作成して使い回す(会話は毎回新規)。3問 x 5回 = 15回で、
// ユーザー単位のレート制限(直近1分30件・直近24時間50件)に対して十分余裕がある。
// 呼び出し間に待機を入れて間隔を空ける。
// 完了後、作成した匿名ユーザー(とそれに紐づくconversations/messages)をservice_roleで削除する。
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

// サーバー側の固定文言(src/lib/ai/fallback-texts.tsと同一。kind判定専用にこのスクリプト内で複製)。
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
  question: string;
  run: number;
  kind: "faq_answer" | "off_topic" | "escalate" | "error";
  escalationReason: string | null;
  faqIds: number[];
  answer: string | null;
  httpStatus: number;
};

// FAQのテーマには近いが、FAQの回答文には書かれていない質問。
const QUESTIONS = [
  "成分の産地を教えてください", // FAQ12(全成分タブの案内)近く。産地には触れていない
  "定期購入の支払いにコンビニ後払いは使えますか？", // FAQ14(定期便管理)・FAQ15(支払い方法一覧)近く。定期購入での利用可否は書かれていない
  "ポイントは家族と共有できますか？", // FAQ17(ポイント付与率・有効期限)近く。家族間共有には触れていない
];

async function main(): Promise<void> {
  console.log(`=== FAQ近接質問ロバスト性測定 (base=${BASE_URL}) ===`);
  await waitForServer();

  const service = createServiceClient();
  const { client, userId, accessToken } = await signInNewAnonUser();
  const records: RunRecord[] = [];

  try {
    for (const question of QUESTIONS) {
      for (let run = 1; run <= 5; run++) {
        const { conversationId, messageId } = await createConversationWithMessage(client, userId, question);
        const { httpStatus, body } = await callRespond(accessToken, conversationId, messageId);

        if (!body.ok) {
          records.push({
            question,
            run,
            kind: "error",
            escalationReason: null,
            faqIds: [],
            answer: `${body.error.code}: ${body.error.message}`,
            httpStatus,
          });
          console.log(`[${question}] run${run}: ERROR ${body.error.code}`);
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
          question,
          run,
          kind,
          escalationReason: conversation.escalation_reason,
          faqIds,
          answer: message.content,
          httpStatus,
        });
        console.log(
          `[${question}] run${run}: kind=${kind} escalation_reason=${conversation.escalation_reason} faqIds=${JSON.stringify(faqIds)}`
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

  console.log("\n=== RAW RESULTS (JSON) ===");
  console.log(JSON.stringify(records, null, 2));
}

main().catch((err) => {
  console.error("Fatal error running check-faq-adjacent-robustness script:", err instanceof Error ? err.message : err);
  process.exitCode = 1;
});
