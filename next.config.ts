import type { NextConfig } from "next";

// frame-ancestors用: ALLOWED_WIDGET_ORIGINS(カンマ区切り)をスペース区切りに変換する(docs/api-contract.md 6章)。
function widgetFrameAncestors(): string {
  const origins = (process.env.ALLOWED_WIDGET_ORIGINS ?? "")
    .split(",")
    .map((origin) => origin.trim())
    .filter((origin) => origin.length > 0);
  return ["'self'", ...origins].join(" ");
}

const nextConfig: NextConfig = {
  async headers() {
    return [
      {
        // 管理画面は誰にも埋め込ませない。
        source: "/admin/:path*",
        headers: [{ key: "Content-Security-Policy", value: "frame-ancestors 'none'" }],
      },
      {
        // 顧客ウィジェットはALLOWED_WIDGET_ORIGINSに列挙されたサイトのみ埋め込み可。
        source: "/widget/:path*",
        headers: [
          { key: "Content-Security-Policy", value: `frame-ancestors ${widgetFrameAncestors()}` },
        ],
      },
    ];
  },
};

export default nextConfig;
