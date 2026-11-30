import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { appendFile, mkdir, mkdtemp, readFile, realpath, unlink, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

const [bin, archive, applyFile, jwtFixture, previousApplyFile] = process.argv.slice(2);
assert.ok(bin && archive && applyFile && jwtFixture && previousApplyFile,
  'Usage: node scripts/verify-phase-three-postgres.mjs <PostgreSQL bin> <archive> <apply SQL> <JWT fixture library> <previous approved apply SQL|--phase3e>');
const phase3e = previousApplyFile === '--phase3e';
const fixtureLibrary = (await realpath(jwtFixture)).replaceAll('\\','/');
assert.ok(!/['\r\n,]/.test(fixtureLibrary), 'Use a fixture library path without configuration delimiters');
const executable = name => resolve(bin, name + (process.platform === 'win32' ? '.exe' : ''));
const root = resolve(phase3e ? 'output/phase3e-rehearsal' : 'output/phase3-release-private');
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
const connection = ['-h', hostname, '-p', port, '-d', 'postgres'];
const login = (user = 'postgres') => [...connection, '-U', user];
const psqlArgs = user => [...login(user), '-X', '-q', '-t', '-A', '-v', 'ON_ERROR_STOP=1'];
const cluster = ['-D', data, '-w'];

function run(tool, args, input) {
  const result = spawnSync(executable(tool), args, { env, encoding: 'utf8', input, windowsHide: true,
    timeout: tool === 'initdb' ? 90000 : 30000, maxBuffer: 8 * 1024 * 1024 });
  assert.equal(result.status, 0, `${tool} failed: ${String(result.stderr || result.error || '').replaceAll(password, '[redacted]')}`);
  return result.stdout.replaceAll('\r\n', '\n').trim();
}

const psql = (sql, args = [], user) => run('psql', [...psqlArgs(user), ...args], sql);
const value = (sql, user) => JSON.parse(psql(sql, [], user));
const attemptSql = (sql,user) => spawnSync(executable('psql'),psqlArgs(user),{env,input:sql,encoding:'utf8',windowsHide:true});
const migrate = sql => psql(sql,['-f','-'],'phase_three_deployer');

const schemaOnly = !run('pg_restore',['--list',resolve(archive)]).includes(' TABLE DATA ');
const schema = () => run('pg_dump',['--schema-only','--schema=public','--schema=private',...login()]);
const protectedTables = [
  'books','editions','book_cover_candidates','library_entries','reading_sessions','reading_time_sessions','progress_logs',
  'recommendations','reading_feedback','taste_profile','taste_evidence','collection_memberships','up_next_queue',
  'up_next_refreshes','up_next_planner_state','up_next_exclusions','next_read_intents','next_read_transitions',
  'nfc_bookmarks','library_events','reading_paths','reading_path_entries'
];
const addedColumns = {
  reading_paths:['kind','topic_key','title','description','origin_reason','state','revision'],
  reading_path_entries:['id','book_id'],
  up_next_refreshes:['librarian_request_key','librarian_proposal'],
  up_next_planner_state:['librarian_refresh_id']
};
const protectedData = () => Object.fromEntries(protectedTables.map(name => {
  const columns = addedColumns[name];
  const ignore = columns ? `- array[${columns.map(column=>`'${column}'`).join(',')}]` : '';
  return [name,value(`select jsonb_build_object('count',count(*),'hash',md5(coalesce(string_agg(row::text,',' order by row::text),'')))
    from (select to_jsonb(t) ${ignore} as row from public.${name} t) rows;`)];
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
const quote = input => "'" + JSON.stringify(input).replaceAll("'", "''") + "'::jsonb";
// Only this loopback fixture's gateway login can set the test claims. It then
// switches to the same low-privilege role the application uses via PostgREST.
const claims = user => `set local "request.jwt.claims"='${JSON.stringify({sub:user,role:'authenticated'})}'; set local role authenticated;`;
const browserTransaction = (user,body,finish='rollback') => `begin; ${claims(user)} ${body}; ${finish};`;
const browser = (user,body,finish) => psql(browserTransaction(user,body,finish),[],'authenticator');
const browserValue = (user,body,finish) => JSON.parse(browser(user,body,finish));

function concurrent(name, sql, { hold = false, user } = {}) {
  const child = spawn(executable('psql'), psqlArgs(user), { env: { ...env, PGAPPNAME: name }, windowsHide: true });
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
      on h.pid=any(pg_blocking_pids(w.pid)) where w.application_name='${waiter}' and h.application_name='${holder}')`,[],'phase_three_bootstrap') === 't') return;
    await delay(40);
  }
  assert.fail(`${waiter} never blocked on ${holder}`);
}

function checkCaptureBoundaries(owner,foreign,reading,next) {
  const evidence = quote({kind:'appetite',topic_key:'field-reportage',stance:'seek',basis:'explicit',confidence:'High',
    evidence_strength:'Strong',summary:'I want to read more field reportage this fortnight.',source_kind:'conversation',
    source_ref:'message:hosted-auth-fixture',established_at:new Date(Date.now()-1000).toISOString()});
  const contextKey = "'context:hosted-auth'";
  const contextCall = `select public.record_librarian_context(${contextKey},${evidence})`;
  const connectorContext = (user = owner, key = contextKey) => `select private.record_up_next_context('${user}',${key},${evidence})`;
  const evidenceId = browser(owner,contextCall,'commit');
  assert.equal(psql(connectorContext()),evidenceId);
  assert.equal(browser(owner,`select expires_at-established_at=interval '336 hours'
    from public.v_current_librarian_context where id='${evidenceId}'`),'t');

  const assertDenied = (sql, pattern, user) => {
    const result = attemptSql('\\set VERBOSITY verbose\n'+sql,user);
    assert.notEqual(result.status,0);
    assert.match(result.stderr,pattern);
  };
  const intent = quote({desired_book_ids:[next],confidence:'High',source:'user'});
  const connectorIntent = (user = owner) => `select private.record_up_next_intent('${user}','${reading}','hosted-intent',${intent})`;
  const browserIntent = `select public.save_next_read_intent('${reading}',${intent},'hosted-intent')`;
  const established = value(connectorIntent());
  assert.equal(established.state,'active');
  assert.equal(established.duplicate,false);
  assert.deepEqual(browserValue(owner,browserIntent),{intent_id:established.intent_id,state:'active',duplicate:true});
  assert.deepEqual(value(`begin; set local "request.jwt.claims"='{"role":"service_role"}';
    set local role service_role; ${browserIntent}; rollback;`,'authenticator'),
  {intent_id:established.intent_id,state:'active',duplicate:true});
  assert.equal(psql(`select status from public.next_read_transitions where session_id='${reading}'`),'captured');
  browserValue(owner,`select public.save_next_read_intent('${reading}',${quote({deferred_book_ids:[next]})},'hosted-replacement')`,'commit');
  assert.deepEqual(value(connectorIntent()),{intent_id:established.intent_id,state:'expired',duplicate:true});

  for (const sql of [contextCall,browserIntent]) {
    assertDenied(browserTransaction(foreign,sql),/42501: Not authorized/,'authenticator');
    assertDenied(`set role anon; ${sql};`,/42501: permission denied/,'authenticator');
  }
  for (const sql of [connectorContext(),connectorIntent(),
    `select private.append_librarian_context('${owner}',${contextKey},${evidence})`,
    `select private.record_librarian_context_for_owner('${owner}',${contextKey},${evidence})`,
    `select private.next_read_dispatch_for_owner('${owner}','save','${reading}',${intent},'hosted-intent')`
  ]) {
    assertDenied(browserTransaction(owner,sql),/42501: permission denied/,'authenticator');
    assertDenied(`set role service_role; ${sql};`,/42501: permission denied/,'authenticator');
  }
  for (const sql of [connectorContext(foreign),connectorIntent(foreign)])
    assertDenied(sql,/42501: Reading Room owner mismatch/);
  for (const sql of [connectorContext(),connectorIntent()])
    assertDenied(`set role postgres; ${sql};`,/42501: Trusted Librarian connector required/,'phase_three_deployer');

  const identity = `select jsonb_build_array(current_user,session_user,auth.uid(),
    current_setting('request.jwt.claim.sub'),current_setting('request.jwt.claims'))`;
  assert.deepEqual(psql(`begin; ${identity}; ${connectorContext(owner,"'context:identity'")}; ${connectorIntent()}; ${identity}; rollback;`)
    .split('\n').filter(line=>line.startsWith('[')).map(JSON.parse),
    Array(2).fill(['postgres','postgres',null,'','']));
  assert.deepEqual(browserValue(owner,identity),['authenticated','authenticator',owner,'',JSON.stringify({sub:owner,role:'authenticated'})]);
  return {browser:true,connector:true,crossRouteReplays:true,denials:true,claimsUnchanged:true};
}

async function checkConcurrency(owner,foreign) {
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
  assert.equal(browserValue(owner,accept,'commit').path.state,'accepted');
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
  const publication = concurrent('assessment_holder',publish,{hold:true});
  const approval = concurrent('path_holder',`${claims(owner)}
    select public.change_thematic_path('${proposal.path_id}',1,'edit',null,'{"title":"Field expeditions"}')`,{hold:true,user:'authenticator'});
  let replay, stale, nfc, queueBusyMs;
  try {
    await Promise.all([publication.ready, approval.ready]);
    replay = concurrent('assessment_retry',publish);
    stale = concurrent('path_retry',`${claims(owner)} select public.change_thematic_path('${proposal.path_id}',1,'archive')`,{user:'authenticator'});
    await Promise.all([checkBlocking('assessment_retry','assessment_holder'),checkBlocking('path_retry','path_holder')]);
    const timer = performance.now();
    assert.equal(value(queueProposal(before)).status,'busy');
    queueBusyMs = Math.round(performance.now()-timer);
    nfc = await concurrent('normal_nfc',`${claims(owner)} select public.finish_nfc_reading_session('${timed}',93,false)`,{user:'authenticator'}).done;
    assert.equal(value(`select current_page from public.reading_sessions where id='${reading}'`),93);
  } finally {
    publication.release();
    approval.release();
    await Promise.allSettled([publication.done,approval.done,replay?.done,stale?.done]);
  }
  assert.match((await publication.done).stdout,/"status": "published"/);
  assert.match((await replay.done).stdout,/"status": "duplicate"/);
  assert.match((await stale.done).stdout,/"status": "stale"/);
  assert.equal(browserValue(owner,`select public.read_thematic_paths('${proposal.path_id}')`).title,'Field expeditions');
  const refreshed = planner();
  assert.notEqual(before.revision,refreshed.revision);
  assert.equal(value(queueProposal(before)).status,'stale');
  assert.equal(value(queueProposal(refreshed)).status,'published');
  assert.equal(value(queueProposal(refreshed)).status,'duplicate');
  assert.equal(value(`select private.claim_recommendation_work('${owner}',8)`).items.length,0);
  const captureAuthorization = checkCaptureBoundaries(owner,foreign,reading,next);
  return {queueBusyMs,nfcMs:nfc.elapsedMs,assessmentRetryMs:(await replay.done).elapsedMs,pathRetryMs:(await stale.done).elapsedMs,captureAuthorization};
}
const measure = (owner, sql, {authenticated = false, mutates = false} = {}) => {
  const explain = `explain (analyze,format json,summary on,timing off) ${sql};`;
  const trials = Array.from({length:7}, () => {
    const plan = (authenticated ? browserValue(owner,explain)
      : value(mutates ? `begin; ${explain} rollback;` : explain))[0];
    return plan['Execution Time'];
  }).sort((a,b)=>a-b);
  return {median_ms:trials[3], max_ms:trials[6]};
};

let started = false;
try {
  const toc = run('pg_restore', ['--list', resolve(archive)]);
  await writeFile(passwordFile, `${password}\n`, { mode: 0o600 });
  try {
    run('initdb', ['-D', data, '-U', 'phase_three_bootstrap', '--auth=scram-sha-256', '--pwfile', passwordFile, '--no-locale', '--encoding=UTF8']);
  } finally {
    await unlink(passwordFile);
  }
  await appendFile(join(data,'postgresql.conf'),`\nshared_preload_libraries = '${fixtureLibrary}'\n`);
  run('pg_ctl', [...cluster, '-l', join(work, 'postgres.log'), '-o', `-h ${hostname} -p ${port}`, 'start']);
  started = true;
  psql(`
    create role postgres login nosuperuser bypassrls createdb createrole password '${password}';
    alter database postgres owner to postgres;
    create role anon; create role authenticated; create role service_role bypassrls;
    create role authenticator login noinherit password '${password}';
    create role phase_three_deployer login noinherit password '${password}';
    grant authenticated,anon,service_role to authenticator;
    grant postgres to phase_three_deployer;
    grant set on parameter "request.jwt.claim.sub", "request.jwt.claims" to authenticator;
    create role supabase_admin; create role supabase_auth_admin; create role supabase_storage_admin;
    create role supabase_read_only_user; create role dashboard_user; create role supabase_replication_admin;
    create role supabase_etl_admin; create role supabase_functions_admin; create role pgbouncer;
    create schema auth authorization postgres; create schema private authorization postgres;
    create schema storage authorization postgres; create schema extensions authorization postgres;
    create schema supabase_migrations authorization postgres;
    create extension pgcrypto schema extensions; create extension "uuid-ossp" schema extensions;
  `,[],'phase_three_bootstrap');
  const restore = ['--no-owner', '--exit-on-error', ...login()];
  const schemas = ['public','private','auth','storage','supabase_migrations'];
  const tocLines = toc.split(/\r?\n/);
  const restoreToc = join(work,'restore.list');
  await writeFile(restoreToc,tocLines.filter(line=>!line.includes(' DEFAULT ACL ')).join('\n')+'\n');
  run('pg_restore', [...restore, '--use-list', restoreToc, ...schemas.map(name=>'--schema='+name), resolve(archive)]);
  // Managed default privileges belong to different roles. Provision them as
  // part of the local restore, before executing any app migration.
  const defaultAclFile = join(work,'default-acls.list');
  const defaultAcls = tocLines.filter(line=>/ DEFAULT ACL (public|private|auth|storage|supabase_migrations) /.test(line));
  await writeFile(defaultAclFile,defaultAcls.join('\n')+'\n');
  run('pg_restore',['--no-owner','--exit-on-error',...login('phase_three_bootstrap'),'--use-list',defaultAclFile,resolve(archive)]);
  const schemaAclFile = join(work, 'schema-acls.list');
  const namespaceAcls = tocLines.filter(line => / ACL - SCHEMA (public|private|auth|storage|extensions) /.test(line));
  await writeFile(schemaAclFile, namespaceAcls.join('\n') + '\n');
  run('pg_restore', [...restore, '--use-list', schemaAclFile, resolve(archive)]);
  // The migration and runtime logins have the hosted application owner's role
  // attributes and GUC limits. Only the local test cluster uses the bootstrap role.
  const restrictedRole = `select jsonb_build_object(
    'executor',current_user,'login',session_user,'superuser',r.rolsuper,'bypass_rls',r.rolbypassrls,
    'may_set_subject',has_parameter_privilege(current_user,'request.jwt.claim.sub','SET'),
    'may_set_claims',has_parameter_privilege(current_user,'request.jwt.claims','SET'))
    from pg_roles r where rolname=current_user;`;
  const restrictions = {executor:'postgres',superuser:false,bypass_rls:true,may_set_subject:false,may_set_claims:false};
  assert.deepEqual(value(restrictedRole),{...restrictions,login:'postgres'});
  assert.deepEqual(value('set role postgres; '+restrictedRole,'phase_three_deployer'),
    {...restrictions,login:'phase_three_deployer'});
  for (const parameter of ['request.jwt.claim.sub','request.jwt.claims']) {
    const denial = attemptSql(`set "${parameter}"='';`);
    assert.notEqual(denial.status,0);
    assert.match(denial.stderr,/permission denied to set parameter/);
  }
  if (phase3e) {
    assert.equal(schemaOnly,true,'Phase 3E rehearsal expects a fresh schema-only export');
    const owner = '10000000-0000-4000-8000-000000000001';
    const stranger = '10000000-0000-4000-8000-000000000002';
    psql(`insert into auth.users(id) values ('${owner}'),('${stranger}');
      insert into private.app_state(owner_user_id) values ('${owner}');`);
    const originals = protectedData();
    const migration = await readFile(resolve(applyFile),'utf8');
    assert.doesNotMatch(migration,/request\.jwt\.claim(?:s|\.sub)/i);
    const runMigration = ending => migrate('set role postgres; begin;\n'+migration+'\n'+ending+';');
    runMigration('rollback');
    assert.equal(psql("select to_regclass('private.librarian_discovery_work') is null"),'t');
    const start = performance.now();
    runMigration('commit');
    const applyMs = Math.round(performance.now()-start);
    assert.deepEqual(protectedData(), originals);
    const quiet = value('select private.librarian_discovery_status()');
    assert.equal(quiet.pending,0);
    assert.equal(quiet.owner_id,owner);
    assert.equal(browser(owner,'select public.read_thematic_paths()'),'[]');
    assert.match(attemptSql(browserTransaction(stranger,'select public.read_thematic_paths()'),'authenticator').stderr,/not authorized/i);
    assert.match(attemptSql(browserTransaction(owner,'select private.librarian_discovery_status()'),'authenticator').stderr,/permission denied/i);
    assert.match(attemptSql("select private.claim_librarian_discovery('"+stranger+"',2,false)").stderr,/owner mismatch/i);
    const grants = value(`select jsonb_build_object(
      'private_endpoints',(select count(*) from pg_proc where pronamespace='private'::regnamespace and proname in
        ('claim_librarian_discovery','publish_librarian_discovery','retry_librarian_discovery','lookup_librarian_discoveries',
         'reorder_librarian_journey','publish_reading_order_dependency')),
      'leaked_endpoints',(select count(*) from pg_proc p cross join (values('anon'),('authenticated'),('service_role')) role(name)
        where p.pronamespace='private'::regnamespace and p.proname in
        ('claim_librarian_discovery','publish_librarian_discovery','retry_librarian_discovery','lookup_librarian_discoveries',
         'reorder_librarian_journey','publish_reading_order_dependency')
        and has_function_privilege(role.name,p.oid,'execute')),
      'missing_rls',(select count(*) from pg_class where relnamespace='private'::regnamespace
        and relname in ('librarian_discovery_work','librarian_discovery_receipts','librarian_discovery_identifiers',
                        'reading_order_dependencies','reading_order_overrides') and not relrowsecurity));`);
    assert.deepEqual(grants,{private_endpoints:6,leaked_endpoints:0,missing_rls:0});
    const pathId = psql(`insert into public.reading_paths(user_id,kind,topic_key,title,description,origin_reason,state,current_focus)
      values('${owner}','thematic','expedition-science','Expedition science','An isolated reading journey.',
        'A controlled fixture for query measurement.','accepted',true) returning id`);
    psql(`insert into public.books(title,fiction_nonfiction)
        select 'Rehearsal book '||n,'Nonfiction' from generate_series(1,40) n;
      insert into public.reading_path_entries(path_id,user_id,book_id,position,selection,reasoning)
        select '${pathId}','${owner}',id,row_number() over(order by title),'recommended','Controlled fixture'
          from public.books order by title;
      insert into public.library_entries(user_id,book_id,overall_status,ownership_status,total_pages)
        select '${owner}',e.book_id,case when e.position<=12 then 'Read' when e.position=13 then 'Currently Reading'
          else 'Owned - Unread' end,'Owned',350 from public.reading_path_entries e where e.path_id='${pathId}';
      insert into public.reading_sessions(user_id,book_id,status,started_at,current_page,total_pages)
        select '${owner}',e.book_id,'Reading',now(),62,350 from public.reading_path_entries e
        where e.path_id='${pathId}' and e.position=13;`);
    const baseline = browserValue(owner,`select private.read_thematic_paths(null::uuid)`);
    assert.equal(baseline[0].timeline.entries.length,25);
    assert.equal(baseline[0].timeline.entries.find(entry=>entry.book.reading_state==='current').book.current_page,62);
    const timing = {
      home_projection:measure(owner,'select public.read_thematic_paths()',{authenticated:true}),
      summary_without_timeline:measure(owner,`select private.thematic_path_card('${owner}',p,false)
        from public.reading_paths p where id='${pathId}'`),
      detail:measure(owner,`select public.read_thematic_paths('${pathId}')`,{authenticated:true}),
      discovery_poll:measure(owner,'select private.librarian_discovery_status()'),
      timeline_response_bytes:Buffer.byteLength(JSON.stringify(baseline))
    };
    assert.equal(value(`select private.librarian_journey_plan('${pathId}')`).path.entries.length,40);
    console.log(JSON.stringify({schemaOnly,applyMs,restrictions,grants,timing},null,2));
  } else {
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
    // Real backup has no saved rows. Seed just one legacy membership through the original API before applying.
    assert.match(browser(owner,fixtureCollection(),'commit'),/^[0-9a-f-]{36}$/);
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
  const previousApply = await readFile(resolve(previousApplyFile),'utf8');
  assert.match(apply, /commit;\s*$/);
  assert.doesNotMatch(apply, /request\.jwt\.claim(?:s|\.sub)/i);
  const retired = attemptSql('\\set VERBOSITY verbose\nset role postgres;\n'+previousApply,'phase_three_deployer');
  assert.notEqual(retired.status,0);
  assert.match(retired.stderr,/42501: permission denied to set parameter "request\.jwt\.claim\.sub"/);
  assert.equal(psql("select to_regclass('public.librarian_context_evidence') is null"),'t');
  assert.deepEqual(protectedData(),original);
  const runMigration = script => migrate('set role postgres;\n'+script);
  runMigration(apply.replace(/commit;\s*$/, 'rollback;'));
  assert.equal(psql("select to_regclass('public.recommendation_assessments') is null"), 't');
  assert.equal(psql("select count(*) from supabase_migrations.schema_migrations where version >= '20261129133020'"), '0');
  const start = performance.now();
  runMigration(apply);
  const applyMs = Math.round(performance.now()-start);
  verify();
  assert.deepEqual(protectedData(),original);
  assert.equal(psql("select count(*) from supabase_migrations.schema_migrations where version >= '20261129133020'"), '5');
  assert.match(attemptSql('set role postgres;\n'+apply,'phase_three_deployer').stderr,/requires the reviewed/);
  const after = catalogue();
  assert.deepEqual(Object.keys(legacy).filter(k=>JSON.stringify(legacy[k])!==JSON.stringify(after[k])).sort(),[
    'function private.next_read_candidates(u uuid)','function private.next_read_dispatch(action text, session uuid, payload jsonb, request_key text)',
    'function private.refresh_next_read(u uuid, why text, force_refresh boolean)',
    'function public.edit_up_next(p_action text, p_args jsonb)','policy public.reading_path_entries.owner_reading_path_entries',
    'policy public.reading_paths.owner_reading_paths','view public.v_ai_recommendations'
  ]);
  const dispatcher = 'function private.next_read_dispatch(action text, session uuid, payload jsonb, request_key text)';
  assert.deepEqual(after[dispatcher][1],legacy[dispatcher][1]);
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
  assert.equal(browser(foreign,'select count(*) from public.recommendation_assessments'), '0');
  assert.match(attemptSql(`select private.recommendation_work_status('${foreign}');`).stderr,/owner mismatch/i);
  assert.match(attemptSql(browserTransaction(owner,`select private.recommendation_work_status('${owner}')`),'authenticator')
    .stderr,/permission denied/i);
  if (!schemaOnly) {
    const tot = browser(owner,"select count(*) from public.reading_path_entries where selection='optional'");
    assert.equal(tot,'1');
    assert.equal(browser(foreign,'select count(*) from public.reading_path_entries'),'0');
    assert.match(browser(owner,fixtureCollection()),/^[0-9a-f-]{36}$/);
    assert.notEqual(browser(owner,"select count(*) from public.v_library where reading_total_pages is not null"),'0');
    browser(owner,"select public.refresh_up_next('library_snapshot',true); select count(*) from public.v_up_next");
    const order = value("select jsonb_agg(id order by position) from public.up_next_queue");
    const moved = [order[1],order[0],...order.slice(2)];
    browser(owner,`select public.edit_up_next('reorder','${JSON.stringify({
      expected_queue_ids:order,queue_ids:moved,moved_queue_id:order[0]
    })}'::jsonb)`);
    const current = value(`select to_jsonb(s) from (select book_id,current_page,total_pages
      from public.reading_sessions where status='Reading' order by started_at desc limit 1) s`);
    assert.ok(current.current_page > 0 && current.total_pages >= current.current_page);
    browser(owner,`select public.save_reading_progress('${current.book_id}',${current.current_page},${current.total_pages})`);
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
  const concurrency = schemaOnly ? await checkConcurrency(owner,foreign) : null;
  console.log(JSON.stringify({schemaOnly,applyMs,restrictions,previousPackageDenied:true,counters,ready,guards,before,afterPerf,concurrency},null,2));
  }
} finally {
  if (started) run('pg_ctl',[...cluster,'-m','fast','stop']);
}
