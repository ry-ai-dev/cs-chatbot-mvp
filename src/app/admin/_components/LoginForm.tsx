"use client";

import { useState, type FormEvent } from "react";
import { useSearchParams } from "next/navigation";
import { createClient } from "@/lib/supabase/client";

const ERROR_MESSAGES: Record<string, string> = {
  not_operator: "このメールアドレスはオペレーターとして登録されていません。",
  invalid_link: "リンクが無効です。もう一度ログインをお試しください。",
};

export default function LoginForm() {
  const searchParams = useSearchParams();
  const queryError = searchParams.get("error");

  const [email, setEmail] = useState("");
  const [status, setStatus] = useState<"idle" | "sending" | "sent" | "error">("idle");
  const [errorMessage, setErrorMessage] = useState<string | null>(
    queryError ? ERROR_MESSAGES[queryError] ?? "ログインに失敗しました。" : null
  );

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setStatus("sending");
    setErrorMessage(null);

    // NEXT_PUBLIC_SITE_URLはビルド時に静的インライン化される(window.location.originは使わない)。
    // Hostヘッダーのなりすまし等で別オリジンへのマジックリンクが発行されることを防ぐ。
    const siteUrl = process.env.NEXT_PUBLIC_SITE_URL;
    if (!siteUrl) {
      setStatus("error");
      setErrorMessage("サイト設定が不正です。管理者に連絡してください。");
      return;
    }

    const supabase = createClient();
    // shouldCreateUser:falseで未登録メールアドレスからの自己サインアップを禁止する(docs/api-contract.md 4.2)。
    const { error } = await supabase.auth.signInWithOtp({
      email,
      options: {
        shouldCreateUser: false,
        emailRedirectTo: `${siteUrl}/admin/auth/callback`,
      },
    });

    if (error) {
      setStatus("error");
      setErrorMessage("メール送信に失敗しました。時間を置いて再度お試しください。");
      return;
    }
    setStatus("sent");
  }

  return (
    <div className="admin-login-card">
      <h1>管理画面ログイン</h1>
      {errorMessage && <p className="admin-message error">{errorMessage}</p>}
      {status === "sent" ? (
        <p className="admin-message success">
          ログイン用のリンクをメールで送信しました。メールを確認してください。
        </p>
      ) : (
        <form onSubmit={handleSubmit}>
          <div className="admin-field">
            <label htmlFor="email">メールアドレス</label>
            <input
              id="email"
              type="email"
              required
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              autoComplete="email"
            />
          </div>
          <button type="submit" className="admin-button" disabled={status === "sending"}>
            {status === "sending" ? "送信中..." : "ログインリンクを送信"}
          </button>
        </form>
      )}
    </div>
  );
}
