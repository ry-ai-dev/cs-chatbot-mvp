-- 案件4(FAQ編集UI) FAQ管理画面向けスキーマ変更。
-- Supabase SQL Editorで実行すること(MCPは読み取り専用のため実行できない)。
-- 全文がrerunnable(add column if not exists / create sequence if not exists)なので、何度実行しても安全。

-- =============================================================
-- 1. 論理削除フラグ
-- =============================================================
alter table public.faqs add column if not exists is_active boolean not null default true;
comment on column public.faqs.is_active is
  '論理削除フラグ。falseのFAQはfetchAllFaqs()のAI注入対象、およびfaqIds実在確認の対象から除外される。'
  '物理削除はmessage_faq_citationsのFK整合性のため行わない(管理画面には「無効化」のみ提供)。';

-- =============================================================
-- 2. id自動採番用シーケンス
-- 既存の手動採番1-18と衝突しないよう、現在の最大id+1から開始する。
-- faqs.idがsmallintのため、シーケンスもsmallintで作る。
-- =============================================================
create sequence if not exists public.faqs_id_seq as smallint;

do $$
declare
  next_id bigint;
begin
  select coalesce(max(id), 0) + 1 into next_id from public.faqs;
  execute format('alter sequence public.faqs_id_seq restart with %s', next_id);
end $$;

alter sequence public.faqs_id_seq owned by public.faqs.id;
alter table public.faqs alter column id set default nextval('public.faqs_id_seq');

-- =============================================================
-- 3. シーケンス権限
-- 新規作成したオブジェクトは自動GRANTされない設定のプロジェクトのため明示する。
-- faqs本体のGRANT(service_role専用)はdb/001_init.sqlのまま変更しない。
-- =============================================================
revoke all on sequence public.faqs_id_seq from public, anon, authenticated;
grant usage, select on sequence public.faqs_id_seq to service_role;
