// /widget/* レスポンスのContent-Security-Policy: frame-ancestors がALLOWED_WIDGET_ORIGINSと
// 一致しているかをヘッダー値だけで機械的に確認する(docs/api-contract.md 6章/7章)。
// 実際のブラウザでの埋め込みブロック挙動そのものはtest-pages/README.mdの手順で別途確認すること
// (fetchはiframe埋め込みコンテキストを再現しないため、ヘッダーの内容検証のみ行う)。
import { loadEnvLocal } from "./_env.mjs";

loadEnvLocal();

// このレーンの開発ポートは3003固定(docs/api-contract.mdの指示)。NEXT_PUBLIC_SITE_URLは
// 他レーン(管理画面)向けの値が入っている場合があるため既定値には使わない。
// 別ポートで確認したい場合は `WIDGET_BASE_URL=http://localhost:xxxx node scripts/check-frame-ancestors.mjs`。
const siteUrl = process.env.WIDGET_BASE_URL || "http://localhost:3003";
const allowedOrigins = (process.env.ALLOWED_WIDGET_ORIGINS || "")
  .split(",")
  .map((s) => s.trim())
  .filter(Boolean);

const widgetUrl = new URL("/widget", siteUrl).toString();

let res;
try {
  res = await fetch(widgetUrl, { redirect: "manual" });
} catch (err) {
  console.error(`接続に失敗しました: ${widgetUrl}`);
  console.error("dev serverが起動しているか確認してください (npm run dev -- -p 3003)。");
  console.error(String(err));
  process.exit(1);
}

const header = res.headers.get("content-security-policy");
console.log(`GET ${widgetUrl} -> ${res.status}`);
console.log(`Content-Security-Policy: ${header ?? "(なし)"}`);

let ok = true;

if (!header || !header.includes("frame-ancestors")) {
  console.error("NG: frame-ancestorsディレクティブが見つかりません");
  ok = false;
} else {
  if (!header.includes("'self'")) {
    console.error("NG: 'self' が含まれていません");
    ok = false;
  }
  for (const origin of allowedOrigins) {
    if (!header.includes(origin)) {
      console.error(`NG: ALLOWED_WIDGET_ORIGINSの ${origin} がヘッダーに含まれていません`);
      ok = false;
    }
  }
  if (allowedOrigins.length === 0) {
    console.warn("WARN: .env.localのALLOWED_WIDGET_ORIGINSが空のため、許可オリジンの一致確認はスキップしました");
  }
}

if (!ok) process.exit(1);
console.log("OK: frame-ancestorsヘッダーはALLOWED_WIDGET_ORIGINSの設定と一致しています");
console.log("残り: ブラウザでの実ブロック挙動はtest-pages/README.mdの手順2・3で確認してください");
