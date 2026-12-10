# cs-chatbot(案件4: ECのCSチャットボット)

このリポジトリは、EC向けCSチャットボットの土台(DBスキーマ・RLS・設定・Supabaseクライアント・型)と、
並列開発(顧客画面・管理画面・AI応答API)のための共通スキャフォルドを含む。
画面実装・AI応答実装そのものは後続フェーズ(各workree)で行う。

3領域が合意すべきAPI契約・認証方式・営業時間方針・埋め込み方式などの詳細は
[`docs/api-contract.md`](docs/api-contract.md) を参照。

## セットアップ手順

1. `.env.example` を `.env.local` にコピーし、値を設定する(実値はコミットしない)。
2. Supabase SQL Editorで、以下を順番に実行する(このリポジトリからはMCP経由での書き込みはできない。読み取り専用):
   - `db/001_init.sql`(テーブル・RLS・GRANT・Realtime publication)
   - `db/002_seed_faqs.sql`(FAQ18件の投入)
   - `db/003_ai_turn_guard.sql`(`/api/ai/respond`の二重応答防止用の列・トリガー。`docs/api-contract.md` 3.2参照)
3. `db/001_check.sql` の各クエリを実行し、GRANT/RLS/ポリシー/publicationが想定どおりか確認する。
4. Supabase MCP(読み取り専用)の `generate_typescript_types` で `src/lib/supabase/database.types.ts` を再生成する(手書きプレースホルダを実スキーマに同期させる)。
5. Supabaseダッシュボードで「匿名サインイン(Anonymous Sign-ins)」を有効化する(本リポジトリのSQL/コードの範囲外)。
6. `npm install` → `npm run typecheck` で型チェックが通ることを確認する。

## 次フェーズへの引き継ぎ事項

- **AI応答APIの検証とレート制限**: AI応答生成API(次フェーズ)は、呼び出し元のJWTから`auth.uid()`を取り出し、対象`conversation_id`の`customer_id`と一致するか(=会話の所有者本人からの呼び出しか)を**サーバー側で検証**してからservice_roleで処理すること。加えて、匿名ユーザー1人あたりのリクエスト数/時間のレート制限を設けること(連投・コスト濫用対策)。
- **オペレーター返信用APIルートが必要**: `messages`への`sender_type='operator'`のINSERTはRLSで許可していない(クライアントへの直接GRANT/ポリシーを作っていない)。オペレーターの返信は、オペレーターの認証済みセッションをサーバー側で検証した上でservice_role経由でINSERTする専用APIルートを次フェーズで実装すること。同様に`sender_type='ai'`のINSERTも常にservice_role経由。
- **オペレーター登録手順**:
  1. Supabase AuthでオペレーターのメールアドレスにInvite(招待)を送る。これにより`auth.users`にレコードが作成される(本人のログイン前でもここで行が出来る)。
  2. 管理者がSQL Editorで次を実行し、`operators`名簿に追加する:
     ```sql
     insert into operators (id, display_name) values ('<招待したユーザーのuid>', '<表示名>');
     ```
  3. 本人はマジックリンクでログインする。管理画面は`signInWithOtp({ email, options: { shouldCreateUser: false } })`を使うため、
     手順1のInviteで`auth.users`行が作られていないメールアドレスはログインできない(自己サインアップ不可)。
  4. 自己登録・自己昇格の経路は存在しない(意図的な設計)。手順1→2→3の順序を守ること(2を忘れると`operators`に行が無いため、ログインできてもRLSにより何も見えない一般顧客と同じ扱いになる)。
- **管理画面ログイン方式**: オペレーター向け管理画面(次フェーズ)はマジックリンク(パスワードレス、`shouldCreateUser: false`)でSupabase Authにログインし、ログイン後に`operators`名簿へ`auth.uid()`が存在するかを確認してアクセス許可する。存在しなければ一般顧客と同じ扱いになり、RLSにより何も見えない。管理画面のルートは`Content-Security-Policy: frame-ancestors 'none'`で誰にも埋め込ませない(`next.config.ts`参照)。
- **営業時間(未確認の仮置き)**: JST 10:00–18:00・毎日固定として実装している(`src/lib/business-hours.ts`の`BUSINESS_HOURS`)。依頼側に平日のみかどうかは未確認。変更が必要になった場合もこの1箇所の修正で済む。
- **FAQはクライアント非公開**: `faqs`テーブルはservice_roleのみがSELECT可能。FAQ一覧をウィジェットに表示する要件が出た場合も、`faqs`への直接GRANTではなく、サーバー側API経由で必要な項目だけ返すこと。
- **匿名サインインの有効化**: Supabase Authの「匿名サインイン」はSQL実行後にダッシュボードでONにする(本リポジトリのSQL/コードの範囲外)。
- **既知の制限(Phase 2)**:
  - 連絡先の取得・営業時間外のオフライン通知(メール等)は今回実装しない。`conversations.escalation_reason='after_hours'`で待ち行列に残すのみ。
  - 匿名サインインの連投・大量アカウント生成対策(CAPTCHA/reCAPTCHA等)は未実装。

## ディレクトリ構成

- `db/` — SQLマイグレーション・チェック・シードファイル(SQL Editorで手動実行)
- `docs/api-contract.md` — 3領域(顧客画面・管理画面・AI応答API)共通のAPI契約・認証方式・営業時間方針
- `src/lib/config.ts` / `config.public.ts` — server-only設定 / 公開設定
- `src/lib/supabase/client.ts` — ブラウザ用Supabaseクライアント(anon key、Cookie方式。管理画面向け)
- `src/lib/supabase/server.ts` — SSR用Supabaseクライアント(anon key + cookie。管理画面向け)
- `src/lib/supabase/widget-client.ts` — 顧客ウィジェット(iframe)専用クライアント(anon key、localStorage方式)
- `src/lib/db/client.ts` — service_role専用クライアント(RLSバイパス)
- `src/lib/supabase/database.types.ts` — 生成された(または手書きプレースホルダの)DB型
- `src/lib/types.ts` — アプリ内のドメイン型
- `src/lib/api/types.ts` / `schemas.ts` / `auth.ts` — API共通のレスポンス形式・zodスキーマ・認証ヘルパー
- `src/lib/business-hours.ts` — 営業時間判定(JST 10–18時・毎日、`docs/api-contract.md`参照)
- `src/proxy.ts` — 管理画面(Cookieセッション)のトークンリフレッシュ。`/widget`・`/api/ai`には適用しない(Next.js 16の`middleware.ts`→`proxy.ts`命名変更に対応)
- `src/app/` — Next.js App Router。`widget/**`は顧客ウィジェット、`admin/**`は管理画面、`api/ai/**`・`api/operator/**`はサーバーAPI(各レーンが実装)
