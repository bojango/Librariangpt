// Validate both PR #29 migrations against a supplied schema-only archive.
// Every connection is constructed for a new password-protected loopback cluster.
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdir, mkdtemp, readFile, unlink, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

const [bin, archive, releaseDirectory] = process.argv.slice(2);
assert.ok(bin && archive, 'Usage: node scripts/verify-phase-one-postgres.mjs <PostgreSQL bin> <schema archive> [release SQL directory]');
const executable = name => resolve(bin, name + (process.platform === 'win32' ? '.exe' : ''));
const root = resolve('output/phase1-review');
await mkdir(root, { recursive: true });
const work = await mkdtemp(join(root, 'isolated-'));
const data = join(work, 'db');
const hostname = '127.0.0.1';
const listener = createServer();
await new Promise((ready, fail) => listener.once('error', fail).listen(0, hostname, ready));
const port = String(listener.address().port);
await new Promise(ready => listener.close(ready));
const password = randomBytes(24).toString('hex');
const passwordFile = join(work, 'local-password');
const env = { ...process.env, PGPASSWORD: password, PGSSLMODE: 'disable', PGOPTIONS: '' };
const connection = ['-h', hostname, '-p', port, '-U', 'postgres', '-d', 'postgres'];
const psqlArgs = [...connection, '-X', '-q', '-t', '-A', '-v', 'ON_ERROR_STOP=1'];
const cluster = ['-D', data, '-w'];

function run(tool, args, input) {
  const result = spawnSync(executable(tool), args, { env, encoding: 'utf8', input, windowsHide: true, timeout: 30000, maxBuffer: 8 * 1024 * 1024 });
  assert.equal(result.status, 0, `${tool} failed: ${String(result.stderr || result.error || '').replaceAll(password, '[redacted]')}`);
  return result.stdout.replaceAll('\r\n', '\n').trim();
}

const psql = (sql, args = []) => run('psql', [...psqlArgs, ...args], sql);
const value = sql => JSON.parse(psql(sql));
const id = n => `10000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const owner = id(1), stranger = id(2), book = id(10), edition = id(20), reading = id(30), bookmark = id(40), timed = id(50);
const claims = (user = owner) => `set local role authenticated; set local "request.jwt.claim.sub" = '${user}';`;
const save = (page, total) => `select public.save_reading_progress('${book}',${page},${total})`;
const finish = page => `select public.finish_nfc_reading_session('${timed}',${page},false)`;

function worker(name, statement, hold = false) {
  const child = spawn(executable('psql'), psqlArgs, { env: { ...env, PGAPPNAME: name }, windowsHide: true });
  let output = '', errors = '';
  const ready = new Promise((resolve, reject) => {
    child.stdout.setEncoding('utf8').on('data', chunk => {
      output += chunk;
      if (output.includes('phase_one_row_locked')) resolve();
    });
    child.stderr.setEncoding('utf8').on('data', chunk => { errors += chunk; });
    child.once('error', reject);
    child.once('exit', code => {
      if (hold && !output.includes('phase_one_row_locked')) reject(new Error(`${name} exited before acquiring locks (${code}): ${errors}`));
    });
  });
  const done = new Promise((resolve, reject) => {
    child.once('close', code => resolve({ code, output, errors }));
    child.once('error', reject);
  });
  const start = `begin; set local lock_timeout='15s'; set local statement_timeout='20s'; ${claims()} ${statement};\n`;
  if (hold) child.stdin.write(start + '\\echo phase_one_row_locked\n');
  else child.stdin.end(start + 'commit;\n');
  return { ready, done, release: () => child.stdin.end('commit;\n') };
}

async function requireBlocked(name, holderName) {
  for (let attempt = 0; attempt < 60; attempt++) {
    if (psql(`select 1 from pg_stat_activity waiting join pg_stat_activity holder
      on holder.pid=any(pg_blocking_pids(waiting.pid))
      where waiting.application_name='${name}' and holder.application_name='${holderName}';`) === '1') return;
    await delay(75);
  }
  assert.fail(`${name} never blocked on ${holderName}`);
}

function checkPermission(role, sql, message, user = owner) {
  const result = spawnSync(executable('psql'), psqlArgs, { env, encoding: 'utf8', windowsHide: true,
    input: `begin; set local role ${role}; set local "request.jwt.claim.sub" = '${user}'; ${sql}; rollback;\n` });
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, message);
}

let started = false;
try {
  const toc = run('pg_restore', ['--list', resolve(archive)]);
  assert.doesNotMatch(toc, /TABLE DATA|SEQUENCE SET|BLOB DATA/);
  await writeFile(passwordFile, `${password}\n`, { mode: 0o600 });
  try {
    run('initdb', ['-D', data, '-U', 'postgres', '--auth=scram-sha-256', '--pwfile', passwordFile, '--no-locale', '--encoding=UTF8']);
  } finally {
    await unlink(passwordFile);
  }
  run('pg_ctl', [...cluster, '-l', join(work, 'postgres.log'), '-o', `-h ${hostname} -p ${port}`, 'start']);
  started = true;
  psql(`
    create role anon; create role authenticated; create role service_role bypassrls; create role authenticator noinherit;
    create role supabase_admin; create role supabase_auth_admin; create role supabase_storage_admin;
    create role supabase_read_only_user; create role dashboard_user; create role supabase_replication_admin;
    create role supabase_etl_admin; create role supabase_functions_admin; create role pgbouncer;
    create schema auth; create schema private; create schema storage; create schema extensions;
    create extension pgcrypto schema extensions; create extension "uuid-ossp" schema extensions;
  `);
  const restore = ['--schema-only', '--no-owner', '--exit-on-error', ...connection];
  run('pg_restore', [...restore, '--schema=public', '--schema=private', '--schema=auth', '--schema=storage', resolve(archive)]);
  // Namespace-level ACL entries are outside pg_restore's --schema filter.
  const schemaAclFile = join(work, 'schema-acls.list');
  const namespaceAcls = toc.split(/\r?\n/).filter(line => / ACL - SCHEMA (public|private|auth|storage|extensions) /.test(line));
  assert.ok(namespaceAcls.length > 0);
  await writeFile(schemaAclFile, namespaceAcls.join('\n') + '\n');
  run('pg_restore', [...restore, '--use-list', schemaAclFile, resolve(archive)]);

  psql(`
    insert into auth.users(id) values ('${owner}'),('${stranger}');
    insert into private.app_state(owner_user_id) values ('${owner}');
    insert into public.books(id,title,cover_url_preferred,cover_source,cover_verified,cover_locked)
      values ('${book}','Phase 1 reading fixture','book-cover','owner photo',true,true),
        ('${id(11)}','Owned candidate A',null,null,false,false),('${id(12)}','Owned candidate B',null,null,false,false);
    insert into public.editions(id,book_id,page_count,cover_url,cover_source,cover_verified)
      values ('${edition}','${book}',432,'edition-cover','provider',false);
    insert into public.library_entries(user_id,book_id,overall_status,ownership_status,current_edition_id,current_page,total_pages)
      values ('${owner}','${book}','Currently Reading','Owned','${edition}',87,423),
        ('${owner}','${id(11)}','Owned - Unread','Owned',null,null,null),('${owner}','${id(12)}','Owned - Unread','Owned',null,null,null);
    insert into public.reading_sessions(id,user_id,book_id,edition_id,status,started_at,current_page,total_pages)
      values ('${reading}','${owner}','${book}','${edition}','Reading',now()-interval '1 day',87,423);
    insert into public.nfc_bookmarks(id,user_id,name,token_hash,token_hint)
      values ('${bookmark}','${owner}','Fixture bookmark',repeat('a',64),'fixture');
    insert into public.reading_time_sessions(id,user_id,bookmark_id,book_id,edition_id,reading_session_id,started_at,ended_at,start_page)
      values ('${timed}','${owner}','${bookmark}','${book}','${edition}','${reading}',now()-interval '15 minutes',now()-interval '5 minutes',87);
  `);
  const legacyView = "select pg_get_viewdef('public.v_library'::regclass,true);";
  const legacyRows = "select jsonb_agg(to_jsonb(v)-'reading_total_pages' order by id) from public.v_library v;";
  const viewAcl = "select relacl::text || reloptions::text from pg_class where oid='public.v_library'::regclass;";
  const routines = `select jsonb_object_agg(p.oid::regprocedure::text,jsonb_build_object(
      'acl',p.proacl::text,'config',p.proconfig,'definer',p.prosecdef,'volatility',p.provolatile,
      'body',md5(replace(pg_get_functiondef(p.oid),chr(13)||chr(10),chr(10)))))
    from pg_proc p where p.oid in ('private.next_read_candidates(uuid)'::regprocedure,
      'private.edit_next_read_queue(text,jsonb)'::regprocedure,
      'public.update_reading_progress(uuid,integer,text)'::regprocedure,
      'public.set_reading_page_count(uuid,integer,text)'::regprocedure,
      'public.edit_up_next(text,jsonb)'::regprocedure,'private.finish_nfc_reading_session(uuid,integer,boolean)'::regprocedure);`;
  const before = { view: psql(legacyView), acl: psql(viewAcl), rows: value(legacyRows), functions: value(routines) };
  const migrationPaths = [
    'supabase/migrations/20261129092003_phase1_up_next_intent_and_reorder.sql',
    'supabase/migrations/20261129092316_phase1_reading_progress_integrity.sql'
  ];
  if (releaseDirectory) {
    psql(`create schema supabase_migrations;
      create table supabase_migrations.schema_migrations(version text primary key, statements text[], name text,
        created_by text, idempotency_key text, rollback text[]);`);
    psql(await readFile(join(releaseDirectory,'apply.sql'),'utf8'), ['-f','-']);
    assert.equal(psql("select count(*) from supabase_migrations.schema_migrations where length(statements[1])>1000;"), '2');
  } else {
    psql((await Promise.all(migrationPaths.map(file => readFile(file, 'utf8')))).join('\n'), ['--single-transaction', '-f', '-']);
  }
  assert.equal(psql(legacyView).replace(/,\n\s+l\.total_pages AS reading_total_pages(?=\n)/, ''), before.view);
  assert.equal(psql(viewAcl), before.acl);
  assert.deepEqual(value(legacyRows), before.rows);
  const afterRoutines = value(routines);
  for (const [name, { body, ...attributes }] of Object.entries(before.functions)) {
    const { body: afterBody, ...afterAttributes } = afterRoutines[name];
    assert.deepEqual(afterAttributes, attributes, name);
    if (/^private\.(next_read_candidates|edit_next_read_queue)\(/.test(name)) assert.notEqual(afterBody, body);
    else assert.equal(afterBody, body);
  }

  assert.equal(psql("select prosecdef from pg_proc where oid='public.save_reading_progress(uuid,integer,integer)'::regprocedure;"), 'f');
  assert.equal(psql(`begin; ${claims()} select cover_url || ':' || reading_total_pages from public.v_library where id='${book}'; rollback;`), 'book-cover:423');
  assert.equal(psql(`begin; ${claims(stranger)} select count(*) from public.v_library; rollback;`), '0');
  checkPermission('anon', 'select id from public.v_library', /permission denied/);
  checkPermission('anon', save(100, 450), /permission denied/);
  checkPermission('service_role', save(100, 450), /permission denied/);
  checkPermission('authenticated', save(100, 450), /Not authorized/, stranger);
  checkPermission('anon', finish(100), /permission denied/);
  checkPermission('authenticated', finish(100), /Not authorized/, stranger);
  checkPermission('authenticated', `select private.next_read_candidates('${owner}')`, /permission denied/);

  // Shell generation 128 sends separate length/progress RPCs.
  assert.equal(psql(`begin; ${claims()}
    do $$ begin perform public.set_reading_page_count('${book}',440,'frontend'); end $$;
    select public.update_reading_progress('${book}',90,'frontend')->>'page';
    rollback;`), '90');
  const planner = value(`begin; ${claims()}
    do $$ begin perform public.refresh_up_next('phase_one_fixture',true); end $$;
    select jsonb_agg(queue_id order by position) from public.v_up_next;
    commit;`);
  assert.equal(planner.length, 2);
  // Generation 128 submits the full order without moved_queue_id.
  const legacyArgs = JSON.stringify({ expected_queue_ids: planner, queue_ids: [...planner].reverse() });
  const legacyOrder = value(`begin; ${claims()} select public.edit_up_next('reorder','${legacyArgs}'); rollback;`);
  assert.deepEqual(legacyOrder.map(row => [row.queue_id,row.source,row.locked]), [...planner].reverse().map(queueId => [queueId,'Manual',true]));
  const args = JSON.stringify({ expected_queue_ids: planner, queue_ids: [...planner].reverse(), moved_queue_id: planner[1] });
  const reordered = value(`begin; ${claims()} select public.edit_up_next('reorder','${args}'); commit;`);
  assert.deepEqual(reordered.map(row => [row.queue_id,row.source,row.locked]), [[planner[1], 'Manual', true], [planner[0], 'AI', false]]);
  assert.equal(psql("select algorithm_version from public.up_next_refreshes where reason='phase_one_fixture';"), 'context-v2.1');

  const normal = worker('phase1_normal_first', save(100, 450), true);
  await normal.ready;
  const staleNfc = worker('phase1_nfc_stale', finish(95));
  try { await requireBlocked('phase1_nfc_stale', 'phase1_normal_first'); } finally { normal.release(); }
  assert.equal((await normal.done).code, 0);
  const rejected = await staleNfc.done;
  assert.notEqual(rejected.code, 0);
  assert.match(rejected.errors, /Page cannot reverse session or canonical progress/);
  assert.equal(psql(`select progress_state from public.reading_time_sessions where id='${timed}';`), 'pending');

  const nfc = worker('phase1_nfc_first', finish(110), true);
  await nfc.ready;
  const duplicate = worker('phase1_nfc_duplicate', finish(110));
  const later = worker('phase1_normal_later', save(120, 460));
  try {
    await requireBlocked('phase1_nfc_duplicate', 'phase1_nfc_first');
    await requireBlocked('phase1_normal_later', 'phase1_nfc_first');
  } finally { nfc.release(); }
  for (const result of await Promise.all([nfc.done, duplicate.done, later.done])) assert.equal(result.code, 0, result.errors);
  assert.deepEqual(value(`select jsonb_agg(jsonb_build_array(page,total_pages_snapshot,source) order by id) from public.progress_logs;`),
    [[100,450,'frontend'], [110,450,'nfc'], [120,460,'frontend']]);
  assert.equal(psql(`select s.current_page,s.total_pages,l.current_page,l.total_pages,e.page_count,t.end_page,t.progress_state
    from public.reading_sessions s join public.library_entries l on l.book_id=s.book_id
    join public.editions e on e.id=s.edition_id join public.reading_time_sessions t on t.reading_session_id=s.id;`), '120|460|120|460|460|110|submitted');
  if (releaseDirectory) {
    const queueBefore = psql('select jsonb_agg(to_jsonb(q) order by position) from public.up_next_queue q;');
    psql(await readFile(join(releaseDirectory,'rollback-queue.sql'),'utf8'), ['-f','-']);
    assert.deepEqual(value(routines),before.functions);
    assert.equal(psql('select jsonb_agg(to_jsonb(q) order by position) from public.up_next_queue q;'),queueBefore);
    assert.equal(psql("select count(*) from supabase_migrations.schema_migrations where name='phase_one_queue_rollback';"),'1');
    assert.equal(psql(`begin; ${claims()} select public.save_reading_progress('${book}',121,460)->>'page'; rollback;`),'121');
  }
  console.log('Both migrations verified on restored PostgreSQL schema. View and grants preserved. Legacy frontend RPCs, queue mutation, role boundaries and concurrent reading/NFC cases passed.');
} finally {
  if (started) run('pg_ctl', [...cluster, '-m', 'fast', 'stop']);
}
