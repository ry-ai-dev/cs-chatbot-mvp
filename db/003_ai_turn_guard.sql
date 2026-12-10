-- 案件4 共通スキャフォルド: /api/ai/respond の二重応答防止・応答可否判定を
-- 単一UPDATE文で原子的に行うための列とトリガー(docs/api-contract.md 3.2参照)。
-- Supabase SQL Editorで実行すること(MCPは読み取り専用のため実行できない)。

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
  'AI応答処理の進行中ロック。/api/ai/respondがUPDATE ... WHERE節で原子的に取得する。30秒以上古い値は失効扱い(異常終了時の自動回復、明示的な解放処理は不要)。';

create or replace function sync_conversation_last_message()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  update public.conversations
    set last_message_id = new.id,
        last_message_sender_type = new.sender_type
    where id = new.conversation_id;
  return new;
end;
$$;
comment on function sync_conversation_last_message() is
  'messages INSERT時にconversations.last_message_id/last_message_sender_typeを同期するSECURITY DEFINERトリガー関数。';

drop trigger if exists messages_sync_last_message on messages;
create trigger messages_sync_last_message
  after insert on messages
  for each row execute function sync_conversation_last_message();
