import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { bookId, other, owner, plannerDb } from '../helpers/planner-db.js';

const migration = '20261129144834_phase3_dynamic_recommendations.sql';
const influx = bookId(1);
const thunderhead = bookId(2);
const monkeyGod = bookId(3);
const codex = bookId(4);
const sf = bookId(5);
const dismissed = bookId(6);

async function value(db, expression, args = []) {
  return (await db.query(`select ${expression} as value`, args)).rows[0].value;
}

async function setup(t, { additional = 0, historical = false } = {}) {
  const db = await plannerDb();
  t.after(() => db.close());
  for (const file of [
    '20260908080146_ai_recommendation_shelf.sql',
    '20261129133020_phase3_context_evidence.sql',
    '20261129141800_phase3_contextual_up_next.sql'
  ]) await db.exec(await readFile(`supabase/migrations/${file}`, 'utf8'));
  const books = [
    [influx, 'Influx', 'Fiction', 'Science Fiction', ['Mystery', 'Action-heavy endings']],
    [thunderhead, 'Thunderhead', 'Fiction', 'Adventure', ['Archaeological Exploration']],
    [monkeyGod, 'The Lost City of the Monkey God', 'Nonfiction', 'Reportage', ['Archaeological Exploration']],
    [codex, 'The Codex', 'Fiction', 'Adventure', ['Archaeological Exploration']],
    [sf, 'Science fiction candidate', 'Fiction', 'Science Fiction', ['Space Travel']],
    [dismissed, 'Dismissed expedition', 'Fiction', 'Adventure', ['Archaeological Exploration']]
  ];
  for (const [id, title, kind, genre, themes] of books) {
    await db.query('insert into public.books(id,title,fiction_nonfiction,primary_genre,themes_tags) values($1,$2,$3,$4,$5)', [id, title, kind, genre, themes]);
  }
  await db.query(`
    insert into public.library_entries(user_id,book_id,overall_status,ownership_status,total_pages)
      select $1,id,'Owned - Unread','Owned',350 from unnest($2::uuid[]) id
  `, [owner, [influx, thunderhead, monkeyGod]]);
  await db.query(`
    insert into public.recommendations(user_id,book_id,recommendation_status,is_active,display_rank,
      match_score_10,match_confidence,why_recommended,date_recommended,outcome)
    values ($1,$2,'Acquired',false,null,9.5,'High','Strong initial mystery.','2026-10-01','Not Yet Evaluated'),
      ($1,$3,'New',true,2,7.8,'Medium','An archaeological adventure.','2026-10-01',null),
      ($1,$4,'New',true,1,9.5,'High','Long-term science-fiction fit.','2026-10-01',null),
      ($1,$5,'Dismissed',false,null,8.4,'High','An expedition.','2026-10-01',null)
  `, [owner, influx, codex, sf, dismissed]);
  if (additional) {
    const ids = Array.from({ length: additional }, (_, i) => bookId(20 + i));
    await db.query(`insert into public.books(id,title,themes_tags)
      select id,'Extra candidate',case when i % 2=0 then array['Archaeological Exploration'] else array['Political Satire'] end
      from unnest($1::uuid[]) with ordinality b(id,i)`, [ids]);
    await db.query(`insert into public.recommendations(user_id,book_id,is_active,recommendation_status,match_score_10)
      select $1,id,true,'New',7 from unnest($2::uuid[]) id`, [owner, ids]);
  }
  if (historical) {
    await db.query(`insert into public.reading_sessions(user_id,book_id,status,started_at,completed_at)
      values($1,$2,'Completed','2026-10-15','2026-10-20')`, [owner, influx]);
    await db.query(`insert into public.library_events(user_id,book_id,event_type,payload,occurred_at)
      values($1,$2,'wishlist_added_from_recommendation',
        jsonb_build_object('recommendation_id',$3::uuid,'match_score_10',9.8,'recommendation_strength','Strong'),'2026-10-03')`,
    [owner, influx, await rec(db, influx)]);
  }
  await db.exec(await readFile(`supabase/migrations/${migration}`, 'utf8'));
  return db;
}

const rec = (db, book) => value(db, '(select id from public.recommendations where book_id=$1)', [book]);
const status = db => value(db, 'private.recommendation_work_status($1)', [owner]);
const claim = (db, count = 8) => value(db, 'private.claim_recommendation_work($1,$2)', [owner, count]);
const request = (db, id, fit, timely, topics = []) =>
  value(db, 'private.request_recommendation_review($1,$2,$3,$4,$5)', [owner, id, fit, timely, topics]);
const start = (db, book) => value(db, 'public.start_reading($1)', [book]);
const session = (db, book) => value(db, "(select id from public.reading_sessions where book_id=$1 and status='Reading')", [book]);
const feedback = (db, key, book, sessionId, content, feedbackId = null, revision = null) =>
  value(db, 'private.save_recommendation_feedback($1,$2,$3,$4,$5,$6,$7)', [owner, key, book, sessionId, content, feedbackId, revision]);

const assessment = (item, { score = 8.2, relevance = null, fitRefs = [], relevanceRefs = [], themes = [] } = {}) => ({
  ...(item.compatibility && { compatibility: { score, confidence: 'Medium', reason: 'The work matches the evidenced durable preference.', evidence_refs: fitRefs } }),
  ...(item.relevance && { relevance: { score: relevance, reason: relevance == null ? null : 'The reader is looking for adventure now.', evidence_refs: relevanceRefs } }),
  themes
});

const publish = (db, key, item, output = assessment(item)) => value(db,
  'private.publish_recommendation_assessment($1,$2,$3,$4,$5,$6,$7)',
  [owner, item.recommendation_id, key, item.version, item.lease_token, item.input_fingerprint, output]);

function context(db, key, body = {}) {
  return value(db, 'private.record_up_next_context($1,$2,$3)', [owner, key, {
    kind: 'appetite', topic_key: 'adventure', stance: 'seek', basis: 'explicit', confidence: 'High',
    evidence_strength: 'Strong', summary: 'I want an archaeological adventure next.',
    source_kind: 'conversation', source_ref: 'message:phase3c',
    established_at: new Date(Date.now() - 1000).toISOString(), ...body
  }]);
}

const shelf = db => db.query('select * from public.v_ai_recommendations order by display_rank').then(r => r.rows);

test('Influx keeps its selection-time forecast across mixed feedback, assessment changes and a reread', async t => {
  const db = await setup(t);
  const rid = await rec(db, influx);
  const original = await value(db, '(select id from public.recommendation_assessments where recommendation_id=$1)', [rid]);
  const baseline = (await db.query('select * from public.recommendation_assessments where id=$1', [original])).rows[0];
  assert.equal(baseline.publisher, 'legacy_observed');
  assert.equal(baseline.compatibility_score, '9.5');
  assert.equal(baseline.compatibility_confidence, null);
  assert.equal(baseline.evidence.legacy.confidence, 'High');

  await start(db, influx);
  const first = await session(db, influx);
  await db.query('update public.reading_sessions set current_page=42 where id=$1', [first]);
  assert.equal((await status(db)).pending, 0);
  const positive = { reader_words: 'The initial mystery and exploration were excellent.', stage: 'Early',
    aspect: 'Mystery', sentiment: 'Positive', strength: 'Strong', confidence: 'High', generalisable: true };
  const mystery = await feedback(db, 'feedback:influx-mystery', influx, first, positive);
  const ending = { reader_words: 'The action-heavy ending lost the mystery that pulled me in.', stage: 'Finished',
    aspect: 'Action-heavy endings', sentiment: 'Negative', strength: 'Strong', confidence: 'High', generalisable: true };
  await feedback(db, 'feedback:influx-ending', influx, first, ending);
  const pending = (await status(db)).pending;
  assert.equal(pending, 1);
  const versionBeforeDuplicate = await value(db, '(select version from private.recommendation_work where recommendation_id=$1)', [rid]);
  assert.equal((await feedback(db, 'feedback:influx-mystery', influx, first, positive)).status, 'duplicate');
  assert.equal((await feedback(db, 'feedback:duplicate-words', influx, first, {
    ...positive, reader_words: '  The initial mystery and exploration were excellent. '
  })).feedback_id, mystery.feedback_id);
  assert.equal((await status(db)).pending, pending);
  assert.equal(await value(db, '(select version from private.recommendation_work where recommendation_id=$1)', [rid]), versionBeforeDuplicate);
  await value(db, 'public.finish_reading($1,4,$2)', [influx, 'The early mystery delivered.']);

  const batch = await claim(db);
  const item = batch.items.find(x => x.recommendation_id === rid);
  assert.deepEqual(item.reasons, ['feedback_changed', 'reading_outcome']);
  assert.equal(item.relevance, false);
  const outcome = (await db.query(`
    select rr.assessment_id,rr.attribution,o.actual from public.recommendation_readings rr
    join public.recommendation_outcomes o using(recommendation_id,session_id) where rr.session_id=$1 order by revision desc limit 1
  `, [first])).rows[0];
  assert.equal(outcome.assessment_id, original);
  assert.equal(outcome.attribution, 'started');
  assert.equal(outcome.actual.status, 'Completed');
  assert.equal(outcome.actual.rating_5, 4);
  assert.deepEqual(new Set(outcome.actual.feedback.map(x => x.content.sentiment)), new Set(['Positive', 'Negative']));

  const output = assessment(item, { score: 8.1, fitRefs: [`feedback:${mystery.feedback_id}`, `session:${first}`] });
  const published = await publish(db, 'publish:influx-revised', item, output);
  assert.equal(published.status, 'published');
  assert.deepEqual(await publish(db, 'publish:influx-revised', item, output), {
    status: 'duplicate', assessment_id: published.assessment_id
  });
  assert.equal(await value(db, '(select match_score_10 from public.recommendations where id=$1)', [rid]), '9.5');
  assert.deepEqual((await db.query('select * from public.recommendation_assessments where id=$1', [original])).rows[0], baseline);
  const correction = await feedback(db, 'feedback:corrected-mystery', influx, first,
    { ...positive, reader_words: 'The initial mysteries were compelling, especially the exploration.' }, mystery.feedback_id, mystery.revision);
  assert.equal(correction.status, 'saved');
  assert.equal((await feedback(db, 'feedback:stale-mystery', influx, first, positive, mystery.feedback_id, mystery.revision)).status, 'stale');
  const history = await value(db, 'private.recommendation_history($1,$2,$3)', [owner, rid, first]);
  assert.equal(history.readings[0].assessment.id, original);
  assert.equal(history.readings[0].outcomes.length, 2);
  assert.match(history.readings[0].outcomes[0].actual.feedback.find(x => x.id === mystery.feedback_id).reader_words, /compelling/);
  assert.equal(history.readings[0].outcomes[1].actual.feedback.find(x => x.id === mystery.feedback_id).reader_words, positive.reader_words);

  await start(db, influx);
  const second = await session(db, influx);
  assert.notEqual(second, first);
  await value(db, 'public.dnf_reading($1,$2)', [influx, 'Stopped before the action-heavy ending.']);
  const reread = (await db.query(`
    select rr.assessment_id,o.actual from public.recommendation_readings rr
    join public.recommendation_outcomes o using(recommendation_id,session_id) where rr.session_id=$1
  `, [second])).rows[0];
  assert.equal(reread.assessment_id, published.assessment_id);
  assert.equal(reread.actual.status, 'DNF');
  assert.match(reread.actual.dnf_notes, /action-heavy ending/);
});

test('legacy selection retains recorded prediction facts with unknown historical assessment', async t => {
  const db = await setup(t, { historical: true });
  const rows = (await db.query(`
    select rr.attribution,rr.assessment_id,rr.legacy_prediction,o.actual
    from public.recommendation_readings rr join public.recommendation_outcomes o using(recommendation_id,session_id)
  `)).rows;
  assert.equal(rows.length, 1);
  assert.equal(rows[0].assessment_id, null);
  assert.equal(rows[0].attribution, 'unknown');
  assert.deepEqual(rows[0].legacy_prediction, { match_score_10: 9.8, recommendation_strength: 'Strong' });
  assert.equal(rows[0].actual.status, 'Completed');
  assert.equal(await value(db, '(select count(*) from public.recommendation_assessments)'), 4);
  assert.equal((await status(db)).pending, 0);
});

test('Thunderhead and Monkey God selectively reinforce archaeology while a minor profile edit queues nothing', async t => {
  const db = await setup(t, { additional: 24 });
  const codexId = await rec(db, codex);
  const sfId = await rec(db, sf);
  const dismissedId = await rec(db, dismissed);
  await start(db, thunderhead);
  const thunderSession = await session(db, thunderhead);
  const thunder = await feedback(db, 'feedback:thunderhead', thunderhead, thunderSession, {
    reader_words: 'I loved exploring the forgotten archaeological site.', aspect: 'Archaeological Exploration',
    sentiment: 'Positive', strength: 'Strong', generalisable: true
  });
  await value(db, 'public.finish_reading($1,5)', [thunderhead]);
  await start(db, monkeyGod);
  const monkeySession = await session(db, monkeyGod);
  const monkey = await feedback(db, 'feedback:monkeygod', monkeyGod, monkeySession, {
    reader_words: 'The expedition and discovery held my interest throughout.', aspect: 'Archaeological Exploration',
    sentiment: 'Positive', strength: 'Strong', generalisable: true
  });
  await value(db, 'public.finish_reading($1,4.5)', [monkeyGod]);
  const taste = await value(db, `(select gen_random_uuid())`);
  await db.query(`insert into public.taste_profile(id,user_id,dimension,preference,direction,strength)
    values($1,$2,'Archaeological Exploration','I seek expedition and discovery stories.','Positive','Strong')`, [taste, owner]);
  const before = (await db.query('select recommendation_id,version from private.recommendation_work order by 1')).rows;
  assert.ok(before.length >= 1 && before.length <= 4);
  assert.ok(before.some(x => x.recommendation_id === codexId));
  assert.ok(before.every(x => x.recommendation_id !== sfId && x.recommendation_id !== dismissedId));
  await db.query("update public.taste_profile set preference='  I seek expedition and discovery stories.  ', notes='Cosmetic' where id=$1", [taste]);
  assert.deepEqual((await db.query('select recommendation_id,version from private.recommendation_work order by 1')).rows, before);

  const batch = await claim(db);
  const item = batch.items.find(x => x.recommendation_id === codexId);
  const linked = [`feedback:${thunder.feedback_id}`, `feedback:${monkey.feedback_id}`, `taste:${taste}`];
  assert.ok(linked.every(ref => item.evidence_refs.includes(ref)));
  assert.ok(linked.every(ref => batch.evidence.some(x => x.ref === ref && x.revision === item.evidence_revisions[ref])));
  assert.deepEqual(item.reasons, ['feedback_changed', 'reading_outcome', 'taste_changed']);
  assert.equal(item.relevance, false);
  assert.equal(batch.evidence.filter(x => x.ref === linked[0]).length, 1);
  for (const claimed of batch.items) {
    await publish(db, `publish:archaeology:${claimed.recommendation_id}`, claimed,
      assessment(claimed, { fitRefs: claimed === item ? linked : [], themes: ['Archaeological exploration'] }));
  }
  assert.equal((await status(db)).pending, 0);
  await db.query("update public.taste_profile set direction='Mixed' where id=$1", [taste]);
  const affected = (await claim(db)).items.map(x => x.recommendation_id);
  assert.ok(affected.includes(codexId));
  assert.ok(affected.length <= 5);
  assert.ok(!affected.includes(sfId));
  assert.equal(await request(db, dismissedId, true, true), false);
  assert.equal(await value(db, 'private.create_librarian_recommendation($1,$2,$3)', [owner, 'create:dismissed', dismissed]), dismissedId);
  assert.equal((await shelf(db)).some(x => x.id === dismissed), false);
});

test('The Codex gains immediate relevance without modifying compatibility or Up Next ordering', async t => {
  const db = await setup(t);
  const codexId = await rec(db, codex);
  await value(db, "public.refresh_up_next('library_snapshot',true)");
  const queueBefore = await value(db, 'private.planner_queue($1)', [owner]);
  const old = (await shelf(db)).find(x => x.id === codex);
  const appetite = await context(db, 'context:codex-appetite');
  const batch = await claim(db);
  const item = batch.items.find(x => x.recommendation_id === codexId);
  assert.equal(item.compatibility, false);
  assert.equal(item.relevance, true);
  await assert.rejects(publish(db, 'publish:unsupported', item, assessment(item, {
    relevance: 9.4, relevanceRefs: [`context:${other}`]
  })), { code: '22023' });
  const outcome = await publish(db, 'publish:codex', item, assessment(item, {
    relevance: 9.4, relevanceRefs: [`context:${appetite}`], themes: ['Archaeological exploration']
  }));
  const after = (await shelf(db)).find(x => x.id === codex);
  assert.equal(after.compatibility_score, old.compatibility_score);
  assert.equal(after.match_score_10, '7.8');
  assert.equal(after.current_relevance_score, '9.4');
  assert.equal(after.current_relevance_reason, 'The reader is looking for adventure now.');
  assert.deepEqual(await value(db, 'private.planner_queue($1)', [owner]), queueBefore);

  // The existing Wishlist RPC is the reader's explicit selection. Its forecast
  // survives a pre-start review and immediate ownership eligibility changes.
  await value(db, 'public.recommendation_add_to_wishlist($1)', [codexId]);
  assert.equal((await shelf(db)).some(x => x.id === codex), false);
  await value(db, "public.set_book_availability($1,'Owned',null)", [codex]);
  const owned = (await claim(db)).items.find(x => x.recommendation_id === codexId);
  assert.equal(owned.compatibility, false);
  assert.equal(owned.availability.ownership, 'Owned');
  const afterWishlist = await publish(db, 'publish:codex-owned', owned, assessment(owned));
  assert.notEqual(afterWishlist.assessment_id, outcome.assessment_id);
  await db.query('update public.library_entries set total_pages=350 where book_id=$1', [codex]);
  await start(db, codex);
  assert.equal(await value(db, '(select assessment_id from public.recommendation_readings where recommendation_id=$1)', [codexId]), outcome.assessment_id);
  assert.equal(await value(db, '(select attribution from public.recommendation_readings where recommendation_id=$1)', [codexId]), 'selected');
  const upNext = await value(db, 'private.librarian_up_next_snapshot()');
  assert.equal(upNext.version, 'up-next-v1');
  assert.ok(upNext.observations.some(observation => observation.id === appetite));
});

test('bounded claims, expiry, stale evidence and retries keep a single committed assessment', async t => {
  const db = await setup(t, { additional: 14 });
  const codexId = await rec(db, codex);
  const more = (await shelf(db)).filter(x => x.id !== codex);
  for (const { recommendation_id: id } of more) await request(db, id, true, true);
  const appetite = await context(db, 'context:expirable');
  await assert.rejects(claim(db, 13), { code: '22023' });
  assert.equal((await value(db, 'private.claim_recommendation_work($1)', [owner])).items.length, 8);
  const remaining = await claim(db, 12);
  assert.ok(remaining.items.length <= 12);
  assert.deepEqual((await claim(db)).items, []);

  // An idle candidate can be reclaimed after expiry. The previous token remains stale.
  const rid = remaining.items[0].recommendation_id;
  const expired = remaining.items[0];
  await db.query("update private.recommendation_work set lease_until=clock_timestamp()-interval '1 second' where recommendation_id=$1", [rid]);
  assert.equal((await publish(db, 'publish:expired', expired)).status, 'stale');
  const replacement = (await claim(db)).items[0];
  assert.notEqual(replacement.lease_token, expired.lease_token);
  assert.equal(await value(db, 'private.retry_recommendation_work($1,$2,$3,$4)', [owner, rid, replacement.version, replacement.lease_token]), true);
  assert.deepEqual((await claim(db)).items, []);
  await db.query("update private.recommendation_work set available_at=clock_timestamp() where recommendation_id=$1", [rid]);
  const retried = (await claim(db)).items[0];
  const published = await publish(db, 'publish:retried', retried);
  assert.equal(published.status, 'published');
  assert.equal((await publish(db, 'publish:expired', expired)).status, 'stale');
  assert.equal((await publish(db, 'publish:retried', retried)).assessment_id, published.assessment_id);

  const priorBatch = (await db.query("update private.recommendation_work set lease_until=clock_timestamp()-interval '1 second' where recommendation_id=$1 returning 1", [codexId])).rowCount;
  assert.equal(priorBatch, 1);
  const before = (await claim(db)).items.find(x => x.recommendation_id === codexId);
  await context(db, 'context:withdraw-appetite', { stance: 'withdraw', supersedes_id: appetite });
  assert.equal((await publish(db, 'publish:withdrawn', before)).status, 'stale');
  const after = (await claim(db)).items.find(x => x.recommendation_id === codexId);
  assert.ok(!after.evidence_refs.includes(`context:${appetite}`));
  assert.ok((await status(db)).stale_publications >= 3);
  assert.equal(await value(db, '(select count(*) from public.recommendation_assessments where recommendation_id=$1 and work_version>0)', [rid]), 1);
});

test('contradictory and withdrawn context cannot present an unsupported why-now score', async t => {
  const db = await setup(t);
  const rid = await rec(db, codex);
  const sought = await context(db, 'context:explicit-seek');
  const avoid = await context(db, 'context:explicit-avoid', { stance: 'avoid', summary: 'I also want a break from adventure.' });
  const inferred = await context(db, 'context:inferred-avoid', { stance: 'avoid', basis: 'inferred' });
  let batch = await claim(db);
  let item = batch.items.find(x => x.recommendation_id === rid);
  const active = [sought, avoid].map(id => `context:${id}`);
  assert.ok(active.every(ref => item.evidence_refs.includes(ref)));
  assert.ok(!item.evidence_refs.includes(`context:${inferred}`));
  await assert.rejects(publish(db, 'publish:one-sided', item, assessment(item, { relevance: 9, relevanceRefs: [active[0]] })), { code: '22023' });
  await publish(db, 'publish:addressed-conflict', item, assessment(item, { relevance: 8.3, relevanceRefs: active }));
  await db.exec('set role authenticated');
  assert.equal((await shelf(db)).find(row => row.id === codex).current_relevance_score, '8.3');
  await db.exec('reset role');
  await context(db, 'context:cancel-avoid', { stance: 'withdraw', supersedes_id: avoid });
  const whilePending = (await shelf(db)).find(row => row.id === codex);
  assert.equal(whilePending.current_relevance_score, null);
  assert.equal(whilePending.compatibility_score, '7.8');
  batch = await claim(db);
  item = batch.items.find(x => x.recommendation_id === rid);
  assert.deepEqual(item.evidence_refs, [active[0]]);
});

test('appetite expiry takes effect on the shelf and makes only the affected relevance due', async t => {
  const db = await setup(t);
  const rid = await rec(db, codex);
  const until = new Date(Date.now() + 1500).toISOString();
  const appetite = await context(db, 'context:short-lived', { expires_at: until });
  const item = (await claim(db)).items[0];
  assert.equal(item.recommendation_id, rid);
  const committed = await publish(db, 'publish:short-lived', item, assessment(item, {
    relevance: 9, relevanceRefs: [`context:${appetite}`]
  }));
  assert.equal(committed.status, 'published');
  assert.equal((await shelf(db)).find(row => row.id === codex).current_relevance_score, '9.0');
  await db.exec('select pg_sleep(1.5)');
  assert.equal((await shelf(db)).find(row => row.id === codex).current_relevance_score, null);
  assert.equal((await status(db)).ready, 1);
  const due = (await claim(db)).items[0];
  assert.equal(due.recommendation_id, rid);
  assert.equal(due.compatibility, false);
  assert.equal(due.relevance, true);
  assert.deepEqual(due.reasons, ['context_review_due']);
  assert.deepEqual(due.evidence_refs, []);
});

test('connector registration is idempotent and owner reads cannot write assessment history', async t => {
  const db = await setup(t);
  const book = bookId(7);
  await db.query("insert into public.books(id,title) values($1,'A fresh discovery')", [book]);
  await assert.rejects(value(db, 'private.create_librarian_recommendation($1,$2,$3)', [other, 'create:unauthorized', book]), { code: '42501' });
  const id = await value(db, 'private.create_librarian_recommendation($1,$2,$3)', [owner, 'create:phase3c', book]);
  assert.equal(await value(db, 'private.create_librarian_recommendation($1,$2,$3)', [owner, 'create:phase3c', book]), id);
  assert.equal(await value(db, 'private.create_librarian_recommendation($1,$2,$3)', [owner, 'create:fresh-again', book]), id);
  assert.equal((await shelf(db)).some(x => x.id === book), false);
  const item = (await claim(db)).items.find(x => x.recommendation_id === id);
  await publish(db, 'publish:first', item);
  assert.ok((await shelf(db)).some(x => x.id === book));
  await db.exec('set role authenticated');
  assert.equal(await value(db, '(select count(*) from public.recommendation_assessments)'), 5);
  await assert.rejects(value(db, 'private.claim_recommendation_work($1)', [owner]), { code: '42501' });
  await assert.rejects(db.exec('delete from public.recommendation_assessments'), { code: '42501' });
  await db.query("select set_config('request.jwt.claim.sub',$1,false)", [other]);
  assert.equal(await value(db, '(select count(*) from public.recommendation_assessments)'), 0);
  assert.deepEqual(await shelf(db), []);
});

test('3B consumes 3C compatibility without invalidating a committed queue or using recommendation relevance', async t => {
  const db = await setup(t);
  await db.exec(await readFile('supabase/migrations/20261129163251_phase3_up_next_assessments.sql','utf8'));
  const snapshot = () => value(db,'private.librarian_up_next_snapshot()');
  const queue = () => value(db,'private.planner_queue($1)',[owner]);
  const refresh = (force = false) => value(db,"public.refresh_up_next('library_snapshot',$1)",[force]);
  const candidate = (s, id) => s.candidates.find(book=>book.book_id===id);
  const publishPlan = (key,s,choices) => value(db,'private.publish_librarian_up_next($1,$2,$3,$4,$5)',
    [owner,key,s.revision,s.expires_at,choices]);

  await db.query(`insert into public.library_entries(user_id,book_id,overall_status,ownership_status,total_pages)
    select $1,id,'Owned - Unread','Owned',350 from unnest($2::uuid[]) id`,[owner,[codex,sf]]);
  await db.query("update public.books set primary_genre='Adventure',themes_tags=array['Archaeological Exploration'] where id=$1",[sf]);
  assert.equal(candidate(await snapshot(),codex).compatibility_source,'legacy');
  assert.equal(candidate(await snapshot(),thunderhead).compatibility_source,'unknown');
  await refresh(true);
  assert.ok((await queue()).find(q=>q.book_id===sf).position < (await queue()).find(q=>q.book_id===codex).position);

  const codexId = await rec(db,codex);
  const beforePrediction = await value(db,'(select to_jsonb(r) from public.recommendations r where id=$1)',[codexId]);
  await request(db,codexId,true,false,['archaeological-exploration']);
  let item = (await claim(db)).items.find(x=>x.recommendation_id===codexId);
  const beforeAssessment = await queue();
  let s = await snapshot();
  assert.equal((await publish(db,'publish:up-next-compatible',item,assessment(item,{score:9.9}))).status,'published');
  const after = await snapshot();
  assert.equal(candidate(after,codex).match_score_10,9.9);
  assert.equal(candidate(after,codex).compatibility_source,'assessment');
  assert.notEqual(after.revision,s.revision);
  assert.equal((await refresh()).refreshed,false);
  assert.deepEqual(await queue(),beforeAssessment);
  await refresh(true);
  assert.ok((await queue()).find(q=>q.book_id===codex).position < (await queue()).find(q=>q.book_id===sf).position);

  await start(db,thunderhead);
  const reading = await session(db,thunderhead);
  const named = await value(db,'private.record_up_next_intent($1,$2,$3,$4)',[owner,reading,'transition:integration',{
    desired_book_ids:[codex],confidence:'High'
  }]);
  assert.equal(named.state,'active');
  const theme = await context(db,'context:integration-theme',{kind:'thematic_interest',topic_key:'archaeological-exploration'});
  const pin = (await queue()).find(q=>q.book_id===monkeyGod);
  await value(db,'public.up_next_set_locked($1,true)',[pin.id]);
  s = await snapshot();
  const choices = [{book_id:sf,reason:'The expedition theme continues into another tradition.',confidence:'High',evidence_refs:[`context:${theme}`]}];
  const committed = await publishPlan('plan:compatibility-integrated',s,choices);
  assert.equal(committed.status,'published');

  // Relevance can publish alongside compatibility, then change on its own.
  await db.query("update public.books set synopsis='A materially revised source synopsis.' where id=$1",[codex]);
  await request(db,codexId,true,true);
  item = (await claim(db)).items.find(x=>x.recommendation_id===codexId);
  s = await snapshot();
  assert.equal((await publish(db,'publish:up-next-unknown',item,assessment(item,{score:null,relevance:null}))).status,'published');
  assert.equal(candidate(await snapshot(),codex).compatibility_source,'assessment_unknown');
  assert.equal(candidate(await snapshot(),codex).match_score_10,null);
  assert.equal((await publishPlan('plan:old-fit-snapshot',s,choices)).status,'stale');
  await refresh(true);
  let ordered = await queue();
  assert.equal(ordered.find(q=>q.book_id===monkeyGod).position,pin.position);
  assert.equal(ordered.find(q=>q.book_id===monkeyGod).id,pin.id);
  assert.equal(ordered.find(q=>q.book_id===codex).ranking_details.decision_origin,'intent');
  assert.equal(ordered.find(q=>q.book_id===sf).ranking_details.decision_origin,'librarian');
  assert.equal(await value(db,'(select count(*)::int from private.recommendation_work where recommendation_id=$1 and pending_since is not null)',[codexId]),0);
  const appetite = await context(db,'context:integration-relevance');
  item = (await claim(db)).items.find(x=>x.recommendation_id===codexId);
  assert.equal(item.compatibility,false);
  s = await snapshot();
  assert.equal((await publish(db,'publish:relevance-only',item,assessment(item,{relevance:9,relevanceRefs:[`context:${appetite}`]}))).status,'published');
  assert.deepEqual((await snapshot()).candidates,s.candidates);
  assert.deepEqual(await queue(),ordered);
  assert.deepEqual(await value(db,'(select to_jsonb(r) from public.recommendations r where id=$1)',[codexId]),beforePrediction);
  await db.exec('set role authenticated');
  const shown = (await db.query('select compatibility_source,compatibility_score from public.v_up_next_contextual where id=$1',[codex])).rows[0];
  assert.deepEqual(shown,{compatibility_source:'assessment_unknown',compatibility_score:null});
});
