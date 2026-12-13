import "server-only";

// サーバー側の固定文言(docs/api-contract.md 3.6/3.8)。
// escalate/off_topicの場合、AIのanswer(自由記述)は使わずここの文言を使う
// (エスカレーション文言・謝絶文自体でのハルシネーションを防ぐため)。

export const OFF_TOPIC_FIXED_ANSWER =
  "申し訳ございませんが、そのご質問にはお答えできません。当店のサービスに関するご質問がございましたら、お気軽にお問い合わせください。";

export const ESCALATE_BUSINESS_HOURS_ANSWER =
  "ご質問内容を確認し、オペレーターにお繋ぎします。";

export const ESCALATE_AFTER_HOURS_ANSWER =
  "営業時間外のため、翌営業日にオペレーターが対応します。";

// Claude呼び出し失敗(パース失敗・zod検証失敗・API障害・タイムアウト)時のフォールバック文言。
export const FALLBACK_BUSINESS_HOURS_ANSWER =
  "只今混み合っております。オペレーターにお繋ぎします。";

export const FALLBACK_AFTER_HOURS_ANSWER = ESCALATE_AFTER_HOURS_ANSWER;
