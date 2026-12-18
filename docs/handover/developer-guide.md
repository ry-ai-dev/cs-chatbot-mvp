# 開発者向けガイド

このチャットボットを引き継いで開発・運用する人向けの技術メモです。

---

## 1. 構成

お客様は、ECサイトに埋め込まれた1行の読み込みスクリプト(`public/widget-loader.js`)を通じて、チャット画面(iframe、`/widget`)を開きます。お客様は会員登録・ログインなしで、Supabaseの匿名ログインを使って自動的に認証されます。

お客様の質問・会話はSupabase(Postgres + RLS + Realtime)に保存され、AI応答が必要な場面ではサーバー側がClaude API(Anthropic)を呼び出します。

オペレーター(人の対応担当者)は、Next.jsアプリの `/admin` 配下の管理画面を使います。こちらはメールのマジックリンクでログインします。

```
お客様サイト(別オリジン)
  └─ iframe (1行の読み込みスクリプト) ─→ /widget(お客様用チャット画面)
                                              │ 匿名ログイン + Bearerトークン
                                              ▼
                                      Next.jsアプリ(本リポジトリ)
                                              │
                      ┌───────────────────────┼───────────────────────┐
                      ▼                       ▼                       ▼
                 Supabase               Claude API            オペレーター管理画面
          (Postgres / RLS / Auth /     (サーバーからのみ呼ぶ)        (/admin)
             Realtime)                                        Cookieセッション(マジックリンク)
```

---

## 2. 環境変数(名前のみ。値は書きません)

`.env.example` に記載されている項目は以下のとおりです(2026年12月時点の実物と一致)。

| 変数名 | 用途・扱い |
|---|---|
| `NEXT_PUBLIC_SUPABASE_URL` | SupabaseプロジェクトのURL(公開可) |
| `NEXT_PUBLIC_SUPABASE_ANON_KEY` | Supabaseの匿名キー(公開可) |
| `SUPABASE_SERVICE_ROLE_KEY` | Supabaseのサービスロールキー。**サーバー専用**。絶対にクライアントに渡さない |
| `ANTHROPIC_API_KEY` | Claude APIキー。**サーバー専用** |
| `ANTHROPIC_MODEL` | 使用するClaudeのモデル名。固定でハードコードせず、使用前に実在確認する設計 |
| `NEXT_PUBLIC_SITE_URL` | このアプリ自身のURL。ログインのマジックリンクのリダイレクト先として使う(Hostヘッダーのなりすまし対策) |
| `ALLOWED_WIDGET_ORIGINS` | ウィジェットの埋め込みを許可するオリジンの一覧(カンマ区切り) |
| `BUSINESS_HOURS_OVERRIDE_NOW` | **開発・テスト専用**。「現在時刻」を上書きするためのISO文字列。`NODE_ENV=production`(本番)では無視される。**本番では必ず未設定にする** |

---

## 3. DB

`db/` 配下のSQLファイルは、**番号順(001→002→003→004)に、SupabaseのSQL Editorで実行**します(MCPは読み取り専用のため実行できません)。

- `001_init.sql`: テーブル・RLS・GRANTの土台(operators, faqs, conversations, messages, message_faq_citations)
- `002_seed_faqs.sql`: FAQ初期データ18件の投入
- `003_ai_turn_guard.sql`: AI応答の二重応答防止用の列・トリガー
- `004_faq_admin.sql`: FAQ編集画面用(`is_active`列、ID自動採番のシーケンス)

`faqs` テーブルは **service_role専用**です。RLSポリシーを一切作らず、GRANTも`authenticated`/`anon`には与えていません。ブラウザ(お客様・オペレーターいずれも)から直接読み書きすることはできません。

FAQのIDは `smallint` の連番(`faqs_id_seq`)で採番されます。削除は論理削除(`is_active`)のみのため、欠番が出ますが異常ではありません。

---

## 4. RLSの意図

`db/001_init.sql` のポリシーを要約すると:

- **お客様**: 自分の会話(`customer_id = auth.uid()`)だけを閲覧・作成できます。新規会話の作成時は、ステータスや担当者などの列がクライアントから汚染されないよう、固定値以外は許可されません。
- **AI・オペレーター名義の書き込み**は、クライアントの権限では一切行えません。サーバー(service_role)経由のAPIだけが行います。
- **オペレーター**は `is_operator()` 関数(`operators` テーブルに自分のuidがあるかをチェックするSECURITY DEFINER関数)で判定され、「自分が担当している会話」または「誰も担当していない対応待ちの会話」だけを閲覧できます。
- **クライアントからのUPDATE/DELETEは、どのテーブルに対しても一切できません。** 会話の状態遷移(担当・完了など)やメッセージの追加は、必ずサーバーのAPIルート(service_role)を経由します。

---

## 5. 認証・権限

**AI応答API(`/api/ai/respond`)**は次の順で処理します(`src/app/api/ai/respond/route.ts`):

1. `Authorization: Bearer`ヘッダーの匿名JWTを検証
2. 会話の所有者確認(`conversation.customer_id`と一致するか)
3. 状態確認・レート制限のチェック(Claude呼び出し**前**に行う)
4. 単一UPDATE文による原子的なロック取得(二重応答防止)
5. Claude呼び出し(FAQ全件 + 会話履歴 + forced tool-use)
6. 書き込み(メッセージ追加・会話の状態更新)

**オペレーターAPI**(`/api/operator/...`)は `requireOperator()`(`src/app/api/operator/_lib/guard.ts`)で共通のガードを行います。順番は: Originヘッダーの検証(CSRF対策) → Cookieセッションの検証 → `isOperator()`でオペレーター名簿にいるか確認、です。不要なDBアクセスを避けるため、この順序になっています。

**管理画面のページ自体**(`/admin` 配下)は、`(dashboard)/layout.tsx` の共通ガードに加えて、`faqs`ページなどservice_roleで機微なデータを読むページ自身でも同じ確認(ログイン済みか・オペレーターか)を重ねて行っています。これはレイアウトが画面遷移のたびに再実行されるとは限らないためです。

---

## 6. Realtimeの再接続(既知の限界)

管理画面(`Board.tsx`・`ConversationView.tsx`)は、SupabaseのRealtime(`postgres_changes`)を`.channel().on(...).subscribe()`で購読し、変更があるたびに一覧やメッセージを読み直す作りです。

確認した限り、**接続状態のログ出力や、再接続時にあらためて読み直す処理は実装されていません**。そのため、何らかの理由でRealtimeの接続が切れた場合、古い画面のまま自動更新が止まることがあります。その場合は**画面の再読み込みで復旧**します。今後の改善点として扱ってください。

---

## 7. FAQのプロンプト注入と上限

AI応答は、**有効なFAQを毎回全件プロンプトに埋め込む**方式を取っています(`src/lib/ai/faqs.ts`・`src/lib/ai/system-prompt.ts`)。そのため、FAQの件数・文字数には上限が必要で、`/api/operator/faqs`側で件数(50件)・合計文字数(20,000文字)をチェックしています(詳細は[faq-editor-guide.md](./faq-editor-guide.md)参照)。

この件数チェックは、複数人が同時にFAQを追加した場合に、わずかに上限を超える可能性があります(許容されている既知の挙動です)。

---

## 8. モデルを変えたときの回帰テスト手順

`ANTHROPIC_MODEL` を変更した際は、以下のチェックスクリプトを営業時間内の設定で実行し、期待値どおりになることを確認してください。

**重要**: `BUSINESS_HOURS_OVERRIDE_NOW` は、チェックスクリプトの実行時ではなく、**`npm run dev`(devサーバー)を起動するときの環境変数として**渡してください。営業時間の判定(`src/lib/business-hours.ts`)はサーバー側プロセスの環境変数を読むため、サーバーの起動時に設定する必要があります。

```
# 例: 営業時間内(JST 14:00)を指定してdevサーバーを起動
BUSINESS_HOURS_OVERRIDE_NOW=2026-12-14T14:00:00+09:00 npm run dev
```

| スクリプト | 起動が必要なdevサーバー | 実行コマンド | 期待値 |
|---|---|---|---|
| `scripts/check-ai-api.ts` | ポート3001(`CHECK_PORT`） | `node scripts/check-ai-api.ts` | 13/13 |
| `scripts/check-faq-paraphrase-coverage.ts` | ポート3000 | `node scripts/check-faq-paraphrase-coverage.ts` | faq_answer率 18/18(6問×3回) |
| `scripts/check-faq-adjacent-robustness.ts` | ポート3000 | `node scripts/check-faq-adjacent-robustness.ts` | 3問×5回で同じ結果に安定 |
| `scripts/check-admin-api.ts` | ポート3002(`npm run dev -- -p 3002`） | `node --env-file=.env.local scripts/check-admin-api.ts` | 14/14 |
| `scripts/check-faq-admin-api.ts` | ポート3002 | `node --env-file=.env.local scripts/check-faq-admin-api.ts` | 18/18 |
| `scripts/verify-widget-isolation.mjs` | ポート3003(`npm run dev -- -p 3003`） | `node scripts/verify-widget-isolation.mjs` | 14/14 |

**注意**:
- `check-faq-admin-api.ts` は有効FAQの件数・文字数を一時的に上限付近まで操作するため、**他のFAQ依存テスト(`check-ai-api.ts`・`check-faq-paraphrase-coverage.ts`・`check-faq-adjacent-robustness.ts`)と同時に実行しないでください**(AIの応答が不安定になります)。
- 上記は全てテスト専用のデータ(匿名ユーザー・`[TEST] `接頭辞のFAQなど)を作成し、終了時に自動で片付けます。

---

## 9. デプロイ(Vercel)

Hobbyプランで実際にデプロイした手順と注意点です。

### 9.1 プロジェクトとドメイン

- Vercelプロジェクト名: `cs-chatbot-mvp`
- 本番URL: `https://cs-chatbot-mvp-dusky.vercel.app`
  - `*.vercel.app` のプロジェクト名が既に他の人に使用されていたため、Vercelが `-dusky` 付きの別ドメインを自動的に割り当てた。**Vercelの Domains に実際に表示されたURLをそのまま使うこと**(`https://cs-chatbot-mvp.vercel.app` のように予想で決め打ちしない)。

### 9.2 環境変数(登録する名前と順番)

以下7つを、Vercelの Settings → Environment Variables に登録する(値はこの資料にも書かない)。

1. `NEXT_PUBLIC_SUPABASE_URL`
2. `NEXT_PUBLIC_SUPABASE_ANON_KEY`
3. `SUPABASE_SERVICE_ROLE_KEY` — **Sensitiveにする**
4. `ANTHROPIC_API_KEY` — **Sensitiveにする**
5. `ANTHROPIC_MODEL`
6. `NEXT_PUBLIC_SITE_URL` — Vercelの Domains に実際に表示されたURL(末尾にスラッシュを付けない)
7. `ALLOWED_WIDGET_ORIGINS` — 本番の埋め込み先オリジン(末尾にスラッシュを付けない)

`BUSINESS_HOURS_OVERRIDE_NOW` は**登録しない**(開発・テスト専用。2章参照。本番で設定してしまうと営業時間判定が固定時刻のままになる)。

### 9.3 Vercel側の設定

- Node: `24.x`(`package.json` の `engines.node`)
- リージョン: `hnd1`(`vercel.json`)
- `/api/ai/respond` の `maxDuration`: 30秒
- Deployment Protection: **Vercel Authentication**を**All Deployments**で有効化する。Vercelにログインしたチームメンバー以外は画面を開けなくなる(課題用の一時公開のため。未保護にすると誰でもAI応答を呼び出せてAnthropicの費用が発生しうる)。

### 9.4 Supabase側の設定

- Authentication → URL Configuration → Redirect URLs に、本番URL基準の `https://<実際のドメイン>/**` を追加する(ローカル用の設定は3.4節参照。本番URLは9.1節の実際のドメインを使う)。

### 9.5 つまずき・注意点

1. **ドメインは予想で決め打ちしない**: `*.vercel.app` のプロジェクト名が使用済みだと、Vercelが別のURL(`-xxxx`付き)を割り当てる。`NEXT_PUBLIC_SITE_URL` と `ALLOWED_WIDGET_ORIGINS` は、Vercelの Domains に表示された実際のURLをコピーして登録すること(手で打たない)。
2. **`NEXT_PUBLIC_SITE_URL` 変更後はビルドキャッシュに注意**: `NEXT_PUBLIC_` 接頭辞の環境変数はビルド時にコードへ静的インライン化される。値を変更した後に再デプロイする際は「Use existing Build Cache」のチェックを外して再ビルドしないと、古い値のまま反映されないことがある。
3. **末尾スラッシュを付けない**: `NEXT_PUBLIC_SITE_URL` と `ALLOWED_WIDGET_ORIGINS` の末尾にスラッシュを付けると、オペレーターAPIのOrigin完全一致チェック(`src/app/api/operator/_lib/guard.ts`)が失敗する。
4. **SupabaseのRedirect URLs登録を忘れない**: 9.4節の設定をしないと、マジックリンクのログインがSupabase側で拒否される。
5. **秘密情報はSensitiveにする**: `SUPABASE_SERVICE_ROLE_KEY` と `ANTHROPIC_API_KEY` は、Vercelの環境変数設定画面で**Sensitive**を指定し、登録後にダッシュボード上で値が見えないようにする。
6. **Supabase標準メールの送信上限に注意**: 1時間に2通までしか送れないため、本番でオペレーターのマジックリンクログインを連続で確認すると上限に到達する。本番運用では独自のSMTP設定が必要。

---

## 10. エージェント用ファイル(CLAUDE.md / AGENTS.md)について

調査の結果:

- **`CLAUDE.md` は存在しません。**
- **`AGENTS.md` は存在しますが、中身はNext.jsが`next dev`実行時に自動生成する定型文のみ**でした。「このNext.jsのバージョンは学習データと挙動が異なる場合があるので、コードを書く前に `node_modules/next/dist/docs/` のガイドを読むこと」という注意書きと、アップグレードリマインダーの扱い方についての記述のみで、**この案件固有の指示や、秘密情報・内部メモの類は一切含まれていません**。
- 現時点で `AGENTS.md` はgit管理下に入っていません(未トラッキング)。公開して問題ない内容ですが、コミットするかどうかは別途判断してください(今回の作業ではコミットしていません)。

---

※本資料のRLSポリシー・環境変数・テストスクリプトの挙動は、2026年12月時点のリポジトリの実装に合わせて確認済みです。コードが変更された場合は本資料も見直してください。
