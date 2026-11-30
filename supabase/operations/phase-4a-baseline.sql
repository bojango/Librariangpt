-- Reviewed generation 132 schema. Executed inside the release transaction.
do $$
declare role_flags record;
begin
  select rolsuper,rolbypassrls into role_flags from pg_roles where rolname=current_user;
  if current_user<>'postgres' or role_flags.rolsuper or not role_flags.rolbypassrls
    or has_parameter_privilege(current_user,'request.jwt.claims','SET')
    or has_parameter_privilege(current_user,'request.jwt.claim.sub','SET') then
    raise exception 'Phase 4A requires the restricted project postgres role';
  end if;
  if exists(select 1 from supabase_migrations.schema_migrations where version='20261130141246')
    or to_regclass('private.narrative_research_work') is not null
    or to_regprocedure('public.reading_checkin_bridge_narrative_context()') is not null then
    raise exception 'Phase 4A is already installed or partly applied';
  end if;
  if (select max(version) from supabase_migrations.schema_migrations) is distinct from '20261130092923'
    or to_regclass('private.librarian_discovery_work') is null
    or md5(pg_get_functiondef('public.reading_checkin_snapshot(uuid)'::regprocedure))<>'6b51b7ce7474c2cf804b16c806422ded'
    or md5(pg_get_functiondef('public.reading_checkin_bridge_snapshot()'::regprocedure))<>'db90cde7464ec0a3fa11581c986f491d'
    or md5(pg_get_functiondef('public.save_reading_card_note_bridge(text,uuid,integer,numeric,text,text)'::regprocedure))<>'51bd6c833508c9f381ab8b8a31280828'
    or md5(pg_get_functiondef('public.save_reading_progress(uuid,integer,integer)'::regprocedure))<>'2e7c4c93e29e025208c762530326c5a5'
    or md5(pg_get_viewdef('public.v_library_chapters'::regclass,true))<>'e72533897e5774490c010efb18b25763'
    or not has_table_privilege('authenticated','public.edition_chapters','SELECT')
    or not has_table_privilege('service_role','public.edition_chapters','SELECT') then
    raise exception 'Phase 4A requires the reviewed generation 132 database baseline';
  end if;
end $$;
