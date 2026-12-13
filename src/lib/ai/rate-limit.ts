import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/lib/supabase/database.types";

// レート制限の初期値案(docs/api-contract.md 3.3。要確認)。
const CONVERSATION_LIMIT_PER_MINUTE = 10;
const USER_LIMIT_PER_MINUTE = 30;
const USER_LIMIT_PER_DAY = 50;

const ONE_MINUTE_MS = 60_000;
const ONE_DAY_MS = 24 * 60 * 60_000;

async function countConversationCustomerMessages(
  db: SupabaseClient<Database>,
  conversationId: string,
  sinceIso: string
): Promise<number> {
  const { count, error } = await db
    .from("messages")
    .select("id", { count: "exact", head: true })
    .eq("conversation_id", conversationId)
    .eq("sender_type", "customer")
    .gte("created_at", sinceIso);
  if (error) throw error;
  return count ?? 0;
}

// userId(customer)が所有する全会話をまたいだcustomer発言数を数える。
// messages -> conversations の内部結合でconversations.customer_idを絞り込む。
async function countUserCustomerMessages(
  db: SupabaseClient<Database>,
  userId: string,
  sinceIso: string
): Promise<number> {
  // messagesとconversationsの間にはFKが2本あるため(conversation_id、last_message_id)、
  // 対象のFK(messages_conversation_id_fkey)を明示して埋め込みのあいまいさを解消する。
  const { count, error } = await db
    .from("messages")
    .select("id, conversations!messages_conversation_id_fkey(customer_id)", {
      count: "exact",
      head: true,
    })
    .eq("sender_type", "customer")
    .eq("conversations.customer_id", userId)
    .gte("created_at", sinceIso);
  if (error) throw error;
  return count ?? 0;
}

// Claudeを呼ぶ前にチェックする(docs/api-contract.md 3.3)。いずれかの上限を超えたらtrue。
export async function isRateLimited(
  db: SupabaseClient<Database>,
  conversationId: string,
  userId: string
): Promise<boolean> {
  const now = Date.now();
  const oneMinuteAgo = new Date(now - ONE_MINUTE_MS).toISOString();
  const oneDayAgo = new Date(now - ONE_DAY_MS).toISOString();

  const [conversationPerMinute, userPerMinute, userPerDay] = await Promise.all([
    countConversationCustomerMessages(db, conversationId, oneMinuteAgo),
    countUserCustomerMessages(db, userId, oneMinuteAgo),
    countUserCustomerMessages(db, userId, oneDayAgo),
  ]);

  return (
    conversationPerMinute > CONVERSATION_LIMIT_PER_MINUTE ||
    userPerMinute > USER_LIMIT_PER_MINUTE ||
    userPerDay > USER_LIMIT_PER_DAY
  );
}
