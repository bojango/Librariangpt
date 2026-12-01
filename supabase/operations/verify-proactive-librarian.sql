-- Read-only release verification. Returns contract and permission metadata only.
begin read only;
set local search_path=pg_catalog;

with expected(label,signature) as (values
  ('book_detail','public.read_recommendation_book(uuid,text)'),
  ('journey_decision','public.change_thematic_addition(uuid,integer,uuid,text)'),
  ('journey_proposal','private.publish_thematic_addition(uuid,text,uuid,integer,text,jsonb)'),
  ('discovery_claim','private.claim_librarian_discovery(uuid,integer,boolean)'),
  ('discovery_checkpoint','private.save_librarian_discovery_research(uuid,text,bigint,uuid,text,jsonb)'),
  ('discovery_publish','private.publish_librarian_discovery(uuid,text,bigint,uuid,text,jsonb)'),
  ('discovery_retry','private.retry_librarian_discovery(uuid,text,bigint,uuid,text)'),
  ('discovery_receipt','private.read_librarian_discovery_receipt(uuid,text,bigint)'),
  ('discovery_followups','private.librarian_discovery_followups(uuid)'),
  ('narrative_request','private.request_narrative_research(uuid,uuid,bigint,text)'),
  ('narrative_claim','private.claim_narrative_research(uuid,integer)'),
  ('narrative_publish','private.publish_narrative_research(uuid,uuid,bigint,uuid,jsonb)'),
  ('narrative_retry','private.retry_narrative_research(uuid,uuid,bigint,uuid,text)'),
  ('narrative_receipt','private.narrative_research_status(uuid,uuid)'),
  ('narrative_bridge','public.reading_checkin_bridge_narrative_context()')
), routines as (
  select label,to_regprocedure(signature) oid from expected
), api as (
  select jsonb_object_agg(label,jsonb_build_object('installed',oid is not null,
    'anon',has_function_privilege('anon',oid,'EXECUTE'),
    'authenticated',has_function_privilege('authenticated',oid,'EXECUTE'),
    'service_role',has_function_privilege('service_role',oid,'EXECUTE'),
    'connector',has_function_privilege('postgres',oid,'EXECUTE'))) matrix from routines
), narrative as (
  select p.oid::regprocedure::text signature,pg_get_functiondef(p.oid)||concat_ws(',',
    has_function_privilege('anon',p.oid,'EXECUTE'),has_function_privilege('authenticated',p.oid,'EXECUTE'),
    has_function_privilege('service_role',p.oid,'EXECUTE')) definition
  from pg_proc p join pg_namespace n on n.oid=p.pronamespace
  where n.nspname in ('public','private') and p.prokind='f'
    and (p.proname like '%narrative%' or p.proname in ('reading_checkin_bridge_snapshot','save_reading_card_note_bridge'))
)
select jsonb_build_object(
  'read_only',current_setting('transaction_read_only')='on',
  'postgres_version',current_setting('server_version'),
  'latest_migration',(select max(version) from supabase_migrations.schema_migrations),
  'candidate_registered',exists(select 1 from supabase_migrations.schema_migrations where version='20261201092150'),
  'api',(select matrix from api),
  'narrative_contract_count',(select count(*) from narrative),
  'narrative_contract_digest',(select md5(string_agg(md5(signature||definition),',' order by signature collate "C")) from narrative),
  'browser_raw_chapters',has_table_privilege('authenticated','public.edition_chapters','SELECT'),
  'service_raw_chapters',has_table_privilege('service_role','public.edition_chapters','SELECT'),
  'recommendation_shelf_invoker',coalesce((select reloptions @> array['security_invoker=true']
    from pg_class where oid=to_regclass('public.v_ai_recommendations')),false));

rollback;
