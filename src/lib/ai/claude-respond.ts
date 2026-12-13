import "server-only";
import type Anthropic from "@anthropic-ai/sdk";
import { serverConfig } from "@/lib/config";
import { aiRespondOutputSchema, type AiRespondOutput } from "@/lib/api/schemas";
import type { FaqRow, MessageRow } from "@/lib/types";
import { ensureModelAvailable } from "@/lib/ai/model-check";
import { buildSystemPrompt } from "@/lib/ai/system-prompt";

const RESPOND_TOOL_NAME = "respond";
// ロック失効30秒(docs/api-contract.md 3.2)より短く設定し、タイムアウト検知時に
// API自身が確実にロックの後始末を終えられるようにする。
const CLAUDE_TIMEOUT_MS = 20_000;
const MAX_HISTORY_MESSAGES = 20;
const MAX_OUTPUT_TOKENS = 1536;

function buildRespondTool(): Anthropic.Tool {
  return {
    name: RESPOND_TOOL_NAME,
    description:
      "顧客への応答をkindに基づいて構造化された形式で返す。テキストでの直接応答は行わず、必ずこのツールを使うこと。",
    input_schema: {
      type: "object",
      properties: {
        kind: {
          type: "string",
          enum: ["faq_answer", "off_topic", "escalate"],
          description: "応答の種類",
        },
        answer: {
          type: "string",
          description: "顧客に表示する回答文(kind='faq_answer'の時のみ実際に使用される)",
        },
        category: {
          type: ["string", "null"],
          enum: ["在庫", "配送", "返品", "商品質問", "その他", null],
          description: "根拠にしたFAQのカテゴリ。不明な場合はnull",
        },
        faqIds: {
          type: "array",
          items: { type: "integer" },
          description: "kind='faq_answer'の時、根拠にしたFAQの番号(1件以上)。それ以外は空配列",
        },
        escalationReason: {
          type: ["string", "null"],
          enum: ["complex", "complaint", "no_faq_match", null],
          description: "kind='escalate'の時必須。それ以外はnull",
        },
      },
      required: ["kind", "answer", "category", "faqIds", "escalationReason"],
    },
  };
}

function toClaudeRole(senderType: string): "user" | "assistant" {
  return senderType === "customer" ? "user" : "assistant";
}

function toClaudeContent(message: MessageRow): string {
  return message.sender_type === "operator" ? `[オペレーター発言] ${message.content}` : message.content;
}

// 会話履歴(直近20件)をClaudeのmessages形式に変換する。
// 先頭がassistant役(ai/operator)になる場合は、先頭が必ずuserになるよう取り除く
// (Claude APIは最初のメッセージがuserであることを要求する)。
export function buildClaudeMessages(history: MessageRow[]): Anthropic.MessageParam[] {
  const recent = history.slice(-MAX_HISTORY_MESSAGES);
  let startIndex = 0;
  while (startIndex < recent.length && toClaudeRole(recent[startIndex].sender_type) !== "user") {
    startIndex += 1;
  }
  return recent.slice(startIndex).map((message) => ({
    role: toClaudeRole(message.sender_type),
    content: toClaudeContent(message),
  }));
}

export async function requestAiStructuredResponse(params: {
  client: Anthropic;
  faqs: FaqRow[];
  history: MessageRow[];
}): Promise<AiRespondOutput> {
  const { client, faqs, history } = params;

  await ensureModelAvailable(client, serverConfig.anthropicModel);

  const claudeMessages = buildClaudeMessages(history);
  if (claudeMessages.length === 0) {
    throw new Error("No customer message found to send to Claude");
  }

  const response = await client.messages.create(
    {
      model: serverConfig.anthropicModel,
      max_tokens: MAX_OUTPUT_TOKENS,
      system: buildSystemPrompt(faqs),
      messages: claudeMessages,
      tools: [buildRespondTool()],
      tool_choice: { type: "tool", name: RESPOND_TOOL_NAME },
    },
    { timeout: CLAUDE_TIMEOUT_MS }
  );

  const toolUseBlock = response.content.find(
    (block): block is Anthropic.ToolUseBlock => block.type === "tool_use" && block.name === RESPOND_TOOL_NAME
  );
  if (!toolUseBlock) {
    throw new Error(`Claude response did not contain the expected "${RESPOND_TOOL_NAME}" tool_use block`);
  }

  const parsed = aiRespondOutputSchema.safeParse(toolUseBlock.input);
  if (!parsed.success) {
    throw new Error(`Claude tool output failed schema validation: ${parsed.error.message}`);
  }

  return parsed.data;
}
