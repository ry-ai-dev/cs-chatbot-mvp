-- 案件4(ECのCSチャットボット) 土台スキーマ
-- 新規テーブルはAPI権限が自動付与されず、RLSは自動で有効になる設定のプロジェクトを前提とする。
-- このファイルはSupabase SQL Editorで実行すること(MCPは読み取り専用のため実行できない)。

-- =============================================================
-- 0. 拡張
-- =============================================================
create extension if not exists pgcrypto; -- gen_random_uuid() 用

-- updated_at を自動更新する軽量トリガー関数(拡張に依存せず自己完結させる)
create or replace function set_updated_at()
returns trigger
language plpgsql
as $$
begin
  new.updated_at = now();
  return new;
end;
$$;

-- =============================================================
-- 1. operators(オペレーター名簿。auth.usersと1:1。自己登録不可)
-- =============================================================
create table if not exists operators (
  id uuid primary key references auth.users(id) on delete cascade,
  display_name text not null,
  created_at timestamptz not null default now()
);
comment on table operators is
  'auth.usersの1:1拡張。このテーブルに行が存在するuidだけが「オペレーター」として扱われる。自己登録・自己昇格の経路は存在しない(管理者がSQL Editorで手動INSERTする運用。docs/README参照)。';

-- =============================================================
-- 2. is_operator(): 再帰RLSを避けるためのSECURITY DEFINER関数
-- =============================================================
create or replace function is_operator()
returns boolean
language sql
security definer
set search_path = ''
stable
as $$
  select exists (
    select 1 from public.operators o where o.id = auth.uid()
  );
$$;
comment on function is_operator() is
  'SECURITY DEFINER。search_pathを空にして全参照をスキーマ完全修飾することでsearch_path悪用を防止。関数所有者(postgres)はテーブル所有者としてRLSをバイパスして判定する。';

-- =============================================================
-- 3. faqs(FAQ。クライアントには一切公開しない。service_role専用)
-- =============================================================
create table if not exists faqs (
  id smallint primary key, -- samples/case4-faq.csv の「番号」(1-18)をそのまま使う
  category text not null check (category in ('在庫', '配送', '返品', '商品質問', 'その他')),
  question text not null,
  answer text not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
comment on table faqs is
  'FAQ本文。ブラウザには一切公開しない(RLS+GRANTともに非公開)。AI応答生成(サーバー側, service_role)がプロンプトに全件注入する用途のみで使用する。';

drop trigger if exists faqs_set_updated_at on faqs;
create trigger faqs_set_updated_at
  before update on faqs
  for each row execute function set_updated_at();

-- =============================================================
-- 4. conversations
-- =============================================================
create table if not exists conversations (
  id uuid primary key default gen_random_uuid(),
  customer_id uuid not null references auth.users(id) on delete cascade,
  category text check (category in ('在庫', '配送', '返品', '商品質問', 'その他')),
  status text not null default 'ai_handling'
    check (status in ('ai_handling', 'waiting_operator', 'operator_handling', 'closed')),
  escalation_reason text
    check (escalation_reason in ('complex', 'complaint', 'no_faq_match', 'after_hours')),
  assigned_operator_id uuid references operators(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
comment on column conversations.category is
  '作成時はnull固定(クライアントは指定不可)。AI/オペレーターがservice_role経由で後から分類する。';
comment on column conversations.escalation_reason is
  'waiting_operatorに遷移した理由。作成時はnull固定。待ち行列の優先度付け・分析用(営業時間外もここに記録)。';
comment on column conversations.status is
  'status遷移はservice_role経由のサーバーAPIのみが行う(clientにUPDATE権限を一切与えない)。';

drop trigger if exists conversations_set_updated_at on conversations;
create trigger conversations_set_updated_at
  before update on conversations
  for each row execute function set_updated_at();

create index if not exists conversations_customer_id_idx on conversations(customer_id);
create index if not exists conversations_queue_idx on conversations(status, assigned_operator_id);

-- =============================================================
-- 5. messages
-- =============================================================
create table if not exists messages (
  id uuid primary key default gen_random_uuid(),
  conversation_id uuid not null references conversations(id) on delete cascade,
  sender_type text not null check (sender_type in ('customer', 'ai', 'operator')),
  sender_operator_id uuid references operators(id), -- sender_type='operator' のときのみ使用
  content text not null check (char_length(trim(content)) between 1 and 2000),
  created_at timestamptz not null default now()
);
comment on table messages is
  '会話ログ。不変(UPDATE/DELETEポリシーを設けない)。sender_type=ai/operatorのINSERTはservice_role経由のサーバーAPIのみが行う(client直接権限なし)。';

create index if not exists messages_conversation_id_idx on messages(conversation_id, created_at);

-- =============================================================
-- 6. message_faq_citations(AIがどのFAQを根拠にしたかの正規化記録)
-- =============================================================
create table if not exists message_faq_citations (
  message_id uuid not null references messages(id) on delete cascade,
  faq_id smallint not null references faqs(id),
  primary key (message_id, faq_id)
);
comment on table message_faq_citations is
  'AI応答が根拠にしたFAQの引用記録。複数FAQ引用にも対応。書き込みはservice_roleのみ。';

-- =============================================================
-- 7. RLS有効化
-- =============================================================
alter table operators enable row level security;
alter table faqs enable row level security;
alter table conversations enable row level security;
alter table messages enable row level security;
alter table message_faq_citations enable row level security;

-- =============================================================
-- 8. RLSポリシー
-- =============================================================

-- operators: オペレーター本人たちだけがスタッフ名簿を閲覧できる(顧客はis_operator()=falseなので0行)
drop policy if exists operators_select_staff_directory on operators;
create policy operators_select_staff_directory
  on operators
  for select
  to authenticated
  using (is_operator());

-- faqs: ポリシーを一切作らない(=GRANTも与えないため、authenticated/anonはRLS以前にGRANTで拒否される)

-- conversations: 顧客は自分の会話のみ
drop policy if exists conversations_select_own on conversations;
create policy conversations_select_own
  on conversations
  for select
  to authenticated
  using (customer_id = auth.uid());

-- conversations: オペレーターは「自分に割当済み」または「未割当かつ対応待ち」のみ
drop policy if exists conversations_select_operator_queue on conversations;
create policy conversations_select_operator_queue
  on conversations
  for select
  to authenticated
  using (
    is_operator()
    and (
      assigned_operator_id = auth.uid()
      or (assigned_operator_id is null and status = 'waiting_operator')
    )
  );

-- conversations: 顧客は自分自身の新規会話のみ作成可能。status/category/assigned_operator/escalation_reasonは固定値のみ許可
drop policy if exists conversations_insert_own on conversations;
create policy conversations_insert_own
  on conversations
  for insert
  to authenticated
  with check (
    customer_id = auth.uid()
    and status = 'ai_handling'
    and assigned_operator_id is null
    and category is null
    and escalation_reason is null
  );

-- conversations: UPDATE/DELETEポリシーは作らない(client権限ゼロ。状態遷移は必ずservice_role経由のサーバーAPI)

-- messages: 顧客は自分の会話のメッセージのみ閲覧
drop policy if exists messages_select_own_conversation on messages;
create policy messages_select_own_conversation
  on messages
  for select
  to authenticated
  using (
    exists (
      select 1 from public.conversations c
      where c.id = messages.conversation_id
        and c.customer_id = auth.uid()
    )
  );

-- messages: オペレーターは担当/待ち行列の会話のメッセージのみ閲覧
drop policy if exists messages_select_operator_queue on messages;
create policy messages_select_operator_queue
  on messages
  for select
  to authenticated
  using (
    is_operator()
    and exists (
      select 1 from public.conversations c
      where c.id = messages.conversation_id
        and (
          c.assigned_operator_id = auth.uid()
          or (c.assigned_operator_id is null and c.status = 'waiting_operator')
        )
    )
  );

-- messages: 顧客は自分の会話に sender_type='customer' のメッセージのみ追加可能(ai/operatorは名乗れない)
drop policy if exists messages_insert_customer_only on messages;
create policy messages_insert_customer_only
  on messages
  for insert
  to authenticated
  with check (
    sender_type = 'customer'
    and sender_operator_id is null
    and exists (
      select 1 from public.conversations c
      where c.id = messages.conversation_id
        and c.customer_id = auth.uid()
        and c.status <> 'closed'
    )
  );

-- messages: sender_type='operator'/'ai' のINSERTポリシーは作らない(service_role経由のサーバーAPIのみ。docs参照)
-- messages: UPDATE/DELETEポリシーは作らない(会話ログは不変)

-- message_faq_citations: messagesと同じ可視性をEXISTSで再現
drop policy if exists citations_select_via_message on message_faq_citations;
create policy citations_select_via_message
  on message_faq_citations
  for select
  to authenticated
  using (
    exists (
      select 1 from public.messages m
      join public.conversations c on c.id = m.conversation_id
      where m.id = message_faq_citations.message_id
        and (
          c.customer_id = auth.uid()
          or (
            is_operator()
            and (
              c.assigned_operator_id = auth.uid()
              or (c.assigned_operator_id is null and c.status = 'waiting_operator')
            )
          )
        )
    )
  );

-- message_faq_citations: INSERT/UPDATE/DELETEポリシーは作らない(service_roleのみ)

-- =============================================================
-- 9. GRANT(自動付与なし前提のため明示する。service_roleも明示が必要)
-- =============================================================
revoke all on operators, faqs, conversations, messages, message_faq_citations
  from public, anon, authenticated;
revoke all on function is_operator() from public, anon, authenticated;

grant select, insert on conversations to authenticated;
grant select, insert on messages to authenticated;
grant select on message_faq_citations to authenticated;
grant select on operators to authenticated;
grant execute on function is_operator() to authenticated;
-- faqs は authenticated/anon に一切GRANTしない(service_role専用)

grant select, insert, update, delete on operators, faqs, conversations, messages, message_faq_citations
  to service_role;
grant execute on function is_operator() to service_role;

-- =============================================================
-- 10. Realtime(Postgres Changes)publication
-- =============================================================
alter publication supabase_realtime add table public.conversations;
alter publication supabase_realtime add table public.messages;
-- faqs / operators / message_faq_citations はRealtime対象外
