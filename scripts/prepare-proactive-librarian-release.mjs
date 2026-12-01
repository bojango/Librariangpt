import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

const output = process.argv[2] ?? 'output/proactive-librarian-release';
const version = '20261201092150';
const baseline = '20261201054430';
const name = 'proactive_librarian_reliability';
const filename = `${version}_${name}.sql`;
const verifier = 'verify-proactive-librarian.sql';
const readSql = async path => (await readFile(path, 'utf8')).replace(/^\uFEFF/, '').replaceAll('\r\n', '\n');
const [migration, verification] = await Promise.all([
  readSql(`supabase/migrations/${filename}`),
  readSql(`supabase/operations/${verifier}`)
]);

assert.doesNotMatch(migration, /^[ \t]*(?:begin|commit|rollback)\s*;/im,
  'The release wrapper owns the migration transaction');
const apply = `\\set ON_ERROR_STOP on
begin;
set local lock_timeout = '5s';
set local statement_timeout = '60s';
set local timezone = 'UTC';
set local standard_conforming_strings = on;
set local search_path = pg_catalog;
lock table supabase_migrations.schema_migrations in share row exclusive mode;

do $release$
begin
  if (select max(version) from supabase_migrations.schema_migrations) is distinct from '${baseline}'
    or to_regprocedure('public.read_recommendation_book(uuid,text)') is not null
    or to_regprocedure('public.change_thematic_addition(uuid,integer,uuid,text)') is not null
  then
    raise exception 'Expected the generation 134 migration baseline with generation 135 unapplied';
  end if;
end;
$release$;

${migration}
insert into supabase_migrations.schema_migrations(version,name,statements)
values ('${version}', '${name}', array['${migration.replaceAll("'", "''")}']);
notify pgrst, 'reload schema';
commit;
`;

const files = { 'apply.sql': apply, [filename]: migration, [verifier]: verification };
const manifest = {
  generation: 135,
  previous_migration: baseline,
  migration: version,
  sha256: Object.fromEntries(Object.entries(files).map(([file, content]) => [file, createHash('sha256').update(content).digest('hex')]))
};
await mkdir(output, { recursive: true });
await Promise.all([
  ...Object.entries(files).map(([file, content]) => writeFile(join(output, file), content)),
  writeFile(join(output, 'database-release-manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`)
]);
console.log(JSON.stringify(manifest, null, 2));
