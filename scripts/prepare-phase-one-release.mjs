// Generate SQL for review. This script does not open a database connection.
import { readFile, mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createHash } from 'node:crypto';

const directory = 'output/phase1-release';
const migrations = 'supabase/migrations';
const load = async file => (await readFile(join(migrations, file), 'utf8')).replaceAll('\r\n', '\n');
const queue = '20261129092003_phase1_up_next_intent_and_reorder.sql';
const progress = '20261129092316_phase1_reading_progress_integrity.sql';
const files = await Promise.all([queue, progress].map(async file => ({ file, sql: await load(file) })));
const candidates = await load('20260929172647_precise_next_read_evidence.sql');
const edits = await load('20261125192120_up_next_interactive_edits.sql');
const marker = '-- Return the same owner-scoped rows';
if (!edits.includes(marker)) throw new Error('Reviewed queue rollback marker is missing');
const literal = value => "'" + value.replaceAll("'", "''") + "'";
const rollback = candidates.trim() + '\n\n' + edits.split(marker)[0].trim() + '\n\n' +
  "alter table public.up_next_refreshes alter column algorithm_version set default 'context-v2';\n";
const queueBodies = [...files[0].sql.matchAll(/\bas \$\$([\s\S]*?)\$\$;/gi)].map(match =>
  createHash('md5').update(match[1]).digest('hex'));
if (queueBodies.length !== 2) throw new Error('Expected two reviewed planner bodies');
const registry = 'supabase_migrations.schema_migrations';
const setup = `begin;
set local lock_timeout='5s';
set local statement_timeout='60s';
set local standard_conforming_strings=on;
lock table ${registry} in share row exclusive mode;
set local search_path to pg_catalog;
`;
const versions = "'20261129092003','20261129092316'";
const applyGuard = `do $guard$
begin
  if exists(select 1 from ${registry} where version in (${versions}))
     or to_regprocedure('public.save_reading_progress(uuid,integer,integer)') is not null
     or md5(pg_get_viewdef('public.v_library'::regclass,true)) is distinct from '720a5a202bdf3f82404bb6fb8443f2e1'
     or md5(pg_get_functiondef('private.next_read_candidates(uuid)'::regprocedure)) is distinct from 'd78229e8c74a37b64412b362d931dd99'
     or md5(pg_get_functiondef('private.edit_next_read_queue(text,jsonb)'::regprocedure)) is distinct from 'b1d3c2b901fdf857f200eb629674bc07'
     or md5(pg_get_functiondef('public.set_reading_page_count(uuid,integer,text)'::regprocedure)) is distinct from '84f4c09e169016ecfbc5b0c7fd835800'
     or md5(pg_get_functiondef('public.update_reading_progress(uuid,integer,text)'::regprocedure)) is distinct from '491d1e1eba854049f4317759a6617046' then
    raise exception 'Phase 1 production baseline has changed or Phase 1 is already installed';
  end if;
end $guard$;
`;
const registration = files.map(({ file, sql }) => {
  const [version, name] = file.replace(/\.sql$/, '').split(/_(.*)/);
  return `insert into ${registry}(version,name,statements) values('${version}','${name}',array[${literal(sql)}]);`;
}).join('\n');
const rollbackGuard = `do $guard$
begin
  if (select count(*) from ${registry} where version in (${versions}))<>2
     or (select md5(prosrc) from pg_proc where oid='private.next_read_candidates(uuid)'::regprocedure) is distinct from '${queueBodies[0]}'
     or (select md5(prosrc) from pg_proc where oid='private.edit_next_read_queue(text,jsonb)'::regprocedure) is distinct from '${queueBodies[1]}'
     or not exists (
       select 1 from pg_attrdef d join pg_attribute a on (a.attrelid,a.attnum)=(d.adrelid,d.adnum)
       where d.adrelid='public.up_next_refreshes'::regclass and a.attname='algorithm_version'
         and pg_get_expr(d.adbin,d.adrelid)=quote_literal('context-v2.1')||'::text'
     ) then
    raise exception 'Phase 1 queue rollback requires the applied Phase 1 version';
  end if;
end $guard$;
`;
await mkdir(directory, { recursive:true });
await writeFile(join(directory,'apply.sql'),setup + applyGuard + files.map(item => item.sql).join('\n') + '\n' + registration + '\ncommit;\n');
await writeFile(join(directory,'rollback-queue.sql'),setup + rollbackGuard + rollback +
  `\ninsert into ${registry}(version,name,statements)
 values(to_char(clock_timestamp() at time zone 'UTC','YYYYMMDDHH24MISS'),'phase_one_queue_rollback',array[${literal(rollback)}]);
commit;\n`);
console.log(`Generated review-only SQL in ${directory}/`);
