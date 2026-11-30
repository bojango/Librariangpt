-- Read-only preflight and post-cutover inspection. Run as postgres.
begin read only;
set local search_path to pg_catalog;

select version, name
from supabase_migrations.schema_migrations
where version >= '20261129092003'
order by version;

select n.nspname as schema_name, p.proname as function_name,
       pg_get_function_identity_arguments(p.oid) as arguments,
       md5(pg_get_functiondef(p.oid)) as definition,
       has_function_privilege('anon', p.oid, 'EXECUTE') as anon_execute,
       has_function_privilege('authenticated', p.oid, 'EXECUTE') as authenticated_execute,
       has_function_privilege('service_role', p.oid, 'EXECUTE') as service_execute
from pg_proc p
join pg_namespace n on n.oid = p.pronamespace
where n.nspname in ('public', 'private')
  and (p.proname in ('refresh_next_read', 'next_read_candidates', 'edit_up_next',
         'save_reading_path', 'save_reading_progress', 'delete_library_book',
         'planner_owner', 'next_read_dispatch', 'next_read_dispatch_for_owner', 'save_next_read_intent',
         'append_librarian_context', 'record_librarian_context_for_owner',
         'librarian_up_next_snapshot', 'record_librarian_context', 'record_up_next_intent',
         'record_up_next_context', 'publish_librarian_up_next', 'publish_thematic_path',
         'thematic_path_snapshot', 'read_thematic_paths', 'change_thematic_path')
       or n.nspname = 'private' and p.proname in ('create_librarian_recommendation',
         'request_recommendation_review', 'recommendation_work_status', 'claim_recommendation_work',
         'retry_recommendation_work', 'publish_recommendation_assessment',
         'save_recommendation_feedback', 'recommendation_history'))
order by 1, 2, 3;

select c.relname, md5(pg_get_viewdef(c.oid, true)) as definition, c.reloptions,
       has_table_privilege('anon', c.oid, 'SELECT') as anon_select,
       has_table_privilege('authenticated', c.oid, 'SELECT') as authenticated_select,
       has_table_privilege('service_role', c.oid, 'SELECT') as service_select
from pg_class c
where c.relnamespace = 'public'::regnamespace
  and c.relname in ('v_library', 'v_ai_recommendations', 'v_up_next',
                   'v_up_next_contextual', 'v_current_librarian_context')
order by 1;

select schemaname, tablename, policyname, roles, cmd, qual, with_check
from pg_policies
where tablename in ('reading_paths', 'reading_path_entries', 'librarian_context_evidence',
                    'recommendation_assessments', 'recommendation_readings', 'recommendation_outcomes')
order by 1, 2, 3;

select
  (select count(*) from public.library_entries) as library_entries,
  (select count(*) from public.reading_sessions) as reading_sessions,
  (select count(*) from public.reading_time_sessions) as timed_sessions,
  (select count(*) from public.recommendations) as legacy_recommendations,
  (select count(*) from public.reading_feedback) as reading_feedback,
  (select count(*) from public.taste_profile) as taste_profile,
  (select count(*) from public.taste_evidence) as taste_evidence,
  (select count(*) from public.collection_memberships) as collection_memberships,
  (select count(*) from public.reading_path_entries) as path_entries,
  (select count(*) from public.up_next_queue where locked) as queue_locks;

select md5(coalesce(jsonb_agg(jsonb_build_array(id,book_id,position,source,reason) order by position,id)::text,'[]'))
       as locked_queue_fingerprint
from public.up_next_queue
where locked;

select to_regclass('public.recommendation_assessments') is not null as phase_three_installed \gset
\if :phase_three_installed
select
  (select count(*) from public.recommendation_assessments where publisher='legacy_observed') as legacy_forecasts,
  (select count(*) from public.recommendation_readings) as session_attributions,
  (select count(*) from public.recommendation_outcomes) as outcome_revisions,
  (select count(*) from private.recommendation_work where pending_since is not null) as pending_work,
  (select count(*) from public.librarian_context_evidence) as captured_observations;

select c.relname, c.relrowsecurity as rls,
       has_table_privilege('anon', c.oid, 'SELECT') as anon_select,
       has_table_privilege('authenticated', c.oid, 'SELECT') as authenticated_select,
       has_table_privilege('authenticated', c.oid, 'INSERT') as authenticated_insert,
       has_table_privilege('authenticated', c.oid, 'UPDATE') as authenticated_update,
       has_table_privilege('authenticated', c.oid, 'DELETE') as authenticated_delete
from pg_class c
where c.relnamespace = 'public'::regnamespace
  and c.relname in ('librarian_context_evidence','recommendation_assessments',
                   'recommendation_readings','recommendation_outcomes','reading_paths','reading_path_entries')
order by c.relname;
\endif

rollback;
