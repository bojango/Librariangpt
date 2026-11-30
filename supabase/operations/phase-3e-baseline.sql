-- Expected generation 130 baseline. Run within the migration transaction.
do $guard$
begin
  if (select max(version) from supabase_migrations.schema_migrations) is distinct from '20261129163311'
    or (select count(*) from supabase_migrations.schema_migrations where version in
        ('20261129133020','20261129141800','20261129144834','20261129163251','20261129163311'))<>5
    or to_regclass('private.librarian_discovery_work') is not null
    or to_regclass('private.reading_order_dependencies') is not null
    or exists(select 1 from (values
      ('public.read_thematic_paths(uuid)','230ed07d0512e3e44d978c01cefa8ec6'),
      ('private.read_thematic_paths(uuid)','ae515dcc12ed522e89bd6534aa4f02ba'),
      ('private.up_next_connector_owner()','34587b9205bf0676c762eae61133b26e'),
      ('private.next_read_candidates(uuid)','e00867a8cc6059cb32c1716e7ca877d6'),
      ('private.recommendation_connector_check(uuid)','33fa981a3cf620ac615df1b4e4bc0bda'),
      ('private.thematic_reason_updates(uuid,jsonb,jsonb)','c11f69e43f41142bec3c393171b1b134'),
      ('public.change_thematic_path(uuid,integer,text,uuid,jsonb)','3edc244235b9901781c737ff141db9e9'),
      ('private.change_thematic_path(uuid,integer,text,uuid,jsonb)','d11fa3aebee18f69c5756116162030d9'),
      ('private.thematic_path_card(uuid,public.reading_paths,boolean)','4e663b2e729005757e98ed022e910fb8'),
      ('private.publish_thematic_path(uuid,text,text,uuid,integer,text,jsonb)','3f8c374fb054979d9d84c6df1e42730a'),
      ('private.publish_librarian_up_next(uuid,text,text,timestamp with time zone,jsonb)','722215fe5b9239081514fc6f5da21e08'),
      ('private.up_next_snapshot(uuid,timestamp with time zone,timestamp with time zone)','af668aac5a0aacf78b819f6a68663c42')
    ) expected(signature,hash) where md5(pg_get_functiondef(to_regprocedure(signature))) is distinct from hash)
    or (select md5(jsonb_agg(to_jsonb(p) order by tablename,policyname)::text) from pg_policies p
      where schemaname='public' and tablename in ('reading_paths','reading_path_entries'))
      is distinct from 'be601451854a601e7ec04900bc0ea24f'
    or (select md5(jsonb_agg(jsonb_build_array(conname,pg_get_constraintdef(oid)) order by conname)::text)
      from pg_constraint where conrelid in ('public.reading_paths'::regclass,'public.reading_path_entries'::regclass))
      is distinct from '0756994b65c8a1178132913ee3b8aba1'
  then raise exception 'Phase 3E requires the reviewed generation 130 database baseline'; end if;
end $guard$;
