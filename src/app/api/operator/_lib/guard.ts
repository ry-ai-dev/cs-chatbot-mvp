import "server-only";
import { NextResponse } from "next/server";
import { createClient as createServerSupabaseClient } from "@/lib/supabase/server";
import { isOperator } from "@/lib/api/auth";
import { serverConfig } from "@/lib/config";
import { apiError, type ApiError, type ApiResult } from "@/lib/api/types";

type GuardResult = { status: number; body: ApiResult<never> };

function isGuardResult(value: GuardResult | { userId: string }): value is GuardResult {
  return "status" in value;
}

// 状態変更3エンドポイント共通のCSRF対策+認証+オペレーター確認(docs/api-contract.md 5.0, 4.2)。
// Origin検証 → Cookieセッション検証 → isOperator確認の順で行う(不要なDBアクセスを避ける、5.0)。
export async function requireOperator(
  request: Request
): Promise<GuardResult | { userId: string }> {
  const origin = request.headers.get("origin");
  if (!origin || origin !== serverConfig.siteUrl) {
    return apiError("FORBIDDEN", "Originが許可されていません");
  }

  const supabase = await createServerSupabaseClient();
  const { data, error } = await supabase.auth.getUser();
  if (error || !data.user) {
    return apiError("UNAUTHORIZED", "ログインが必要です");
  }

  const operator = await isOperator(data.user.id);
  if (!operator) {
    return apiError("FORBIDDEN", "オペレーターとして登録されていません");
  }

  return { userId: data.user.id };
}

export function toResponse(result: { status: number; body: ApiResult<unknown> }): NextResponse {
  return NextResponse.json(result.body, { status: result.status });
}

export { isGuardResult };
export type { ApiError };
