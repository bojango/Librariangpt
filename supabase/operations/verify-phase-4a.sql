begin read only;
set local search_path=pg_catalog;

with roles as (select unnest(array['anon','authenticated','service_role']) role_name),
  narrative_tables as (select c.oid,c.relrowsecurity from pg_class c join pg_namespace n on n.oid=c.relnamespace
    where n.nspname='private' and c.relkind='r' and c.relname like 'narrative_%'),
  narrative_functions as (select p.oid from pg_proc p join pg_namespace n on n.oid=p.pronamespace
    where n.nspname='private' and p.proname like '%narrative%'),
  untouched_routines as (select p.proname,pg_get_function_identity_arguments(p.oid) args,pg_get_functiondef(p.oid) definition,p.proacl
    from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname='public' and p.prokind='f'
    and (p.proname like '%nfc%' or p.proname in ('reading_checkin_bridge_snapshot','save_reading_card_note_bridge','save_reading_progress')))
select jsonb_build_object(
  'latest_migration',(select max(version) from supabase_migrations.schema_migrations),
  'registry_count',(select count(*) from supabase_migrations.schema_migrations),
  'phase4a_count',(select count(*) from supabase_migrations.schema_migrations where version='20261130141246'),
  'narrative_table_count',(select count(*) from narrative_tables),
  'narrative_tables_with_rls',(select count(*) from narrative_tables where relrowsecurity),
  'private_table_grants',(select count(*) from narrative_tables t cross join roles r where
    has_table_privilege(r.role_name,t.oid,'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')),
  'private_function_grants',(select count(*) from narrative_functions f cross join roles r where has_function_privilege(r.role_name,f.oid,'EXECUTE')),
  'browser_chapter_rows',has_table_privilege('authenticated','public.edition_chapters','SELECT'),
  'service_chapter_rows',has_table_privilege('service_role','public.edition_chapters','SELECT'),
  'anon_optional_bridge',coalesce(has_function_privilege('anon',to_regprocedure('public.reading_checkin_bridge_narrative_context()'),'EXECUTE'),false),
  'browser_optional_bridge',coalesce(has_function_privilege('authenticated',to_regprocedure('public.reading_checkin_bridge_narrative_context()'),'EXECUTE'),false),
  'service_optional_bridge',coalesce(has_function_privilege('service_role',to_regprocedure('public.reading_checkin_bridge_narrative_context()'),'EXECUTE'),false),
  'existing_routines_fingerprint',(select md5(jsonb_agg(to_jsonb(x) order by x.proname,x.args)::text) from untouched_routines x));

-- Data signatures exclude new revision columns used only by Phase 4A.
-- Keep outputs in the private release folder even though no reader prose is printed.
with protected(name,rows) as (
  values
    ('books',(select jsonb_agg(to_jsonb(t) order by t.id) from public.books t)),
    ('editions',(select jsonb_agg(to_jsonb(t)-'narrative_identity_revision' order by t.id) from public.editions t)),
    ('edition_chapters',(select jsonb_agg(to_jsonb(t) order by t.id) from public.edition_chapters t)),
    ('book_cover_candidates',(select jsonb_agg(to_jsonb(t) order by to_jsonb(t)::text) from public.book_cover_candidates t)),
    ('library_entries',(select jsonb_agg(to_jsonb(t)-'narrative_position_revision' order by t.id) from public.library_entries t)),
    ('reading_sessions',(select jsonb_agg(to_jsonb(t)-'narrative_position_revision' order by t.id) from public.reading_sessions t)),
    ('reading_time_sessions',(select jsonb_agg(to_jsonb(t) order by t.id) from public.reading_time_sessions t)),
    ('progress_logs',(select jsonb_agg(to_jsonb(t) order by t.id) from public.progress_logs t)),
    ('reading_feedback',(select jsonb_agg(to_jsonb(t) order by t.id) from public.reading_feedback t)),
    ('reading_card_notes',(select jsonb_agg(to_jsonb(t) order by t.id) from public.reading_card_notes t)),
    ('taste_profile',(select jsonb_agg(to_jsonb(t) order by t.id) from public.taste_profile t)),
    ('taste_evidence',(select jsonb_agg(to_jsonb(t) order by to_jsonb(t)::text) from public.taste_evidence t)),
    ('library_events',(select jsonb_agg(to_jsonb(t) order by t.id) from public.library_events t)),
    ('nfc_bookmarks',(select jsonb_agg(to_jsonb(t) order by to_jsonb(t)::text) from public.nfc_bookmarks t)),
    ('up_next_queue',(select jsonb_agg(to_jsonb(t) order by to_jsonb(t)::text) from public.up_next_queue t)),
    ('recommendations',(select jsonb_agg(to_jsonb(t) order by t.id) from public.recommendations t)),
    ('recommendation_assessments',(select jsonb_agg(to_jsonb(t) order by t.id) from public.recommendation_assessments t)),
    ('recommendation_outcomes',(select jsonb_agg(to_jsonb(t) order by to_jsonb(t)::text) from public.recommendation_outcomes t)),
    ('recommendation_readings',(select jsonb_agg(to_jsonb(t) order by to_jsonb(t)::text) from public.recommendation_readings t)),
    ('reading_paths',(select jsonb_agg(to_jsonb(t) order by t.id) from public.reading_paths t)),
    ('reading_path_entries',(select jsonb_agg(to_jsonb(t) order by t.id) from public.reading_path_entries t)),
    ('thematic_path_revisions',(select jsonb_agg(to_jsonb(t) order by to_jsonb(t)::text) from private.thematic_path_revisions t)),
    ('librarian_discovery_work',(select jsonb_agg(to_jsonb(t) order by to_jsonb(t)::text) from private.librarian_discovery_work t))
)
select jsonb_build_object('relation',name,'count',coalesce(jsonb_array_length(rows),0),'fingerprint',md5(coalesce(rows,'[]')::text))
from protected order by name;

commit;
