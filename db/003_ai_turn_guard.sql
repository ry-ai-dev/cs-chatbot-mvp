-- 案件4 共通スキャフォルド: /api/ai/respond の二重応答防止・応答可否判定を
-- 単一UPDATE文で原子的に行うための列とトリガー(docs/api-contract.md 3.2参照)。
-- Supabase SQL Editorで実行すること(MCPは読み取り専用のため実行できない)。
-- 全文がrerunnable(drop if exists → create / create or replace)なので、何度実行しても安全。

alter table conversations
  add column if not exists last_message_id uuid references messages(id) on delete set null,
  add column if not exists last_message_sender_type text
    check (last_message_sender_type in ('customer', 'ai', 'operator')),
  add column if not exists ai_responding_at timestamptz;

comment on column conversations.last_message_id is
  'messagesへのINSERTトリガー(sync_conversation_last_message)で自動更新。/api/ai/respondの原子的な応答可否判定専用。client権限なし。';
comment on column conversations.last_message_sender_type is
  '直近メッセージのsender_typeのキャッシュ。last_message_idと同じトリガーで更新。';
comment on column conversations.ai_responding_at is
  'AI応答処理の進行中ロック。/api/ai/respondがUPDATE ... WHERE節で原子的に取得する。'
  'AI発言のINSERT成功時はトリガーが自動でnullに戻し、失敗/タイムアウト時はAPIが明示的にnullへ解放する(docs/api-contract.md 3.2/3.6)。'
  '30秒以上古い値は保険的に失効扱い(両方の解放経路が働かなかった異常系向けのフォールバック)。';

-- =============================================================
-- conversations_insert_own: 新規会話作成時にロック関連の列がクライアントから
-- 汚染されないようにwith checkへ追加する(作り直し・再実行可能)。
-- 既存の条件(customer_id/status/assigned_operator_id/category/escalation_reason)は維持。
-- =============================================================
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
    and last_message_id is null
    and last_message_sender_type is null
    and ai_responding_at is null
  );

-- =============================================================
-- sync_conversation_last_message(): messages INSERT時にconversationsの
-- キャッシュ列を同期する。sender_type='ai'のINSERT時はai_responding_atも
-- 明示的にnullへ戻し、顧客の次の発言にすぐ応答できるようにする
-- (30秒の自動失効を待たせない)。
-- =============================================================
create or replace function sync_conversation_last_message()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  update public.conversations
    set last_message_id = new.id,
        last_message_sender_type = new.sender_type,
        ai_responding_at = case when new.sender_type = 'ai' then null else ai_responding_at end
    where id = new.conversation_id;
  return new;
end;
$$;
comment on function sync_conversation_last_message() is
  'messages INSERT時にconversations.last_message_id/last_message_sender_typeを同期するSECURITY DEFINERトリガー関数。'
  'sender_type=aiのINSERT時はai_responding_atもnullに戻し、応答ロックを即解放する。';

drop trigger if exists messages_sync_last_message on messages;
create trigger messages_sync_last_message
  after insert on messages
  for each row execute function sync_conversation_last_message();

-- =============================================================
-- EXECUTE権限: このSECURITY DEFINER関数をclientから直接(SQL/RPC経由で)
-- 呼び出せないようにする。トリガーとしての発火はPostgreSQLの仕様上、
-- 発火元ロールのEXECUTE権限チェックの対象外(関数所有者の権限で実行される)
-- のため、本revokeはtrigger動作(messages INSERT時の自動同期)には影響しない。
-- 影響するのは`select sync_conversation_last_message()`等の直接呼び出し経路のみ。
-- =============================================================
revoke execute on function sync_conversation_last_message() from public, anon, authenticated;
