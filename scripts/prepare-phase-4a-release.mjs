import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { build } from 'esbuild';

const directory = process.argv[2] ?? 'output/phase4a-consolidated';
const version = '20261130141246';
const name = 'phase4a_narrative_intelligence';
const migrationPath = `supabase/migrations/${version}_${name}.sql`;
const normalized = async path => (await readFile(path,'utf8')).replace(/^\uFEFF/,'').replaceAll('\r\n','\n');
const [guard, migration, html, worker] = await Promise.all([
  normalized('supabase/operations/phase-4a-baseline.sql'),normalized(migrationPath),normalized('index.html'),normalized('sw.js')
]);
assert.match(html,/reading-room-generation" content="133"/);
assert.match(worker,/const GENERATION = '133'/);
assert.match(migration,/^begin;$/m);
assert.match(migration,/^commit;\n?$/m);
const migrationBody = migration.replace(/^begin;\n/m,'').replace(/^commit;\s*$/m,'');
assert.doesNotMatch(migrationBody,/^\s*(begin|commit|rollback)\s*;|request\.jwt\.claim(?:s|\.sub)/im);
const apply = `\\set ON_ERROR_STOP on
begin;
set local lock_timeout='5s';
set local statement_timeout='60s';
set local standard_conforming_strings=on;
set local search_path=pg_catalog;
lock table supabase_migrations.schema_migrations in share row exclusive mode;
${guard}
${migrationBody}
insert into supabase_migrations.schema_migrations(version,name,statements)
  values('${version}','${name}',array['${migration.replaceAll("'", "''")}']);
commit;
`;
const hash = value => createHash('sha256').update(value).digest('hex');
const edges = ['chapter-map','reading-checkin-bridge'];
const edgeBundles = await Promise.all(edges.map(async slug => {
  const entry = `supabase/functions/${slug}/index.ts`;
  const {outputFiles,metafile} = await build({entryPoints:[entry],bundle:true,platform:'neutral',format:'esm',
    external:['https://*'],write:false,metafile:true});
  const files = await Promise.all(Object.keys(metafile.inputs).sort().map(async path => [path,hash(await normalized(path))]));
  return [slug,{source_sha256:Object.fromEntries(files),local_bundle_sha256:hash(outputFiles[0].contents)}];
}));
const manifest = {generation:133,version,migration_sha256:hash(migration),apply_sha256:hash(apply),
  edge_config_sha256:hash(await normalized('supabase/config.toml')),edges:Object.fromEntries(edgeBundles),
  app_sha256:hash(await normalized('dist/app.js')),html_sha256:hash(html),worker_sha256:hash(worker)};
await mkdir(directory,{recursive:true});
await Promise.all([writeFile(join(directory,'apply.sql'),apply),writeFile(join(directory,'release-manifest.json'),JSON.stringify(manifest,null,2)+'\n')]);
console.log(JSON.stringify(manifest,null,2));
