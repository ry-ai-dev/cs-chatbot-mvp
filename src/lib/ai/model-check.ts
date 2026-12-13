import "server-only";
import type Anthropic from "@anthropic-ai/sdk";

// ANTHROPIC_MODELの実在確認(docs/api-contract.md 3.7)。models.listで確認し、
// 存在しなければ明確なエラーで即失敗する(暗黙のフォールバックはしない)。
// プロセス内キャッシュ: 確認済みのモデルidは再確認しない。
let verifiedModelId: string | null = null;

export async function ensureModelAvailable(client: Anthropic, modelId: string): Promise<void> {
  if (verifiedModelId === modelId) return;

  let found = false;
  for await (const model of client.models.list()) {
    if (model.id === modelId) {
      found = true;
      break;
    }
  }

  if (!found) {
    throw new Error(
      `ANTHROPIC_MODEL "${modelId}" was not found via models.list(). Check the env value; no implicit fallback is used.`
    );
  }

  verifiedModelId = modelId;
}

// テスト専用: モジュール内キャッシュをリセットする。
export function resetModelVerificationCacheForTests(): void {
  verifiedModelId = null;
}
