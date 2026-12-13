import "server-only";
import Anthropic from "@anthropic-ai/sdk";
import { serverConfig } from "@/lib/config";

let cachedClient: Anthropic | undefined;

// AI応答生成専用のAnthropicクライアント。ANTHROPIC_API_KEYはログ・エラーメッセージに出力しないこと。
export function createAnthropicClient(): Anthropic {
  if (!cachedClient) {
    cachedClient = new Anthropic({ apiKey: serverConfig.anthropicApiKey });
  }
  return cachedClient;
}
