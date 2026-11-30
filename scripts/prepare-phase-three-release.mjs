import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

const directory = process.argv[2] ?? 'output/phase3-release';
const migrations = [
  '20261129133020_phase3_context_evidence',
  '20261129141800_phase3_contextual_up_next',
  '20261129144834_phase3_dynamic_recommendations',
  '20261129163251_phase3_up_next_assessments',
  '20261129163311_phase3_thematic_reading_paths',
];
const files = await Promise.all(migrations.map(async migration => {
  const [version, name] = migration.split(/_(.+)/);
  const sql = (await readFile(join('supabase/migrations', migration + '.sql'), 'utf8')).replaceAll('\r\n', '\n');
  if (/^\s*(begin|commit|rollback)\s*;/im.test(sql)) throw new Error('Unexpected transaction boundary in ' + migration);
  return { version, name, sql };
}));

// These definitions were read from production generation 129 with search_path=pg_catalog.
const views = {
  v_library: 'fee908fed8c23f237a3ed8654c6344e0',
  v_ai_recommendations: '608b257267a27b4762da751994419110',
  v_up_next: 'a26d44ce0e8673d64f34f5a276cc5da6',
};
const functions = {
  'private.refresh_next_read(uuid,text,boolean)': '4ede9340f525d0f6e89338c6abcf8a1c',
  'private.next_read_candidates(uuid)': '7d1448e8e38f7e56b61397ae54c7d518',
  'private.next_read_dispatch(text,uuid,jsonb,text)': 'c0dbcc0ba37ff12da0215fdef912d855',
  'private.planner_owner()': '9c8bbc871fd4744bddde8c1b2ecced72',
  'public.edit_up_next(text,jsonb)': 'a1315adc1f0921c76fed5761ad47dd15',
  'public.save_reading_path(text,jsonb)': '8fedff14430e0f1ef86c151c98bb54fd',
};
const registry = 'supabase_migrations.schema_migrations';
const checks = [
  `(select count(*) from ${registry} where version in ('20261129092003','20261129092316')) <> 2`,
  `(select max(version) from ${registry}) is distinct from '20261129092316'`,
  "to_regclass('public.librarian_context_evidence') is not null",
  "to_regclass('public.recommendation_assessments') is not null",
  "to_regclass('private.thematic_path_revisions') is not null",
  ...Object.entries(views).map(([name, hash]) =>
    `md5(pg_get_viewdef(to_regclass('public.${name}'),true)) is distinct from '${hash}'`),
  ...Object.entries(functions).map(([signature, hash]) =>
    `md5(pg_get_functiondef(to_regprocedure('${signature}'))) is distinct from '${hash}'`),
  `(select md5(jsonb_agg(to_jsonb(p) order by tablename,policyname)::text) from pg_policies p
    where schemaname='public' and tablename in ('reading_paths','reading_path_entries'))
    is distinct from '3fef84d481f2bd73f0be21b4841304d6'`,
  `(select md5(jsonb_agg(jsonb_build_array(conname,pg_get_constraintdef(oid)) order by conname)::text)
    from pg_constraint where conrelid in ('public.reading_paths'::regclass,'public.reading_path_entries'::regclass))
    is distinct from 'b34822947e3925ff53390a26c086cdbd'`,
];
const guard = `do $guard$
begin
  if ${checks.join('\n     or ')} then
    raise exception 'Phase 3 requires the reviewed generation 129 database baseline';
  end if;
end $guard$;
`;
const registration = files.map(({ version, name, sql }) =>
  `insert into ${registry}(version,name,statements)
   values('${version}','${name}',array['${sql.replaceAll("'", "''")}']);`).join('\n');
const apply = `\\set ON_ERROR_STOP on
begin;
set local lock_timeout = '5s';
set local statement_timeout = '60s';
set local standard_conforming_strings = on;
set local search_path to pg_catalog;
lock table ${registry} in share row exclusive mode;
${guard}
${files.map(file => file.sql).join('\n')}
${registration}
commit;
`;
await mkdir(directory, { recursive: true });
await writeFile(join(directory, 'apply.sql'), apply);
console.log(`Generated review-only SQL in ${directory}/apply.sql`);
