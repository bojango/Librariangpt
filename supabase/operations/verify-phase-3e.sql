\set ON_ERROR_STOP on
begin read only;
set local search_path=pg_catalog;

select jsonb_build_object(
  'server_version',current_setting('server_version'),
  'executor',current_user,'login',session_user,
  'superuser',(select rolsuper from pg_roles where rolname=current_user),
  'bypass_rls',(select rolbypassrls from pg_roles where rolname=current_user),
  'may_set_jwt_subject',has_parameter_privilege(current_user,'request.jwt.claim.sub','SET'),
  'may_set_jwt_claims',has_parameter_privilege(current_user,'request.jwt.claims','SET'),
  'migration_count',(select count(*) from supabase_migrations.schema_migrations),
  'latest_migration',(select max(version) from supabase_migrations.schema_migrations),
  'phase3e_count',(select count(*) from supabase_migrations.schema_migrations where version='20261130092923'),
  'reviewed_migration_sha256',(select encode(sha256(convert_to(statements[1],'UTF8')),'hex')
    from supabase_migrations.schema_migrations where version='20261130092923'),
  'private_tables',(select count(*) from pg_class where relnamespace='private'::regnamespace and relrowsecurity
    and relname in ('librarian_discovery_work','librarian_discovery_receipts','librarian_discovery_identifiers',
      'reading_order_dependencies','reading_order_overrides')),
  'private_writers',(select count(*) from pg_proc p where p.pronamespace='private'::regnamespace
    and p.proname in ('seed_librarian_discovery','claim_librarian_discovery','publish_librarian_discovery',
      'retry_librarian_discovery','lookup_librarian_discoveries','reorder_librarian_journey','publish_reading_order_dependency')),
  'api_role_leaks',(select count(*) from pg_proc p cross join (values('anon'),('authenticated'),('service_role')) a(role_name)
    where p.pronamespace='private'::regnamespace
      and p.proname in ('seed_librarian_discovery','claim_librarian_discovery','publish_librarian_discovery',
        'retry_librarian_discovery','lookup_librarian_discoveries','reorder_librarian_journey','publish_reading_order_dependency')
      and has_function_privilege(a.role_name,p.oid,'execute')),
  'contextual_publications',(select count(*) from public.up_next_refreshes where librarian_request_key is not null),
  'journeys',(select coalesce(jsonb_object_agg(state,count),'{}') from (
    select state,count(*) from public.reading_paths where kind='thematic' group by state) paths),
  'queue_locks',(select count(*) from public.up_next_queue where locked)
) as release_state;

-- Ordered for exact before/after comparison. No private row contents leave the database.
select * from (
  (select 'public.books',count(*),md5(coalesce(string_agg(r::text,',' order by r::text),''))
    from (select to_jsonb(t) r from public.books t) rows)
  union all
  (select 'public.editions',count(*),md5(coalesce(string_agg(r::text,',' order by r::text),''))
    from (select to_jsonb(t) r from public.editions t) rows)
  union all
  (select 'public.book_cover_candidates',count(*),md5(coalesce(string_agg(r::text,',' order by r::text),''))
    from (select to_jsonb(t) r from public.book_cover_candidates t) rows)
  union all
  (select 'public.library_entries',count(*),md5(coalesce(string_agg(r::text,',' order by r::text),''))
    from (select to_jsonb(t) r from public.library_entries t) rows)
  union all
  (select 'public.reading_sessions',count(*),md5(coalesce(string_agg(r::text,',' order by r::text),''))
    from (select to_jsonb(t) r from public.reading_sessions t) rows)
  union all
  (select 'public.reading_time_sessions',count(*),md5(coalesce(string_agg(r::text,',' order by r::text),''))
    from (select to_jsonb(t) r from public.reading_time_sessions t) rows)
  union all
  (select 'public.progress_logs',count(*),md5(coalesce(string_agg(r::text,',' order by r::text),''))
    from (select to_jsonb(t) r from public.progress_logs t) rows)
  union all
  (select 'public.recommendations',count(*),md5(coalesce(string_agg(r::text,',' order by r::text),''))
    from (select to_jsonb(t) r from public.recommendations t) rows)
  union all
  (select 'public.reading_feedback',count(*),md5(coalesce(string_agg(r::text,',' order by r::text),''))
    from (select to_jsonb(t) r from public.reading_feedback t) rows)
  union all
  (select 'public.taste_profile',count(*),md5(coalesce(string_agg(r::text,',' order by r::text),''))
    from (select to_jsonb(t) r from public.taste_profile t) rows)
  union all
  (select 'public.taste_evidence',count(*),md5(coalesce(string_agg(r::text,',' order by r::text),''))
    from (select to_jsonb(t) r from public.taste_evidence t) rows)
  union all
  (select 'public.collection_memberships',count(*),md5(coalesce(string_agg(r::text,',' order by r::text),''))
    from (select to_jsonb(t) r from public.collection_memberships t) rows)
  union all
  (select 'public.up_next_queue',count(*),md5(coalesce(string_agg(r::text,',' order by r::text),''))
    from (select to_jsonb(t) r from public.up_next_queue t) rows)
  union all
  (select 'public.up_next_refreshes',count(*),md5(coalesce(string_agg(r::text,',' order by r::text),''))
    from (select to_jsonb(t) r from public.up_next_refreshes t) rows)
  union all
  (select 'public.up_next_planner_state',count(*),md5(coalesce(string_agg(r::text,',' order by r::text),''))
    from (select to_jsonb(t) r from public.up_next_planner_state t) rows)
  union all
  (select 'public.up_next_exclusions',count(*),md5(coalesce(string_agg(r::text,',' order by r::text),''))
    from (select to_jsonb(t) r from public.up_next_exclusions t) rows)
  union all
  (select 'public.next_read_intents',count(*),md5(coalesce(string_agg(r::text,',' order by r::text),''))
    from (select to_jsonb(t) r from public.next_read_intents t) rows)
  union all
  (select 'public.next_read_transitions',count(*),md5(coalesce(string_agg(r::text,',' order by r::text),''))
    from (select to_jsonb(t) r from public.next_read_transitions t) rows)
  union all
  (select 'public.nfc_bookmarks',count(*),md5(coalesce(string_agg(r::text,',' order by r::text),''))
    from (select to_jsonb(t) r from public.nfc_bookmarks t) rows)
  union all
  (select 'public.library_events',count(*),md5(coalesce(string_agg(r::text,',' order by r::text),''))
    from (select to_jsonb(t) r from public.library_events t) rows)
  union all
  (select 'public.reading_paths',count(*),md5(coalesce(string_agg(r::text,',' order by r::text),''))
    from (select to_jsonb(t) - 'current_focus' r from public.reading_paths t) rows)
  union all
  (select 'public.reading_path_entries',count(*),md5(coalesce(string_agg(r::text,',' order by r::text),''))
    from (select to_jsonb(t) - 'reader_pinned' r from public.reading_path_entries t) rows)
  union all
  (select 'public.librarian_context_evidence',count(*),md5(coalesce(string_agg(r::text,',' order by r::text),''))
    from (select to_jsonb(t) r from public.librarian_context_evidence t) rows)
  union all
  (select 'public.recommendation_assessments',count(*),md5(coalesce(string_agg(r::text,',' order by r::text),''))
    from (select to_jsonb(t) r from public.recommendation_assessments t) rows)
  union all
  (select 'public.recommendation_readings',count(*),md5(coalesce(string_agg(r::text,',' order by r::text),''))
    from (select to_jsonb(t) r from public.recommendation_readings t) rows)
  union all
  (select 'public.recommendation_outcomes',count(*),md5(coalesce(string_agg(r::text,',' order by r::text),''))
    from (select to_jsonb(t) r from public.recommendation_outcomes t) rows)
  union all
  (select 'public.reading_card_notes',count(*),md5(coalesce(string_agg(r::text,',' order by r::text),''))
    from (select to_jsonb(t) r from public.reading_card_notes t) rows)
  union all
  (select 'public.public_ratings',count(*),md5(coalesce(string_agg(r::text,',' order by r::text),''))
    from (select to_jsonb(t) r from public.public_ratings t) rows)
  union all
  (select 'private.recommendation_connector_receipts',count(*),md5(coalesce(string_agg(r::text,',' order by r::text),''))
    from (select to_jsonb(t) r from private.recommendation_connector_receipts t) rows)
  union all
  (select 'private.recommendation_work',count(*),md5(coalesce(string_agg(r::text,',' order by r::text),''))
    from (select to_jsonb(t) r from private.recommendation_work t) rows)
  union all
  (select 'private.thematic_path_revisions',count(*),md5(coalesce(string_agg(r::text,',' order by r::text),''))
    from (select to_jsonb(t) r from private.thematic_path_revisions t) rows)
) data(relation, row_count, fingerprint) order by relation;

rollback;
