import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { pathToFileURL } from 'node:url';
import { bookId, other, owner } from '../helpers/planner-db.js';
import { proactiveDb, readerValue, saveExpeditionFeedback, seedJourney, shadowPublisher, value } from '../helpers/proactive-librarian-db.js';

const claim = (db, user = owner) => value(db, 'private.claim_librarian_worker_job($1)', [user]);
const submit = (db, token, payload = null) => value(db, 'private.submit_librarian_worker_result($1,$2,$3)', [owner, token, payload]);
const complete = result => ({ outcome: 'complete', result });
const noResults = complete({ decision: 'researched', reason: 'The results did not show a close fit.',
  research_sources: [{ url: shadowPublisher, fact: 'Publisher describes an investigation of a wartime wreck.' }], candidates: [] });

async function fixture(t) {
  const db = await proactiveDb({ worker: true });
  t.after(() => db.close());
  await seedJourney(db);
  return db;
}

async function recommendation(db, id, title = 'An unread investigation') {
  await db.query("insert into public.books(id,title,themes_tags) values($1,$2,array['expedition-investigations'])", [id, title]);
  return value(db, 'private.create_librarian_recommendation($1,$2,$3)', [owner, `fixture-rec:${id}`, id]);
}

async function due(db) {
  await db.exec("update private.librarian_discovery_work set available_at=now()-interval '1 hour' where version>completed_version");
}

async function disableReleases(db) {
  await db.exec(`insert into private.librarian_discovery_work(user_id,scope,sources,available_at,completed_version)
    values('${owner}','new-releases',jsonb_build_object('new-releases',to_char(now() at time zone 'UTC','YYYY-MM')),now(),1)`);
}

function assessed(job) {
  const result = { themes: [] };
  if (job.compatibility) result.compatibility = { score: null, confidence: null, reason: null, evidence_refs: [] };
  if (job.relevance) result.relevance = { score: null, reason: null, evidence_refs: [] };
  return complete(result);
}

function candidate(title, authors, ref, source = shadowPublisher) {
  return { title, authors, fiction_nonfiction: 'Nonfiction', publication_year: 2004, evidence_refs: [ref],
    sources: [{ url: source, fact: 'The linked publisher describes the investigation behind the book.' }],
    narrative: 'The account follows an investigation from its first clue to the archival research.',
    compatibility: 'The step-by-step work of identifying what happened matches the interest in evidence gathering.',
    appetite: 'An investigation driven by fieldwork.', journey_fit: 'Fieldwork followed by examination of records.',
    potential_frustrations: 'Detailed background on the investigators slows the opening.',
    reading_order: 'Standalone.', evidence_quality: 'The publisher description supports the premise.' };
}

test('due discovery receives the first slot and publication preserves independent assessment and reader state', async t => {
  const db = await fixture(t);
  const rec = await recommendation(db, bookId(20));
  const feedback = await saveExpeditionFeedback(db);
  await due(db);
  const discovery = await claim(db);
  assert.equal(discovery.kind, 'discovery', JSON.stringify(discovery));
  assert.equal(discovery.job.inputs.anchor.title, 'The Lost City of the Monkey God');
  assert.deepEqual(discovery.job.inputs.anchor.authors, ['Douglas Preston']);
  const ref = `feedback:${feedback.feedback_id}`;
  assert.ok(discovery.job.inputs.signals[ref]);

  const assessment = await claim(db);
  assert.equal(assessment.kind, 'assessment', JSON.stringify(assessment));
  assert.equal(assessment.job.recommendation_id, rec);
  assert.equal((await claim(db)).status, 'blocked');

  const result = structuredClone(noResults);
  result.result.candidates = [candidate('Shadow Divers', ['Robert Kurson'], ref),
    candidate('The Lost City of the Monkey God: A True Story', ['Douglas Preston'], ref)];
  const receipt = await submit(db, discovery.job.lease_token, result);
  assert.equal(receipt.status, 'completed', JSON.stringify(receipt));
  assert.deepEqual(receipt.candidates.map(x => x.status), ['registered', 'excluded']);
  const saved = receipt.candidates[0];
  assert.ok(saved.recommendation_id);
  assert.equal(await value(db, '(select count(*)::int from public.library_entries where book_id=$1)', [saved.book_id]), 0);
  assert.deepEqual(await submit(db, discovery.job.lease_token), receipt);
  assert.deepEqual(await submit(db, discovery.job.lease_token, result), { status: 'duplicate', receipt });
  assert.equal((await submit(db, discovery.job.lease_token, noResults)).status, 'conflict');

  const assessmentResult = assessed(assessment.job);
  const published = await submit(db, assessment.job.lease_token, assessmentResult);
  assert.equal(published.status, 'published', JSON.stringify(published));
  assert.deepEqual(await submit(db, assessment.job.lease_token, assessmentResult), { status: 'duplicate', receipt: published });
  assert.equal(await value(db, '(select count(*)::int from public.recommendation_assessments where recommendation_id=$1)', [rec]), 1);
  await assert.rejects(claim(db, other), { code: '42501' });
  await assert.rejects(readerValue(db, 'private.claim_librarian_worker_job($1)', [owner]), { code: '42501' });
  await assert.rejects(readerValue(db, 'private.submit_librarian_worker_result($1,$2,null)', [owner, discovery.job.lease_token]), { code: '42501' });
});

test('material taste, high ratings and periodic release research are bounded and deduplicated', async t => {
  const db = await fixture(t);
  const release = await claim(db);
  assert.equal(release.job.inputs.scope, 'new-releases');
  assert.equal((await submit(db, release.job.lease_token, noResults)).status, 'completed');
  assert.equal((await claim(db)).status, 'no_work');

  const taste = (await db.query(`insert into public.taste_profile(user_id,dimension,preference,direction,strength,confidence)
    values($1,'Investigative structure','Stories that reconstruct what happened','Positive','Strong','High') returning id`, [owner])).rows[0].id;
  await due(db);
  const firstTaste = await claim(db);
  assert.equal(firstTaste.job.inputs.scope, 'taste');
  assert.equal(firstTaste.job.inputs.taste[0].dimension, 'Investigative structure');
  assert.equal((await submit(db, firstTaste.job.lease_token, noResults)).status, 'completed');

  await db.query("update public.taste_profile set notes='Clerical update', updated_at=now() where id=$1", [taste]);
  await db.query(`insert into public.taste_profile(user_id,dimension,preference,direction,strength,confidence)
    select user_id,dimension,preference,direction,strength,confidence from public.taste_profile where id=$1`, [taste]);
  await due(db);
  assert.equal((await claim(db)).status, 'no_work');

  await db.query("update public.taste_profile set preference='Investigation through interviews and records' where id=$1", [taste]);
  await due(db);
  const reinforced = await claim(db);
  assert.equal(reinforced.kind, 'discovery');
  assert.equal(reinforced.job.prior_research[0].scope, 'taste');
  assert.equal((await submit(db, reinforced.job.lease_token, noResults)).status, 'completed');

  await db.query("update public.reading_sessions set user_rating_5=5 where user_id=$1 and book_id=$2", [owner, bookId(1)]);
  await due(db);
  const rating = await claim(db);
  assert.equal(rating.job.inputs.signals[`rating:${bookId(1)}`].rating, 5);
});

test('Read and Completed independently block new queues, legacy pending claims and late submission', async t => {
  const db = await fixture(t);
  await disableReleases(db);
  const read = await recommendation(db, bookId(21));
  const finished = await recommendation(db, bookId(22));
  const unread = await recommendation(db, bookId(23));
  const old = await claim(db);
  assert.equal(old.job.recommendation_id, read);
  await db.query("insert into public.library_entries(user_id,book_id,overall_status) values($1,$2,'Read')", [owner, bookId(21)]);
  await db.query("insert into public.reading_sessions(user_id,book_id,status,completed_at) values($1,$2,'Completed',now())", [owner, bookId(22)]);

  for (const id of [read, finished]) {
    assert.equal(await value(db, 'private.request_recommendation_review($1,$2,true,true)', [owner, id]), false);
    assert.equal(await value(db, '(select pending_since is null from private.recommendation_work where recommendation_id=$1)', [id]), true);
  }
  assert.equal((await submit(db, old.job.lease_token, assessed(old.job))).status, 'stale');
  // Simulate an older pending work row that predates the transition trigger.
  await db.query("update private.recommendation_work set pending_since=now(),compatibility=true where recommendation_id in ($1,$2)", [read, finished]);
  assert.equal((await claim(db)).job.recommendation_id, unread);

  // Feedback on a finished book remains evidence for an unread recommendation.
  const f = await saveExpeditionFeedback(db);
  const raw = await value(db, 'private.claim_recommendation_work($1,8)', [owner]);
  assert.ok(raw.items.every(item => ![read, finished].includes(item.recommendation_id)));
  assert.ok(raw.evidence.some(e => e.ref===`feedback:${f.feedback_id}`));
  assert.equal(await value(db, '(select count(*)::int from public.recommendation_assessments where recommendation_id in ($1,$2))', [read, finished]), 0);
});

test('migration clears already queued completed-book work and keeps forecasts and outcomes', async t => {
  const db = await proactiveDb();
  t.after(() => db.close());
  await db.query('insert into public.books(id,title) values($1,$2)', [bookId(35), 'A previously assessed investigation']);
  const rec = (await db.query(`insert into public.recommendations(user_id,book_id,match_score_10,why_recommended)
    values($1,$2,8,'Earlier forecast') returning id`, [owner, bookId(35)])).rows[0].id;
  await db.query(`insert into public.reading_sessions(user_id,book_id,status,started_at,completed_at,user_rating_5)
    values($1,$2,'Completed',now()-interval '2 days',now(),4)`, [owner, bookId(35)]);
  const previous = await value(db, 'private.recommendation_history($1,$2)', [owner, rec]);
  assert.equal(await value(db, '(select pending_since is not null from private.recommendation_work where recommendation_id=$1)', [rec]), true);

  await db.exec(await readFile('supabase/migrations/20261229101101_proactive_librarian_worker.sql', 'utf8'));
  assert.equal(await value(db, '(select pending_since is null from private.recommendation_work where recommendation_id=$1)', [rec]), true);
  assert.deepEqual(await value(db, 'private.recommendation_history($1,$2)', [owner, rec]), previous);
});

test('publication rejects over-budget research and checks existing and excluded work on a fresh attempt', async t => {
  const db = await fixture(t);
  await disableReleases(db);
  await recommendation(db, bookId(36), 'Previously recommended');
  await db.query("insert into public.books(id,title) values($1,'Already finished'),($2,'Excluded work')", [bookId(37), bookId(38)]);
  await db.query("insert into public.authors(name) values('Sample Writer')");
  await db.query(`insert into public.book_authors(book_id,author_id,author_order)
    select unnest($1::uuid[]),id,1 from public.authors where name='Sample Writer'`, [[bookId(36), bookId(37), bookId(38)]]);
  await db.query("insert into public.reading_sessions(user_id,book_id,status,completed_at) values($1,$2,'Completed',now())", [owner, bookId(37)]);
  await db.query('insert into public.up_next_exclusions(user_id,book_id) values($1,$2)', [owner, bookId(38)]);
  const f = await saveExpeditionFeedback(db);
  const ref = `feedback:${f.feedback_id}`;
  await due(db);
  const first = await claim(db);
  const overBudget = structuredClone(noResults);
  overBudget.result.candidates = Array.from({ length: 5 }, (_, index) => candidate(`New book ${index}`, ['Sample Writer'], ref));
  assert.deepEqual(await submit(db, first.job.lease_token, overBudget),
    { status: 'validation_failed', field: 'candidates', retry_scheduled: true });
  assert.equal(await value(db, "(select count(*)::int from public.books where title like 'New book%')"), 0);
  assert.equal((await claim(db)).kind, 'assessment');

  await due(db);
  const retry = await claim(db);
  assert.equal(retry.kind, 'discovery');
  assert.equal(retry.job.saved_research, null);
  const bounded = structuredClone(noResults);
  bounded.result.candidates = ['Previously recommended', 'Already finished', 'Excluded work', 'New book'].map(
    title => candidate(title, ['Sample Writer'], ref));
  const receipt = await submit(db, retry.job.lease_token, bounded);
  assert.equal(receipt.status, 'completed', JSON.stringify(receipt));
  assert.deepEqual(receipt.candidates.map(item => item.status), ['already_known', 'excluded', 'excluded', 'registered']);
});

test('changed inputs, expired leases and failed results recover without blocking the other lane', async t => {
  const db = await fixture(t);
  await disableReleases(db);
  const f = await saveExpeditionFeedback(db);
  await recommendation(db, bookId(24));
  await due(db);
  const old = await claim(db);
  await saveExpeditionFeedback(db, 'fixture:corrected-feedback', { id: f.feedback_id, revision: f.revision,
    feedback: { reader_words: 'I particularly liked the comparisons between field scans and maps.' } });
  assert.equal((await submit(db, old.job.lease_token, noResults)).status, 'stale');
  const assessment = await claim(db);
  assert.equal(assessment.kind, 'assessment');
  const discovery = await claim(db);
  assert.equal(discovery.kind, 'discovery');
  const failure = { outcome: 'failed', reason: 'research_unavailable' };
  const failed = await submit(db, discovery.job.lease_token, failure);
  assert.deepEqual(failed, { status: 'failed', reason: 'research_unavailable', retry_scheduled: true });
  assert.deepEqual(await submit(db, discovery.job.lease_token, failure), { status: 'duplicate', receipt: failed });
  assert.equal((await claim(db)).status, 'blocked');
  assert.equal((await submit(db, assessment.job.lease_token, assessed(assessment.job))).status, 'published');

  await due(db);
  const expiring = await claim(db);
  await db.query("update private.librarian_worker_claims set lease_until=now()-interval '1 second' where token=$1", [expiring.job.lease_token]);
  await db.query("update private.librarian_discovery_work set lease_until=now()-interval '1 second' where lease_token=$1", [expiring.job.lease_token]);
  assert.equal((await submit(db, expiring.job.lease_token, noResults)).reason, 'lease_expired');
  assert.equal((await claim(db)).status, 'no_work');
  await due(db);
  const fresh = await claim(db);
  assert.notEqual(fresh.job.lease_token, expiring.job.lease_token);
  assert.equal((await submit(db, fresh.job.lease_token, noResults)).status, 'completed');
});

test('overlapping callers receive exclusive work and the same submission receipt', async t => {
  const db = await fixture(t);
  const responses = await Promise.all(Array.from({ length: 4 }, () => claim(db)));
  const jobs = responses.filter(response => response.status==='claimed');
  assert.equal(jobs.length, 1);
  assert.equal(jobs[0].kind, 'discovery');
  const results = await Promise.all([submit(db, jobs[0].job.lease_token, noResults), submit(db, jobs[0].job.lease_token, noResults)]);
  assert.deepEqual(results.map(result => result.status).sort(), ['completed', 'duplicate']);
});

test('a discovery preflight error still leaves assessment work claimable', async t => {
  const db = await fixture(t);
  await disableReleases(db);
  await recommendation(db, bookId(39));
  await db.query(`insert into private.librarian_discovery_work(user_id,scope,sources,available_at)
    values($1,'book:invalid','{}',now())`, [owner]);
  assert.equal((await claim(db)).kind, 'assessment');
  assert.deepEqual(await claim(db), { status: 'blocked', reason: 'lane_preflight_failed', kind: 'discovery', sqlstate: '22P02' });
});

const nativeUrl = process.env.LIBRARIAN_WORKER_TEST_PG_URL;
test('separate PostgreSQL sessions cannot double-claim or publish the same job', { skip: !nativeUrl }, async t => {
  const url = new URL(nativeUrl);
  assert.ok(['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname));
  assert.match(url.pathname, /^\/librarian_worker_test(?:_\w+)?$/);
  const { default: { Client } } = await import(pathToFileURL(process.env.LIBRARIAN_WORKER_TEST_PG_CLIENT));
  const connect = async () => {
    const client = new Client({ connectionString: nativeUrl });
    await client.connect();
    t.after(() => client.end());
    return client;
  };
  const first = await connect();
  assert.equal(await value(first, "(select to_regnamespace('private') is null and to_regnamespace('auth') is null)"), true);
  await proactiveDb({ worker: true, connection: {
    exec: sql => first.query(sql), close: async () => {}
  } });
  const second = await connect();

  await first.query('begin');
  const job = await claim(first);
  assert.equal(job.kind, 'discovery');
  assert.deepEqual(await claim(second), { status: 'blocked', reason: 'claim_in_progress' });
  await first.query('commit');
  assert.equal((await claim(second)).status, 'blocked');

  await first.query('begin');
  const receipt = await submit(first, job.job.lease_token, noResults);
  assert.equal(receipt.status, 'completed');
  assert.equal((await submit(second, job.job.lease_token)).status, 'unsubmitted');
  const competing = submit(second, job.job.lease_token, noResults);
  await first.query('commit');
  assert.deepEqual(await competing, { status: 'duplicate', receipt });
  assert.equal(await value(second, '(select count(*)::int from private.librarian_discovery_receipts)'), 1);
});
