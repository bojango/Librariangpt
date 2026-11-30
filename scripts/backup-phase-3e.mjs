import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdir, readFile, stat, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';

const [cli, bin, trustRoots, directory = 'output/phase3e-release-private'] = process.argv.slice(2);
assert.ok(cli && bin && trustRoots,'Usage: node scripts/backup-phase-3e.mjs <Supabase CLI> <PostgreSQL bin> <CA bundle> [private directory]');
const project = 'fbbpovieqfsjunmqtxvf';
const target = resolve(directory);
await mkdir(target,{recursive:true});
const options = {encoding:'utf8',windowsHide:true,maxBuffer:16*1024*1024};
const plan = spawnSync(resolve(cli),['db','dump',`--remote=${project}`,'--dry-run'],options);
assert.equal(plan.status,0,'Supabase connection planning failed. No connection details are printed.');
const connection = Object.fromEntries([...plan.stdout.matchAll(/^export (PG\w+)="([^"]*)"/gm)].map(([,key,value])=>[key,value]));
assert.ok(connection.PGPASSWORD && connection.PGHOST?.endsWith('.pooler.supabase.com')
  && [`postgres.${project}`,`cli_login_postgres.${project}`].includes(connection.PGUSER),'Unexpected project pooler or login');
const env = {...process.env,...connection,PGSSLMODE:'verify-full',PGSSLROOTCERT:resolve(trustRoots),PGOPTIONS:'-c default_transaction_read_only=on'};
function pg(tool,args) {
  const path = resolve(bin,tool+(process.platform==='win32'?'.exe':''));
  const result = spawnSync(path,args,{...options,env});
  assert.equal(result.status,0,`${tool} failed. Details withheld to protect the connection.`);
  return result.stdout.replaceAll('\r\n','\n').trim();
}
const hash = data => createHash('sha256').update(data).digest('hex');
const captured_at = new Date().toISOString();
const archive = join(target,`production-${captured_at.replace(/[:.]/g,'-')}.dump`);
const schemaArchive = join(target,'production-schema.dump');
assert.equal(pg('psql',['-XqAt','-c','begin read only; show transaction_read_only; rollback;']),'on');
pg('pg_dump',['--format=custom','--role=postgres','--file',archive]);
pg('pg_dump',['--format=custom','--schema-only','--role=postgres','--file',schemaArchive]);
const schema = file => pg('pg_restore',['--schema-only','--file=-',file]).split('\n')
  .filter(line=>!/^\\(?:un)?restrict\s/.test(line)&&!/^-- Dumped (?:from|by)/.test(line)).join('\n');
const fullSchema = schema(archive);
assert.equal(fullSchema,schema(schemaArchive),'Independently captured schemas disagree');
const toc = pg('pg_restore',['--list',archive]);
const summary = {captured_at,archive,bytes:(await stat(archive)).size,sha256:hash(await readFile(archive)),
  schema_sha256:hash(fullSchema),data_entries:toc.split('\n').filter(line=>line.includes(' TABLE DATA ')).length};
await writeFile(join(target,'backup.json'),JSON.stringify(summary,null,2)+'\n');
console.log(JSON.stringify(summary,null,2));
