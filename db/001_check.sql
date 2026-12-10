-- db/001_init.sql 適用後の確認用SQL(読み取り専用)。
-- Supabase MCP(読み取り専用)の execute_sql、またはSQL Editorで実行する。
--
-- 期待される結果:
--   SELECT  : anon       -> すべてfalse(faqsもclientには公開しない)
--             authenticated -> operators/conversations/messages/message_faq_citationsはtrue、faqsはfalse
--             service_role  -> 5表すべてtrue
--   INSERT  : anon       -> すべてfalse
--             authenticated -> conversations/messagesのみtrue、operators/faqs/message_faq_citationsはfalse
--             service_role  -> 5表すべてtrue
--   UPDATE/DELETE: anon/authenticated -> 5表すべてfalse、service_role -> 5表すべてtrue
--   is_operator() EXECUTE: anon=false, authenticated=true, service_role=true
--   relrowsecurity: 5表すべてtrue
--   pg_policies: 本ファイル下部の「想定ポリシー一覧」と一致すること
--   pg_publication_tables: supabase_realtime に conversations, messages が含まれ、他は含まれない

-- 1. GRANT一覧(想定外の付与がないか目視確認)
select grantee, table_name, privilege_type
from information_schema.table_privileges
where table_schema = 'public'
  and table_name in ('operators', 'faqs', 'conversations', 'messages', 'message_faq_citations')
  and grantee in ('anon', 'authenticated', 'service_role')
order by table_name, grantee, privilege_type;

-- 2. 重要な否定ケースのスポットチェック(has_table_privilege)
select 'anon/faqs/select' as check_name, has_table_privilege('anon', 'public.faqs', 'select') as result
union all
select 'authenticated/faqs/select', has_table_privilege('authenticated', 'public.faqs', 'select')
union all
select 'authenticated/conversations/update', has_table_privilege('authenticated', 'public.conversations', 'update')
union all
select 'authenticated/conversations/delete', has_table_privilege('authenticated', 'public.conversations', 'delete')
union all
select 'authenticated/messages/update', has_table_privilege('authenticated', 'public.messages', 'update')
union all
select 'authenticated/operators/insert', has_table_privilege('authenticated', 'public.operators', 'insert')
union all
select 'anon/conversations/select', has_table_privilege('anon', 'public.conversations', 'select')
union all
select 'anon/conversations/insert', has_table_privilege('anon', 'public.conversations', 'insert')
union all
select 'service_role/faqs/select', has_table_privilege('service_role', 'public.faqs', 'select')
union all
select 'service_role/conversations/update', has_table_privilege('service_role', 'public.conversations', 'update');

-- 3. is_operator() の実行権限
select 'anon' as role, has_function_privilege('anon', 'public.is_operator()', 'execute') as can_execute
union all
select 'authenticated', has_function_privilege('authenticated', 'public.is_operator()', 'execute')
union all
select 'service_role', has_function_privilege('service_role', 'public.is_operator()', 'execute');

-- 4. RLS有効化の確認
select relname as table_name, relrowsecurity as rls_enabled
from pg_class
where relnamespace = 'public'::regnamespace
  and relname in ('operators', 'faqs', 'conversations', 'messages', 'message_faq_citations')
order by relname;

-- 5. ポリシー一覧(想定したポリシーだけが存在するか確認)
-- 想定ポリシー一覧:
--   operators: operators_select_staff_directory (select)
--   faqs: なし
--   conversations: conversations_select_own, conversations_select_operator_queue (select) /
--                  conversations_insert_own (insert)
--   messages: messages_select_own_conversation, messages_select_operator_queue (select) /
--             messages_insert_customer_only (insert)
--   message_faq_citations: citations_select_via_message (select)
select tablename, policyname, cmd, roles, qual, with_check
from pg_policies
where schemaname = 'public'
order by tablename, cmd, policyname;

-- 6. Realtime publication対象の確認
select schemaname, tablename
from pg_publication_tables
where pubname = 'supabase_realtime'
  and schemaname = 'public'
order by tablename;

-- 7. faqs件数・カテゴリ分布(002_seed_faqs.sql実行後の確認用)
select category, count(*) as cnt
from faqs
group by category
order by category;

select count(*) as total_faqs from faqs;
