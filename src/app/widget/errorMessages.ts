import type { ApiErrorCode } from "@/lib/api/types";

// サーバーから返るApiErrorCodeを、お客様向けの短い日本語文に変換する。
// 生のエラーメッセージ(error.message)は絶対に画面へ出さない。
const MESSAGE_BY_CODE: Record<ApiErrorCode, string> = {
  UNAUTHORIZED: "認証の有効期限が切れました。ページを再読み込みしてください。",
  FORBIDDEN: "この操作は許可されていません。",
  NOT_FOUND: "お問い合わせが見つかりませんでした。",
  VALIDATION_ERROR: "入力内容をご確認ください。",
  CONFLICT: "処理が混み合っています。少し待ってからお試しください。",
  RATE_LIMITED: "送信が多すぎます。少し時間を置いてから送信してください。",
  UPSTREAM_ERROR: "只今応答できません。しばらくしてから再度お試しください。",
  INTERNAL_ERROR: "只今応答できません。しばらくしてから再度お試しください。",
};

const FALLBACK_MESSAGE = "通信に失敗しました。しばらくしてから再度お試しください。";

export function messageForErrorCode(code: string | undefined | null): string {
  if (code && code in MESSAGE_BY_CODE) {
    return MESSAGE_BY_CODE[code as ApiErrorCode];
  }
  return FALLBACK_MESSAGE;
}
