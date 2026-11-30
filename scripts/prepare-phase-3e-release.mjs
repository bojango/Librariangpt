import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

const directory = process.argv[2] ?? 'output/phase3e-consolidated';
const version = '20261130092923';
const name = 'phase3e_proactive_librarian';
const registry = 'supabase_migrations.schema_migrations';
const normalized = file => readFile(file,'utf8').then(text=>text.replace(/^\uFEFF/,'').replaceAll('\r\n','\n'));
const [guard, migration] = await Promise.all([
  normalized('supabase/operations/phase-3e-baseline.sql'),
  normalized(`supabase/migrations/${version}_${name}.sql`)
]);
assert.doesNotMatch(migration,/^\s*(begin|commit|rollback)\s*;|request\.jwt\.claim(?:s|\.sub)/im);
const apply = `\\set ON_ERROR_STOP on
begin;
set local lock_timeout='5s';
set local statement_timeout='60s';
set local standard_conforming_strings=on;
set local search_path=pg_catalog;
lock table ${registry} in share row exclusive mode;
${guard}
${migration}
insert into ${registry}(version,name,statements)
  values('${version}','${name}',array['${migration.replaceAll("'", "''")}']);
commit;
`;
await mkdir(directory,{recursive:true});
await writeFile(join(directory,'apply.sql'),apply);
const hash = text => createHash('sha256').update(text).digest('hex');
console.log(JSON.stringify({version,migration_sha256:hash(migration),package_sha256:hash(apply)}));
