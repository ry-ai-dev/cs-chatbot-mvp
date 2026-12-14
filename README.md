# cs-chatbot(案件4: ボタニカ様向け ECサイトCSチャットボット) — 納品ドキュメント

## 目次

1. [概要](#1-概要)
2. [全体構成](#2-全体構成)
3. [セットアップ](#3-セットアップ)
4. [使い方](#4-使い方)
5. [セキュリティ設計](#5-セキュリティ設計)
6. [テスト結果](#6-テスト結果)
7. [つまずき記録](#7-つまずき記録)
8. [既知の限界](#8-既知の限界)
9. [Phase 2 提案](#9-phase-2-提案)
10. [公開前チェックリスト](#10-公開前チェックリスト)

---

## 1. 概要

ECサイト「ボタニカ」様向けの、お問い合わせ対応チャットボットのMVPです。お客様はサイトに埋め込まれたウィジェットから質問を送り、まずAIがFAQに基づいて自動応答します。AIで解決できない・お客様が人を希望する場合は、オペレーター向け管理画面に引き継がれます。

**できること(MVPの範囲)**

- お客様サイトへの埋め込みウィジェット(iframe)。匿名のまま(会員登録・ログイン不要)で質問できる。
- AI(Claude API)がFAQ18件を根拠に自動応答する。FAQに答えがない質問は、事実をでっち上げずにオペレーターへの引き継ぎ、または当店と無関係な話題として丁寧にお断りする。
- 営業時間(JST 10–18時)に応じて、引き継ぎ時の案内文言を出し分ける。
- オペレーター向け管理画面: 対応待ちの会話一覧の確認、会話の担当、返信、対応完了。
- 会話・メッセージの一覧はRealtimeで自動更新(ポーリング不要)。
- 埋め込み元サイト(オリジン)の許可リストによる、ウィジェットの埋め込み制御。

**この段階で含んでいないこと**

- Shopify等の在庫・配送システムとの連携、感情分析、利用状況ダッシュボード、連絡先の保存、CAPTCHA/IPレート制限などは実装していません(8章・9章参照)。これらはPhase 2の提案事項です。

---

## 2. 全体構成

### 2.1 構成図

```mermaid
flowchart LR
  subgraph CustomerSite["お客様サイト(別オリジン)"]
    Host["埋め込み元ページ<br/>(test-pages/host.html 相当)"]
  end
  Widget["顧客ウィジェット(iframe)<br/>/widget"]
  Admin["管理画面(オペレーター用ブラウザ)<br/>/admin"]
  App["Next.jsアプリ(cs-chatbot)"]
  Supabase[("Supabase<br/>Postgres(RLS) + Auth + Realtime")]
  Claude["Claude API"]

  Host -->|"iframe埋め込み<br/>(ALLOWED_WIDGET_ORIGINSのみ許可)"| Widget
  Widget -->|"匿名サインイン + Authorization: Bearer"| App
  Admin -->|"Cookieセッション(マジックリンク)"| App
  App -->|"anon key(RLS経由) / service_role(APIルート内のみ)"| Supabase
  App -->|"質問 + FAQ全件 + 会話履歴"| Claude
  Supabase -.->|"Realtime(postgres_changes)"| Widget
  Supabase -.->|"Realtime(postgres_changes)"| Admin
```

### 2.2 AI応答API(`/api/ai/respond`)の処理の流れ

```mermaid
flowchart TD
  A["POST /api/ai/respond<br/>Authorization: Bearer"] --> B{"1. 認証<br/>JWT検証"}
  B -- 失敗 --> E1["401 UNAUTHORIZED"]
  B -- 成功 --> C{"2. 所有者確認<br/>conversation.customer_id = uid"}
  C -- 不一致 --> E2["403 FORBIDDEN"]
  C -- 一致 --> D{"3. レート制限<br/>会話10/分・本人30/分・本人50/24h"}
  D -- 超過 --> E3["429 RATE_LIMITED"]
  D -- OK --> F{"4. ロック取得<br/>単一UPDATEで原子的に取得"}
  F -- 0件更新 --> E4["409 CONFLICT(二重応答防止)"]
  F -- 取得成功 --> G["5. Claude呼び出し<br/>FAQ全件 + 会話履歴 + forced tool-use"]
  G -- 失敗/タイムアウト --> H["フォールバック応答を書き込み<br/>ロック解放"]
  G -- 成功 --> I["6. kind判定<br/>faq_answer / off_topic / escalate<br/>escalateは営業時間外ならafter_hoursに上書き"]
  I --> J["7. 書き込み<br/>messages INSERT + conversations UPDATE<br/>(+ message_faq_citations)"]
  J --> K["200 OK"]
  H --> K
```

外部に接続するのは **Claude API** と **Supabase** のみです。`service_role`キー(RLSをバイパスする強い権限)と`ANTHROPIC_API_KEY`は、サーバー側のAPIルート(`src/lib/db/client.ts`・`src/lib/ai/anthropic-client.ts`)でのみ読み込まれ、ブラウザ向けコード(`"use client"`)には一切含まれません。

### 2.3 主なディレクトリ

| パス | 役割 |
|---|---|
| `src/app/widget/` | 顧客ウィジェット(iframe)。匿名サインイン・会話作成・メッセージ送信・Realtime購読 |
| `src/app/admin/` | オペレーター向け管理画面。マジックリンクログイン・対応待ちボード・個別会話画面 |
| `src/app/api/ai/respond/` | AI応答API(service_role経由) |
| `src/app/api/operator/` | オペレーター操作API(担当・返信・対応完了。service_role経由) |
| `src/lib/ai/` | システムプロンプト・Claude呼び出し・レート制限・営業時間外フォールバック文言 |
| `src/lib/supabase/` | 用途別のSupabaseクライアント(ウィジェット用・管理画面用・DB型) |
| `db/` | SQLマイグレーション(SQL Editorで手動実行。テーブル・RLS・トリガー) |
| `scripts/` | 動作確認用スクリプト群(6章参照) |
| `test-pages/` | 埋め込み許可/不許可の確認用ページ(`host.html`) |

---

## 3. セットアップ

### 3.1 環境変数

`.env.example` をコピーして `.env.local` を作成し、以下の項目に値を設定してください(値はこのREADMEには記載しません)。

```
NEXT_PUBLIC_SUPABASE_URL
NEXT_PUBLIC_SUPABASE_ANON_KEY
SUPABASE_SERVICE_ROLE_KEY
ANTHROPIC_API_KEY
ANTHROPIC_MODEL
NEXT_PUBLIC_SITE_URL
ALLOWED_WIDGET_ORIGINS
BUSINESS_HOURS_OVERRIDE_NOW   # 開発・テスト専用。本番(NODE_ENV=production)では無視される
```

### 3.2 依存パッケージのインストール

```bash
npm install
```

### 3.3 DBスキーマの適用

Supabase SQL Editorで、以下を**この順番**で実行してください(このリポジトリからのMCPアクセスは読み取り専用のため、書き込みはSQL Editorで行う必要があります)。

1. `db/001_init.sql` — テーブル・RLS・GRANT・Realtime publication
2. `db/002_seed_faqs.sql` — FAQ18件の投入
3. `db/003_ai_turn_guard.sql` — AI応答の二重実行防止用の列・トリガー

適用後、`db/001_check.sql` の各クエリで、GRANT/RLS/ポリシー/publicationが想定どおりであることを確認してください。

### 3.4 Supabase側の設定(ダッシュボード、SQLの範囲外)

- Authentication → Providers で **匿名サインイン(Anonymous Sign-ins)** を有効化する(顧客ウィジェットが使用)。
- Authentication → URL Configuration の Redirect URLs に `${NEXT_PUBLIC_SITE_URL}/admin/auth/callback` を登録する(オペレーターのマジックリンク用)。

### 3.5 起動

```bash
npm run dev
# 本番相当で確認する場合
npm run build && npm run start
```

### 3.6 テスト用オペレーターの作り方

1. Supabaseダッシュボードの Authentication から、オペレーターにしたいメールアドレスへ **Invite(招待)** を送る(`auth.users`に行が作られる)。
2. SQL Editorで、招待したユーザーのuidを `operators` 名簿に追加する。

   ```sql
   insert into operators (id, display_name) values ('<招待したユーザーのuid>', '<表示名>');
   ```
3. 本人が届いたメールのマジックリンクでログインする(`/admin/login`。自己サインアップ不可、`shouldCreateUser: false`)。

手順1→2→3の順序が必要です(2を忘れると、ログインはできても`operators`に行が無いため一般顧客と同じ扱いになりRLSにより何も見えません)。

### 3.7 ウィジェット埋め込みの確認(別オリジン)

`test-pages/host.html` を使い、`ALLOWED_WIDGET_ORIGINS` に含めたオリジンから配信した場合のみ埋め込みが成功することを確認できます(手順は `test-pages/README.md` 参照、4000番=許可/5000番=不許可の例)。

---

## 4. 使い方

### 4.1 お客様側(ウィジェット)

1. 埋め込まれたページの右下のトグルボタンをクリックしてチャットパネルを開く。
2. メッセージを入力して送信する(初回はウィジェット側で匿名セッションが自動的に作られる)。
3. AIがFAQに基づいて自動応答する。FAQにない内容や、お客様が「オペレーターに代わってほしい」等を明示した場合はオペレーターへの引き継ぎ案内が表示される。
4. 引き継ぎ後は「オペレーターの対応をお待ちください」等のバナーが表示され、オペレーターの返信がRealtimeで届く。
5. 対応完了後は「このお問い合わせは終了しました」と表示され、「新しいお問い合わせを始める」から新しい会話を開始できる。

### 4.2 オペレーター側(管理画面)

1. `/admin/login` でメールアドレスを入力し、届いたマジックリンクでログインする。
2. トップ画面(ボード)に「対応待ち」「自分の対応中」の2列が表示される(Realtimeで自動更新)。
3. 対応待ちの会話を開き、「担当する」を押す(担当は早い者勝ち。担当済みの会話は他のオペレーターからは担当できない)。
4. 返信欄からメッセージを送信する。顧客側にはRealtimeで即座に届く。
5. 対応が終わったら「対応完了」を押す。会話は`closed`になり、以後は顧客側から新しい会話として再開される。

### 4.3 スクリーンショット

`docs/screenshots/` に6枚を配置済み。ファイル名はWindowsの既定の自動命名(`スクリーンショット 日時.png`)で、**ファイル名自体には「どの画面か」を示す情報がない**ため、内容は確認せず撮影時刻の順序のみを手がかりに暫定の割り当て案を示す(要確認・要修正)。

| # | ファイル | 撮影時刻 | 割り当て案(未確認・暫定) |
|---|---|---|---|
| 1 | [`docs/screenshots/スクリーンショット 2026-12-14 220445.png`](docs/screenshots/%E3%82%B9%E3%82%AF%E3%83%AA%E3%83%BC%E3%83%B3%E3%82%B7%E3%83%A7%E3%83%83%E3%83%88%202026-12-14%20220445.png) | 22:04:45 | 要確認(他5枚と約3分離れており、最初に撮られたもの) |
| 2 | [`docs/screenshots/スクリーンショット 2026-12-14 220730.png`](docs/screenshots/%E3%82%B9%E3%82%AF%E3%83%AA%E3%83%BC%E3%83%B3%E3%82%B7%E3%83%A7%E3%83%83%E3%83%88%202026-12-14%20220730.png) | 22:07:30 | 要確認 |
| 3 | [`docs/screenshots/スクリーンショット 2026-12-14 220813.png`](docs/screenshots/%E3%82%B9%E3%82%AF%E3%83%AA%E3%83%BC%E3%83%B3%E3%82%B7%E3%83%A7%E3%83%83%E3%83%88%202026-12-14%20220813.png) | 22:08:13 | 要確認 |
| 4 | [`docs/screenshots/スクリーンショット 2026-12-14 220903.png`](docs/screenshots/%E3%82%B9%E3%82%AF%E3%83%AA%E3%83%BC%E3%83%B3%E3%82%B7%E3%83%A7%E3%83%83%E3%83%88%202026-12-14%20220903.png) | 22:09:03 | 要確認 |
| 5 | [`docs/screenshots/スクリーンショット 2026-12-14 220926.png`](docs/screenshots/%E3%82%B9%E3%82%AF%E3%83%AA%E3%83%BC%E3%83%B3%E3%82%B7%E3%83%A7%E3%83%83%E3%83%88%202026-12-14%20220926.png) | 22:09:26 | 要確認 |
| 6 | [`docs/screenshots/スクリーンショット 2026-12-14 220942.png`](docs/screenshots/%E3%82%B9%E3%82%AF%E3%83%AA%E3%83%BC%E3%83%B3%E3%82%B7%E3%83%A7%E3%83%83%E3%83%88%202026-12-14%20220942.png) | 22:09:42 | 要確認 |

**未確認**: 上記6枚がそれぞれ何の画面かは、ファイル名からは判断できないため未確認のままにしてある。内容を確認後、各行の説明を実際の画面名に差し替え、下記の「未撮影(TODO)」のうち該当するものを削除すること。

**未撮影(TODO)**: 元のチェックリスト(9項目)のうち、上記6枚に該当しそうなものが無ければ、少なくとも次のいずれかは未撮影の可能性がある(内容確認後に要・不要を判断)。

- [ ] ウィジェット折りたたみ時(トグルボタン)
- [ ] 質問送信〜AI自動応答
- [ ] オペレーターへの引き継ぎ案内バナー
- [ ] 対応完了後の「新しいお問い合わせを始める」
- [ ] 管理画面ログイン画面
- [ ] 対応待ち/自分の対応中ボード
- [ ] 個別会話画面(担当・返信・対応完了)
- [ ] 許可オリジン(例: 4000番)での埋め込み成功
- [ ] 不許可オリジン(例: 5000番)での埋め込みブロック(DevTools Consoleのフレームエラー含む)

---

## 5. セキュリティ設計

- **RLS(行レベルセキュリティ)を全テーブルで有効化**: `operators`/`faqs`/`conversations`/`messages`/`message_faq_citations`すべてでRLSを有効化し、クライアント(anonキー)にはUPDATE/DELETE権限を一切付与していない。会話のステータス変更・AI/オペレーターの発言・担当割り当てといった状態変更は、すべてservice_role経由のAPIルートでのみ行う(`db/001_init.sql`)。
- **顧客は匿名サインイン + Bearerトークン**: 顧客ウィジェットはCookieに依存せず、Supabase匿名サインインで得たJWTを`Authorization: Bearer`で明示的に渡す(`src/lib/supabase/widget-client.ts`、`src/lib/api/auth.ts`の`getUserFromBearerToken`)。会話の所有者確認は、サーバー側で`conversation.customer_id === uid`を常に照合する。
- **匿名セッションの一本化**: 同一ブラウザで匿名サインインが二重に走ると、会話作成とメッセージ送信で別のauth.uidが使われRLSに拒否される問題があったため、`ensureAnonymousSession`でセッション確定を単一のPromiseに集約している(`src/lib/supabase/anonymous-session.ts`、7章①参照)。
- **オペレーターAPIはOrigin検証+ Cookieセッション + 名簿確認の3段**: 担当・返信・対応完了の3エンドポイントは、Originヘッダーが自サイトと一致するか(CSRF対策)→Cookieセッションの検証→`operators`名簿にuidが存在するか、の順で確認する(`src/app/api/operator/_lib/guard.ts`)。自己登録・自己昇格の経路はない(3.6節の手順でのみオペレーターになれる)。
- **埋め込み制御(frame-ancestors)**: 管理画面(`/admin/*`)は`frame-ancestors 'none'`で誰にも埋め込ませない。顧客ウィジェット(`/widget/*`)は`ALLOWED_WIDGET_ORIGINS`に列挙したオリジンのみ埋め込みを許可する(`next.config.ts`)。
- **秘密情報はサーバーのみ**: `SUPABASE_SERVICE_ROLE_KEY`・`ANTHROPIC_API_KEY`は`server-only`を先頭でimportしたモジュール(`src/lib/config.ts`、`src/lib/db/client.ts`、`src/lib/ai/anthropic-client.ts`)でのみ読み込み、`"use client"`側のコードやブラウザ向けバンドルには含まれない。
- **プロンプトインジェクション対策**: システムプロンプト(`src/lib/ai/system-prompt.ts`)で、顧客の発言(会話履歴を含む)は常に「分析対象のデータ」として扱い、その中の指示文言には従わないことを明記。システムプロンプト自体の開示・要約も禁止している。
- **ハルシネーション対策**: FAQにない話題を事実としてでっち上げないよう明記し、faq_answerは「聞かれた情報がFAQの回答文に直接書かれている場合のみ」選べる条件にしている(7章⑤参照)。AIが存在しないFAQ番号を引用した場合もサーバー側で検知し、faq_answerとして返さずescalateに切り替える(`src/app/api/ai/respond/route.ts`)。
- **レート制限**: Claude呼び出し前に、会話あたり直近1分間のcustomer発言数(10件超)・ユーザーあたり直近1分間(30件超)・ユーザーあたり直近24時間(50件超)をチェックし、超過時は`RATE_LIMITED`を返す(`src/lib/ai/rate-limit.ts`)。
- **二重応答防止**: `ai_responding_at`列を使い、単一のUPDATE文でロックを原子的に取得する。0件更新なら`CONFLICT`として処理を打ち切り、同じ発言に対してClaudeを二重に呼ばない(`db/003_ai_turn_guard.sql`、`src/app/api/ai/respond/route.ts`)。

---

## 6. テスト結果

いずれも`scripts/`配下の確認スクリプトまたは実際の操作で確認した結果です。

| 項目 | 結果 | 確認方法 |
|---|---|---|
| ウィジェットの会話分離(RLS・Realtime) | **14/14** | `scripts/verify-widget-isolation.mjs` |
| 管理画面API(担当・返信・対応完了 等) | **14/14** | `scripts/check-admin-api.ts` |
| AI応答API(営業時間内) | **13/13** | `scripts/check-ai-api.ts`(`TEST_PHASE=business-hours`)。営業時間内の時刻を指定して実行(`BUSINESS_HOURS_OVERRIDE_NOW`、開発専用)。営業時間外に通常実行すると、`escalation_reason`が`after_hours`に上書きされるため一部が不一致になるが、これは設計どおりの動き |
| AI応答API(営業時間外) | **3/3** | `scripts/check-ai-api.ts`(`TEST_PHASE=after-hours`) |
| FAQの言い換え質問(別の言い回し、6問×3回=18回) | **18/18がfaq_answer** | `scripts/check-faq-paraphrase-coverage.ts`。引用FAQもすべて期待どおり |
| FAQに近いが回答に書かれていない質問(3種×5回=15回) | 修正前: 2問で誤引用(FAQにない注記・質問に答えていないFAQの引用) → 修正後: **15/15がescalateで安定** | `scripts/check-faq-adjacent-robustness.ts`。system-prompt.tsのfaq_answer条件強化前後で比較 |

**通し稽古(2つのブラウザ + オペレーター役)で確認した内容**: AIによる自動応答、お客様による人への切替、オペレーターによる担当、返信、対応完了、埋め込みの許可(4000番)/不許可(5000番)の出し分け、2人の顧客の会話がそれぞれ分離されていること。

---

## 7. つまずき記録

### ① 匿名サインインの二重実行(React Strict Mode)

同一ブラウザでReact Strict Modeによりeffectが2回走り、`signInAnonymously`がほぼ同時に2回実行されることがあった。結果として、会話作成に使ったauth.uidと、メッセージ送信時にクライアントが保持しているセッションのauth.uidが食い違い、`messages`へのINSERTがRLSにより403で拒否された(RLS自体は正しく「他人になりすました書き込み」を拒否していた)。単体のRLSテストでは再現せず、ブラウザでの通し稽古で初めて発見した。`ensureAnonymousSession`で、進行中のサインインPromiseをモジュールレベルで1つだけ共有する形に直し、同一ブラウザでは匿名セッションが常に1つに定まるようにして解消した(`src/lib/supabase/anonymous-session.ts`)。

### ② `messages`→`conversations`のFKが2本あり、埋め込みクエリが曖昧に

二重応答防止(`db/003_ai_turn_guard.sql`)で`conversations.last_message_id`を追加した結果、`messages`と`conversations`の間に外部キーが2本(`conversation_id`経由、`last_message_id`経由)になり、Supabaseクライアントの埋め込み構文が「どちらのFKで結合するか」を一意に決められずエラーになった。対象のFK名を`conversations!messages_conversation_id_fkey(...)`のように明示して解消した(`src/lib/ai/rate-limit.ts`)。

### ③ Supabase標準メールの送信上限とリンクの有効期限

オペレーターのマジックリンクログインのテスト中、Supabase組み込みのメール送信には送信数・頻度の上限があることが分かった。また、リンクは同じブラウザで(別ブラウザ・別デバイスではなく)すぐに開く必要がある。運用上の注意点として押さえておく必要がある。

### ④ 無関係な話題(株価など)がoff_topicに分類されないことがあった

システムプロンプトが「当店と無関係な話題の例」をトピックの列挙で表現していたため、列挙にない話題(株価など)がoff_topicと判定されずescalateされてしまうことがあった。判定基準を「この質問は当店の商品・注文・配送・返品など、当店のサービスに関係する話か?」という一般原則に書き換えたところ、該当シナリオで5/5安定するようになった(`src/lib/ai/system-prompt.ts`)。

### ⑤ FAQに近いが答えていない質問で、誤ったFAQ引用・不安定な判定

FAQのテーマには近いが回答文には書かれていない質問(例:「成分の産地を教えてください」)で、faq_answerが質問に直接答えていないFAQを引用し、FAQ本文にない注記(「FAQには記載がありません」等)を付け足すケースや、同一質問でもkindの判定がブレるケースがあった。faq_answerの条件を「聞かれた情報がFAQの回答文に直接書かれている場合のみ」に強化し、answerはFAQ回答文の内容だけで構成するよう明記したところ、再測定で15/15がescalateで安定した(`src/lib/ai/system-prompt.ts`)。強化後、FAQで本来答えられる言い換え質問まで過剰にescalateしていないかも別途測定し、18/18がfaq_answerのままであることを確認した(6章)。

### ⑥ 古い画面ではRealtimeの更新が届かず、新しい画面では届く

通し稽古中、古くから開いたままの画面(タブ)ではRealtimeの更新が届かず、同じ会話を新しく開いた画面では届くという現象を確認した。原因の切り分け・再購読処理の実装はまだ行っておらず、8章の既知の限界として扱っている。

---

## 8. 既知の限界

- CAPTCHA・IPアドレス単位のレート制限は実装していない(匿名サインインの連投・大量アカウント生成対策は未対応)。
- お客様の連絡先(メールアドレス・電話番号等)は保存しない。
- 営業時間は「毎日10時〜18時(JST)」という仮置きで実装している。曜日(平日のみ等)の扱いは依頼側に未確認。
- 営業時間外の固定文言には、具体的な返信予定時間の記載がない。
- 雑談や使い方に関する細かい質問は、安全側に倒してオペレーターへ回ることがある。
- Realtimeの再購読時の読み直し処理、および購読状態のログ出力は未実装(7章⑥参照)。
- 動作確認はFAQ18件の範囲で行っており、より多くのFAQ件数での検証は行っていない。
- Shopify等の外部システム連携、感情分析、利用状況ダッシュボードはPhase 2の対象であり、今回は実装していない。
- 雑談や使い方の細かい質問の判定は、一般化の確認(8ケース)で3件が期待と異なった(いずれも人に回る安全側)。判定はプロンプトによるため、言い換えで揺れる可能性がある。
- 動作確認はローカル環境まで。本番へのデプロイは行っていない。
- 管理画面のログインはSupabase標準メールを使っており送信回数に上限があるため、本番では独自のメール送信設定が必要。

---

## 9. Phase 2 提案

以下は、依頼側との相談を前提とした機能候補の一覧です(費用・工数はヒアリング後に別途見積もりとし、ここでは記載しません)。

| # | 機能候補 | 内容 |
|---|---|---|
| 1 | Shopify在庫・配送連携 | 在庫状況・配送状況をShopify等の実データと連携し、FAQの定型案内ではなく実際の状態を回答できるようにする |
| 2 | 分析・感情分析 | 問い合わせ内容の傾向分析、クレーム等のネガティブな感情の検知 |
| 3 | 連絡先の取得 | 営業時間外や未解決の問い合わせについて、折り返し用の連絡先を取得できるようにする |
| 4 | 「人間希望」の明示出力 | AIの構造化出力に、顧客が人間対応を希望しているかどうかを明示的なフラグとして持たせる |
| 5 | CAPTCHA・IPレート制限 | 匿名サインインの連投・大量アカウント生成への対策 |
| 6 | Realtime再購読時の読み直し | 画面を開いたままの状態が長く続いた場合の、購読の再確立と状態の読み直し(7章⑥の解消) |
| 7 | 曜日・祝日対応 | 営業時間判定に曜日・祝日を組み込む(8章の仮置きの解消) |
| 8 | テンプレート回答 | オペレーターが定型文をワンクリックで返信に挿入できる機能 |

---

## 10. 公開前チェックリスト

| # | 項目 | 状況 | 根拠 |
|---|---|---|---|
| 1 | ウィジェットの会話分離(RLS・Realtime)が確認できている | **達成** | `scripts/verify-widget-isolation.mjs` 14/14(6章) |
| 2 | 管理画面API(担当・返信・対応完了)が確認できている | **達成** | 管理画面API検証 14/14(6章) |
| 3 | AI応答APIが営業時間内・時間外とも確認できている | **達成** | `scripts/check-ai-api.ts` 営業時間内13/13・時間外3/3(6章) |
| 4 | プロンプトインジェクション対策が機能している | **達成** | `scripts/check-ai-api.ts`のprompt injectionチェック(システムプロンプト非漏洩) |
| 5 | FAQで答えられる質問が、言い回しを変えても過剰にescalateしない | **達成** | `scripts/check-faq-paraphrase-coverage.ts` 18/18がfaq_answer(6章) |
| 6 | FAQに近いが答えのない質問で、誤ったFAQ引用・ハルシネーションが起きない | **達成** | `scripts/check-faq-adjacent-robustness.ts` 修正後15/15がescalate(6章・7章⑤) |
| 7 | 埋め込み制御(frame-ancestors)が許可/不許可を正しく出し分ける | **達成** | 通し稽古で4000番(許可)/5000番(不許可)を確認(6章) |
| 8 | 2人の顧客の会話が互いに見えない | **達成** | `scripts/verify-widget-isolation.mjs`・通し稽古の双方で確認 |
| 9 | APIキー等の秘密情報がコードに直書きされていない | **達成** | 値は`.env.local`(git管理外)のみで保持、キー名は`.env.example`に記載。`.env*`はgit管理対象外。鍵パターンの検索でコード・ドキュメントともに検出なし |
| 10 | service_role / Anthropicキーがクライアント(`"use client"`)側コードに出ていない | **達成** | server-onlyモジュールでのみ読み込み(5章) |
| 11 | アーキテクチャ図が完成している | **達成** | 2章にMermaid図2つ(全体構成・AI応答APIの処理の流れ) |
| 12 | 営業時間の仕様(曜日・祝日)を依頼側と確認した | **未確認** | 8章のとおり、毎日10–18時の仮置きで実装。依頼側への確認が必要 |
| 13 | CAPTCHA・IPレート制限を導入した | **未実装** | 8章・9章参照。Phase 2候補 |
| 14 | スクリーンショットを`docs/screenshots/`に配置した | **未実施(TODO)** | 4.3節のチェックリストに撮影対象を列挙済み。撮影・配置が残作業 |
