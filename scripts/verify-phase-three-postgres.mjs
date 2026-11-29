import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdir, mkdtemp, readFile, unlink, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

const [bin, archive, applyFile] = process.argv.slice(2);
assert.ok(bin && archive && applyFile, 'Usage: node scripts/verify-phase-three-postgres.mjs <PostgreSQL bin> <schema or full archive> <apply SQL>');
const executable = name => resolve(bin, name + (process.platform === 'win32' ? '.exe' : ''));
const root = resolve('output/phase3-release-private');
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
// Match the deployed PostgreSQL setting for representative query timings.
const env = { ...process.env, PGPASSWORD: password, PGSSLMODE: 'disable', PGOPTIONS: '-c jit=off' };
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

const schemaOnly = !run('pg_restore',['--list',resolve(archive)]).includes(' TABLE DATA ');
const schema = () => run('pg_dump',['--schema-only','--schema=public','--schema=private',...connection]);
const protectedTables = [
  'books','editions','book_cover_candidates','library_entries','reading_sessions','reading_time_sessions','progress_logs',
  'recommendations','reading_feedback','taste_profile','taste_evidence','collection_memberships','up_next_queue','reading_paths','reading_path_entries'
];
const protectedData = () => Object.fromEntries(protectedTables.map(name => {
  return [name,value(`select jsonb_build_object('count',count(*),'hash',md5(coalesce(string_agg(row::text,',' order by row::text),'')))
    from (select to_jsonb(t) ${name==='reading_paths' ? "- array['kind','topic_key','title','description','origin_reason','state','revision']" :
      name==='reading_path_entries' ? "- array['id','book_id']" : ''} as row from public.${name} t) rows;`)];
}));
const catalogue = () => value(`
  set search_path=pg_catalog;
  select jsonb_object_agg(k,v) from (
   select 'function '||n.nspname||'.'||p.proname||'('||pg_get_function_identity_arguments(p.oid)||')' k,
          jsonb_build_array(md5(pg_get_functiondef(p.oid)),p.proacl) v
   from pg_proc p join pg_namespace n on n.oid=p.pronamespace
   where n.nspname in ('public','private') and p.prokind in ('f','p')
   union all
   select 'view '||n.nspname||'.'||c.relname,jsonb_build_array(md5(pg_get_viewdef(c.oid,true)),c.relacl,c.reloptions)
   from pg_class c join pg_namespace n on n.oid=c.relnamespace where n.nspname in ('public','private') and c.relkind='v'
   union all
   select 'table privileges '||n.nspname||'.'||c.relname,jsonb_build_array(c.relacl,c.relrowsecurity,c.relforcerowsecurity)
   from pg_class c join pg_namespace n on n.oid=c.relnamespace where n.nspname in ('public','private') and c.relkind='r'
   union all
   select 'policy '||schemaname||'.'||tablename||'.'||policyname,jsonb_build_array(roles,cmd,qual,with_check)
   from pg_policies where schemaname in ('public','private')
  ) objects;
`);
const getOwner = () => psql('select owner_user_id from private.app_state where singleton');
const consent = (owner, body) => `begin; set local role authenticated; set local "request.jwt.claim.sub"='${owner}'; ${body}; rollback;`;
const claims = owner => `set local role authenticated; set local "request.jwt.claim.sub"='${owner}';`;
const quote = input => "'" + JSON.stringify(input).replaceAll("'", "''") + "'::jsonb";

function concurrent(name, sql, hold = false) {
  const child = spawn(executable('psql'), psqlArgs, { env: { ...env, PGAPPNAME: name }, windowsHide: true });
  let stdout = '', stderr = '';
  const start = performance.now();
  const done = new Promise((resolve, reject) => {
    child.once('error', reject);
    child.once('close', code => {
      if (code === 0) resolve({ stdout, elapsedMs:Math.round(performance.now()-start) });
      else reject(new Error(`${name} failed: ${stderr}`));
    });
  });
  const ready = new Promise((resolve, reject) => {
    child.stdout.on('data', chunk => {
      stdout += chunk;
      if (stdout.includes('transaction_held')) resolve();
    });
    if (hold) done.then(() => reject(new Error(`${name} exited before the hold`)), reject);
  });
  child.stderr.on('data', chunk => { stderr += chunk; });
  child.stdin.write(`begin; set local lock_timeout='8s'; set local statement_timeout='12s'; ${sql};\n`);
  const release = () => child.stdin.end('commit;\n');
  if (hold) child.stdin.write('\\echo transaction_held\n');
  else release();
  return { ready, done, release };
}

async function checkBlocking(waiter, holder) {
  for (let attempt = 0; attempt < 30; attempt++) {
    if (psql(`select exists(select 1 from pg_stat_activity w join pg_stat_activity h
      on h.pid=any(pg_blocking_pids(w.pid)) where w.application_name='${waiter}' and h.application_name='${holder}')`) === 't') return;
    await delay(40);
  }
  assert.fail(`${waiter} never blocked on ${holder}`);
}

async function checkConcurrency(owner) {
  const fixtureId = n => `10000000-0000-4000-8000-${String(n).padStart(12,'0')}`;
  const book = fixtureId(10), next = fixtureId(11), edition = fixtureId(20), reading = fixtureId(30);
  const bookmark = fixtureId(40), timed = fixtureId(50), recommendation = fixtureId(55);
  psql(`
    insert into public.books(id,title,fiction_nonfiction,primary_genre,themes_tags)
      values ('${book}','The Codex','Fiction','Adventure',array['Archaeological Exploration']),
             ('${next}','Riptide','Fiction','Adventure',array['Archaeological Exploration']);
    insert into public.editions(id,book_id,page_count) values ('${edition}','${book}',423);
    insert into public.library_entries(user_id,book_id,overall_status,ownership_status,current_edition_id,current_page,total_pages)
      values ('${owner}','${book}','Currently Reading','Owned','${edition}',87,423),
             ('${owner}','${next}','Owned - Unread','Owned',null,null,400);
    insert into public.reading_sessions(id,user_id,book_id,edition_id,status,started_at,current_page,total_pages)
      values ('${reading}','${owner}','${book}','${edition}','Reading',now()-interval '1 day',87,423);
    insert into public.nfc_bookmarks(id,user_id,name,token_hash,token_hint)
      values ('${bookmark}','${owner}','Fixture bookmark',repeat('a',64),'fixture');
    insert into public.reading_time_sessions(id,user_id,bookmark_id,book_id,edition_id,reading_session_id,started_at,ended_at,start_page)
      values ('${timed}','${owner}','${bookmark}','${book}','${edition}','${reading}',now()-interval '15 minutes',now()-interval '5 minutes',87);
    insert into public.recommendations(id,user_id,book_id,is_active,recommendation_status,match_score_10,why_recommended,date_recommended)
      values ('${recommendation}','${owner}','${next}',true,'New',7.9,'An expedition.',current_date);
  `);
  const topic = 'archaeological-exploration';
  const refs = ['one','two'].map(source => 'context:' + psql(`select private.record_up_next_context('${owner}','context:${source}',${quote({
    kind:'thematic_interest',topic_key:topic,stance:'seek',basis:'explicit',confidence:'High',evidence_strength:'Strong',
    summary:'I keep coming back to archaeological expeditions.',source_kind:'conversation',source_ref:'message:'+source,
    established_at:new Date(Date.now()-1000).toISOString()
  })})`));
  const pathSnapshot = value(`select private.thematic_path_snapshot('${topic}')`);
  const proposal = value(`select private.publish_thematic_path('${owner}','proposal:concurrent','${topic}',null,0,
    '${pathSnapshot.evidence_revision}',${quote({title:'Expeditions',description:'Fictional expedition fixture.',
      reason:'Two separate reader conversations.',evidence_refs:refs,
      entries:[book,next].map(book_id=>({book_id,reasoning:'A canonical expedition.',evidence_refs:refs}))
    })})`);
  assert.equal(proposal.status,'proposed');
  const accept = `select public.change_thematic_path('${proposal.path_id}',0,'accept','${proposal.proposal_id}')`;
  assert.equal(value(consent(owner,accept)).path.state,'accepted');
  psql(`begin; ${claims(owner)} ${accept}; commit;`);
  psql(`select private.request_recommendation_review('${owner}','${recommendation}',true,false)`);
  const item = value(`select private.claim_recommendation_work('${owner}',1)`).items[0];
  const assessment = quote({
    ...(item.compatibility && {compatibility:{score:8.7,confidence:'High',reason:'An expedition fits the theme.',evidence_refs:[]}}),
    ...(item.relevance && {relevance:{score:null,reason:null,evidence_refs:[]}}),
    themes:['Archaeological Exploration']
  });
  const publish = `select private.publish_recommendation_assessment('${owner}','${recommendation}','publish:concurrent',
    ${item.version},'${item.lease_token}','${item.input_fingerprint}',${assessment})`;
  const queueProposal = snapshot => `select private.publish_librarian_up_next('${owner}','queue:concurrent',
    '${snapshot.revision}','${snapshot.expires_at}',${quote([{book_id:next,reason:'An expedition follows the current theme.',
      confidence:'High',evidence_refs:[refs[0]]}])})`;
  const planner = () => value('select private.librarian_up_next_snapshot()');
  const before = planner();
  const publication = concurrent('assessment_holder',publish,true);
  const approval = concurrent('path_holder',`${claims(owner)}
    select public.change_thematic_path('${proposal.path_id}',1,'edit',null,'{"title":"Field expeditions"}')`,true);
  let replay, stale, nfc, queueBusyMs;
  try {
    await Promise.all([publication.ready, approval.ready]);
    replay = concurrent('assessment_retry',publish);
    stale = concurrent('path_retry',`${claims(owner)} select public.change_thematic_path('${proposal.path_id}',1,'archive')`);
    await Promise.all([checkBlocking('assessment_retry','assessment_holder'),checkBlocking('path_retry','path_holder')]);
    const timer = performance.now();
    assert.equal(value(queueProposal(before)).status,'busy');
    queueBusyMs = Math.round(performance.now()-timer);
    nfc = await concurrent('normal_nfc',`${claims(owner)} select public.finish_nfc_reading_session('${timed}',93,false)`).done;
    assert.equal(value(`select current_page from public.reading_sessions where id='${reading}'`),93);
  } finally {
    publication.release();
    approval.release();
    await Promise.allSettled([publication.done,approval.done,replay?.done,stale?.done]);
  }
  assert.match((await publication.done).stdout,/"status": "published"/);
  assert.match((await replay.done).stdout,/"status": "duplicate"/);
  assert.match((await stale.done).stdout,/"status": "stale"/);
  assert.equal(value(consent(owner,`select public.read_thematic_paths('${proposal.path_id}')`)).title,'Field expeditions');
  const refreshed = planner();
  assert.notEqual(before.revision,refreshed.revision);
  assert.equal(value(queueProposal(before)).status,'stale');
  assert.equal(value(queueProposal(refreshed)).status,'published');
  assert.equal(value(queueProposal(refreshed)).status,'duplicate');
  assert.equal(value(`select private.claim_recommendation_work('${owner}',8)`).items.length,0);
  return {queueBusyMs,nfcMs:nfc.elapsedMs,assessmentRetryMs:(await replay.done).elapsedMs,pathRetryMs:(await stale.done).elapsedMs};
}
const measure = (owner, sql, {authenticated = false, mutates = false} = {}) => {
  const explain = `explain (analyze,format json,summary on,timing off) ${sql};`;
  const trials = Array.from({length:7}, () => {
    const input = authenticated ? consent(owner,explain) : mutates ? `begin; ${explain} rollback;` : explain;
    const plan = value(input)[0];
    return plan['Execution Time'];
  }).sort((a,b)=>a-b);
  return {median_ms:trials[3], max_ms:trials[6]};
};

let started = false;
try {
  const toc = run('pg_restore', ['--list', resolve(archive)]);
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
    create schema auth; create schema private; create schema storage; create schema extensions; create schema supabase_migrations;
    create extension pgcrypto schema extensions; create extension "uuid-ossp" schema extensions;
  `);
  const restore = ['--no-owner', '--exit-on-error', ...connection];
  const schemas = ['public','private','auth','storage','supabase_migrations'];
  run('pg_restore', [...restore, ...schemas.map(name=>'--schema='+name), resolve(archive)]);
  const schemaAclFile = join(work, 'schema-acls.list');
  const namespaceAcls = toc.split(/\r?\n/).filter(line => / ACL - SCHEMA (public|private|auth|storage|extensions) /.test(line));
  await writeFile(schemaAclFile, namespaceAcls.join('\n') + '\n');
  run('pg_restore', [...restore, '--use-list', schemaAclFile, resolve(archive)]);
  const legacy = catalogue();
  const verify = () => psql('', ['-f', 'supabase/operations/verify-phase-three.sql']);
  verify();
  const fixtureOwner = '10000000-0000-4000-8000-000000000001';
  const foreign = '10000000-0000-4000-8000-000000000002';
  if(schemaOnly) psql(`insert into auth.users(id) values ('${fixtureOwner}'); insert into private.app_state(owner_user_id) values ('${fixtureOwner}');
    insert into supabase_migrations.schema_migrations(version,name) values
     ('20261129092003','phase1_up_next_intent_and_reorder'),('20261129092316','phase1_reading_progress_integrity');`);
  psql(`insert into auth.users(id) values ('${foreign}')`);
  const owner = getOwner();
  const fixtureCollection = () => `select public.save_reading_path((select collection_key from public.collection_memberships order by collection_key,work_key limit 1),
    (select jsonb_build_array(jsonb_build_object('work_key',work_key,'selection','optional')) from public.collection_memberships order by collection_key,work_key limit 1));`;
  if (!schemaOnly) {
    const sourcePath = psql(consent(owner,fixtureCollection().replace(');',')::text;')));
    assert.match(sourcePath,/^[0-9a-f-]{36}$/);
    // Real backup has no saved rows. Seed just one legacy membership through the original API before applying.
    psql(consent(owner,fixtureCollection()).replace('rollback;','commit;'));
  }
  const original = protectedData();
  await writeFile(join(work,'before.sql'),schema());
  let before;
  if (!schemaOnly) before = {
    recommendation_shelf: measure(owner,'select * from public.v_ai_recommendations',{authenticated:true}),
    candidates: measure(owner,`select private.next_read_candidates('${owner}')`),
    collection_rows: measure(owner,'select * from public.collection_memberships',{authenticated:true}),
    deterministic_refresh: measure(owner,"select public.refresh_up_next('library_snapshot',true)",{authenticated:true})
  };
  const apply = await readFile(resolve(applyFile),'utf8');
  assert.match(apply, /commit;\s*$/);
  psql(apply.replace(/commit;\s*$/, 'rollback;'), ['-f','-']);
  assert.equal(psql("select to_regclass('public.recommendation_assessments') is null"), 't');
  assert.equal(psql("select count(*) from supabase_migrations.schema_migrations where version >= '20261129133020'"), '0');
  const start = performance.now();
  psql(apply,['-f','-']);
  const applyMs = Math.round(performance.now()-start);
  verify();
  assert.deepEqual(protectedData(),original);
  assert.equal(psql("select count(*) from supabase_migrations.schema_migrations where version >= '20261129133020'"), '5');
  assert.match(spawnSync(executable('psql'),[...psqlArgs,'-f',resolve(applyFile)],{env,encoding:'utf8',windowsHide:true}).stderr,/requires the reviewed/);
  const after = catalogue();
  assert.deepEqual(Object.keys(legacy).filter(k=>JSON.stringify(legacy[k])!==JSON.stringify(after[k])).sort(),[
    'function private.next_read_candidates(u uuid)','function private.refresh_next_read(u uuid, why text, force_refresh boolean)',
    'function public.edit_up_next(p_action text, p_args jsonb)','policy public.reading_path_entries.owner_reading_path_entries',
    'policy public.reading_paths.owner_reading_paths','view public.v_ai_recommendations'
  ]);
  await writeFile(join(work,'after.sql'),schema());
  const ready = value(`select private.recommendation_work_status('${owner}');`);
  assert.equal(ready.pending,0);
  assert.equal(ready.leased,0);
  const guards = value(`select jsonb_build_object(
    'baseline_matches', (select count(*)=(select count(*) from public.recommendations) from public.recommendation_assessments where publisher='legacy_observed'),
    'no_foreign_reads', (select count(*) from public.recommendation_assessments where user_id='${foreign}')=0,
    'no_anon_connector',(select bool_and(not has_function_privilege('anon',oid,'execute')) from pg_proc where pronamespace='private'::regnamespace and proname in
      ('publish_librarian_up_next','claim_recommendation_work','publish_recommendation_assessment','publish_thematic_path')),
    'no_browser_connector',(select bool_and(not has_function_privilege('authenticated',oid,'execute')) from pg_proc where pronamespace='private'::regnamespace and proname in
      ('publish_librarian_up_next','claim_recommendation_work','publish_recommendation_assessment','publish_thematic_path')),
    'no_service_connector',(select bool_and(not has_function_privilege('service_role',oid,'execute')) from pg_proc where pronamespace='private'::regnamespace and proname in
      ('publish_librarian_up_next','claim_recommendation_work','publish_recommendation_assessment','publish_thematic_path'))
  );`);
  assert.ok(Object.values(guards).every(Boolean),JSON.stringify(guards));
  assert.equal(psql(consent(foreign,'select count(*) from public.recommendation_assessments')), '0');
  const negative = sql => spawnSync(executable('psql'),psqlArgs,{env,input:sql,encoding:'utf8',windowsHide:true});
  assert.match(negative(`select private.recommendation_work_status('${foreign}');`).stderr,/owner mismatch/i);
  assert.match(negative(consent(owner,`select private.recommendation_work_status('${owner}')`)).stderr,/permission denied/i);
  if (!schemaOnly) {
    const tot = psql(consent(owner,"select count(*) from public.reading_path_entries where selection='optional'"));
    assert.equal(tot,'1');
    assert.equal(psql(consent(foreign,'select count(*) from public.reading_path_entries')),'0');
    assert.match(psql(consent(owner,fixtureCollection())),/^[0-9a-f-]{36}$/);
    assert.notEqual(psql(consent(owner,"select count(*) from public.v_library where reading_total_pages is not null")),'0');
    psql(consent(owner,"select public.refresh_up_next('library_snapshot',true); select count(*) from public.v_up_next"));
    const order = value("select jsonb_agg(id order by position) from public.up_next_queue");
    const moved = [order[1],order[0],...order.slice(2)];
    psql(consent(owner,`select public.edit_up_next('reorder','${JSON.stringify({
      expected_queue_ids:order,queue_ids:moved,moved_queue_id:order[0]
    })}'::jsonb)`));
    const current = value(`select to_jsonb(s) from (select book_id,current_page,total_pages
      from public.reading_sessions where status='Reading' order by started_at desc limit 1) s`);
    assert.ok(current.current_page > 0 && current.total_pages >= current.current_page);
    psql(consent(owner,`select public.save_reading_progress('${current.book_id}',${current.current_page},${current.total_pages})`));
  }
  const counters = Object.fromEntries(Object.entries(original).map(([name,{count}])=>[name,count]));
  const afterPerf = schemaOnly ? null : {
    recommendation_shelf: measure(owner,'select * from public.v_ai_recommendations',{authenticated:true}),
    candidates: measure(owner,`select private.next_read_candidates('${owner}')`),
    collection_rows: measure(owner,'select * from public.collection_memberships',{authenticated:true}),
    deterministic_refresh: measure(owner,"select public.refresh_up_next('library_snapshot',true)",{authenticated:true}),
    up_next_snapshot: measure(owner,'select private.librarian_up_next_snapshot()'),
    up_next_context: measure(owner,`select private.up_next_context('${owner}',clock_timestamp())`),
    recommendation_status: measure(owner,`select private.recommendation_work_status('${owner}')`),
    idle_claim: measure(owner,`select private.claim_recommendation_work('${owner}',4)`,{mutates:true}),
    thematic_overview: measure(owner,"select private.thematic_path_snapshot('archaeological-exploration')"),
    collection_path_read: measure(owner,"select * from public.reading_path_entries",{authenticated:true})
  };
  if (!schemaOnly) {
    psql(`select private.request_recommendation_review('${owner}', id, true, true)
      from (select id from public.recommendations where is_active and recommendation_status<>'Dismissed'
            order by display_rank nulls last,id limit 8) chosen`);
    afterPerf.claim_eight = measure(owner,`select private.claim_recommendation_work('${owner}',8)`,{mutates:true});
    const batch = value(`select private.claim_recommendation_work('${owner}',8)`);
    afterPerf.claimed = batch.items.length;
    assert.ok(batch.items.length>0 && batch.items.length<=8);
    assert.equal(new Set(batch.items.map(i=>i.recommendation_id)).size,batch.items.length);
    assert.equal(value(`select private.claim_recommendation_work('${owner}',8)`).items.length,0);
    const item = batch.items[0];
    const output = quote({
      ...(item.compatibility && {compatibility:{score:null,confidence:null,reason:null,evidence_refs:[]}}),
      ...(item.relevance && {relevance:{score:null,reason:null,evidence_refs:[]}}),
      themes:[]
    });
    const publication = `select private.publish_recommendation_assessment('${owner}','${item.recommendation_id}','release:measurement',
      ${item.version},'${item.lease_token}','${item.input_fingerprint}',${output})`;
    afterPerf.publish_assessment = measure(owner,publication,{mutates:true});
    const receipt = value(publication);
    assert.equal(receipt.status,'published');
    assert.deepEqual(value(publication),{status:'duplicate',assessment_id:receipt.assessment_id});
  }
  const concurrency = schemaOnly ? await checkConcurrency(owner) : null;
  console.log(JSON.stringify({schemaOnly,applyMs,counters,ready,guards,before,afterPerf,concurrency},null,2));
} finally {
  if (started) run('pg_ctl',[...cluster,'-m','fast','stop']);
}
