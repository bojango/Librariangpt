import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { bookId, other, owner, plannerDb, seed, sessionId } from '../helpers/planner-db.js';

async function setup(t) {
  const db = await plannerDb();
  t.after(() => db.close());
  await seed(db);
  for (const migration of ['20261129133020_phase3_context_evidence.sql', '20261129141800_phase3_contextual_up_next.sql']) {
    await db.exec(await readFile(`supabase/migrations/${migration}`, 'utf8'));
  }
  return db;
}

async function result(db, expression, args = []) {
  return (await db.query(`select ${expression} as value`, args)).rows[0].value;
}

const snapshot = db => result(db, 'private.librarian_up_next_snapshot()');
const storedQueue = db => result(db, 'private.planner_queue($1)', [owner]);
const refresh = (db, force = false) => result(db, "public.refresh_up_next('library_snapshot',$1)", [force]);
const choices = (ids, ref) => ids.map(book_id => ({
  book_id, reason: 'An expedition story continues your interest in archaeological exploration.',
  confidence: 'High', evidence_refs: [ref]
}));

function publish(db, key, s, proposal, ownerId = owner) {
  return result(db, 'private.publish_librarian_up_next($1,$2,$3,$4,$5)', [ownerId, key, s.revision, s.expires_at, proposal]);
}

function record(db, key, changes = {}) {
  return result(db, 'private.record_up_next_context($1,$2,$3)', [owner, key, {
    kind: 'thematic_interest', topic_key: 'archaeological-exploration', stance: 'seek', basis: 'explicit',
    confidence: 'High', evidence_strength: 'Strong', summary: 'I want more archaeological adventure across books.',
    source_kind: 'conversation', source_ref: 'message:fixture', established_at: '2026-11-23T12:53:00Z', ...changes
  }]);
}

test('The Lost City transition elevates named books and preserves archaeology after The Codex starts', async t => {
  const db = await setup(t);
  const sf = bookId(1), codex = bookId(3), riptide = bookId(4), canyon = bookId(5);
  const names = [[sf, 'Project Hail Mary'], [codex, 'The Codex'], [riptide, 'Riptide'], [canyon, 'Tyrannosaur Canyon'],
    [bookId(99), 'The Lost City of the Monkey God']];
  for (const [id, title] of names) await db.query('update public.books set title=$2 where id=$1', [id, title]);
  for (const id of [codex, riptide, canyon]) {
    await db.query("update public.books set primary_genre='Adventure thriller',fiction_nonfiction='Fiction',themes_tags=array['Archaeological exploration'] where id=$1", [id]);
    await db.query("update public.library_entries set ownership_status='On Order',overall_status='Wishlist',reading_priority='High' where book_id=$1", [id]);
  }
  await db.query('delete from public.recommendations where book_id=any($1::uuid[])', [[codex, canyon]]);
  const predictions = () => result(db, ' (select jsonb_agg(to_jsonb(r) order by r.id) from public.recommendations r)');
  const beforePredictions = await predictions();
  const theme = await record(db, 'context:archaeology');
  const intent = await result(db, 'private.record_up_next_intent($1,$2,$3,$4)', [owner, sessionId, 'transition:november', {
    desired_book_ids: [codex, riptide, canyon], fiction_nonfiction: 'Fiction', preferred_genres: ['adventure'], confidence: 'High'
  }]);
  assert.equal(intent.state, 'active');
  let s = await snapshot(db);
  assert.equal(s.current_reading[0].title, 'The Lost City of the Monkey God');
  assert.equal(s.current_reading[0].current_page, 273);
  assert.deepEqual(s.active_intent.desired_book_ids, [codex, riptide, canyon]);
  assert.equal(s.candidates.find(c => c.book_id === codex).match_score_10, null);
  let committed = await publish(db, 'proposal:before-arrival', s, choices([codex, riptide, canyon], `context:${theme}`));
  assert.equal(committed.status, 'published');
  assert.equal(committed.queue.length, 8);
  assert.ok(![codex, riptide, canyon].includes(committed.queue[0].book_id));
  assert.ok(committed.queue.slice(1).some(q => q.ranking_details.decision_origin === 'intent'));

  await result(db, "public.set_book_availability($1,'Owned',null)", [codex]);
  await refresh(db);
  const leading = (await storedQueue(db))[0];
  assert.equal(leading.book_id, codex);
  assert.equal(leading.ranking_details.decision_origin, 'intent');
  assert.match(leading.reason, /You named it/);

  await result(db, 'public.finish_reading($1)', [bookId(99)]);
  await result(db, 'public.start_reading($1)', [codex]);
  s = await snapshot(db);
  assert.equal(s.active_intent, null);
  assert.equal(s.recent_completed[0].title, 'The Lost City of the Monkey God');
  assert.equal(s.current_reading[0].title, 'The Codex');
  assert.equal(s.observations.find(x => x.id === theme).review_due, false);
  assert.equal(s.candidates.some(x => x.book_id === codex), false);
  committed = await publish(db, 'proposal:after-start', s, choices([riptide, canyon], `context:${theme}`));
  assert.equal(committed.status, 'published');
  assert.notEqual(committed.queue[0].book_id, riptide);
  assert.notEqual(committed.queue[0].book_id, canyon);
  assert.deepEqual(committed.queue.filter(q => q.ranking_details.decision_origin === 'librarian').map(q => q.book_id), [riptide, canyon]);
  assert.ok(committed.queue.find(q => q.book_id === riptide).position < (committed.queue.find(q => q.book_id === sf)?.position ?? 9));
  assert.equal((await refresh(db)).refreshed, false);
  await refresh(db, true);
  assert.equal((await storedQueue(db)).find(q => q.book_id === riptide).ranking_details.decision_origin, 'librarian');

  // Recreate the seven historical position locks in isolation and revisit the one open slot.
  const historical = (await storedQueue(db)).slice(0, 7);
  for (const item of historical) await result(db, 'public.up_next_set_locked($1,true)', [item.id]);
  await refresh(db, true);
  assert.deepEqual((await storedQueue(db)).filter(q => q.locked).map(q => [q.id, q.position, q.reason]),
    historical.map(q => [q.id, q.position, q.reason]));
  assert.equal(await result(db, '(select count(*) from public.taste_profile)'), 0);
  assert.deepEqual(await predictions(), beforePredictions);
});

test('snapshot validation respects manual state, available first choices, eligibility and retries', async t => {
  const db = await setup(t);
  await db.query("select set_config('request.jwt.claim.sub','',false)");
  const theme = await record(db, 'context:available');
  assert.equal(await result(db, 'auth.uid()'), null);
  const initial = await snapshot(db);
  assert.equal(initial.owner_id, owner);
  assert.equal(initial.version, 'up-next-v1');
  const proposal = choices([bookId(9)], `context:${theme}`);
  await assert.rejects(publish(db, 'proposal:wrong-owner', initial, proposal, other), { code: '42501' });
  await db.exec('set role authenticated');
  await assert.rejects(snapshot(db), { code: '42501' });
  await assert.rejects(publish(db, 'proposal:unauthorized', initial, proposal), { code: '42501' });
  await db.exec('reset role');
  await db.query("select set_config('request.jwt.claim.sub',$1,false)", [owner]);
  const pins = await result(db, "public.edit_up_next('add_first',jsonb_build_object('book_id',$1::uuid))", [bookId(2)]);
  assert.equal(pins[0].decision_origin, 'pinned');
  assert.equal((await publish(db, 'proposal:stale-manual', initial, proposal)).status, 'stale');

  await result(db, "public.set_book_availability($1,'On Order',null)", [bookId(9)]);
  await result(db, 'private.record_up_next_intent($1,$2,$3,$4)', [owner, sessionId, 'transition:defer', {
    desired_book_ids: [bookId(9), bookId(10)], deferred_book_ids: [bookId(10)]
  }]);
  const s = await snapshot(db);
  for (const [key, invalid] of [
    ['excluded', choices([bookId(10)], `context:${theme}`)],
    ['locked', choices([bookId(2)], `context:${theme}`)],
    ['duplicate', [...proposal, ...proposal]],
    ['unknown-ref', choices([bookId(9)], `context:${other}`)]
  ]) await assert.rejects(publish(db, `proposal:${key}`, s, invalid), { code: '22023' });
  assert.equal((await publish(db, 'proposal:expired', { ...s, expires_at: '2026-01-01T00:00:00Z' }, proposal)).reason, 'snapshot_expired');

  const valid = await publish(db, 'proposal:valid', s, proposal);
  assert.equal(valid.status, 'published');
  assert.equal(valid.queue[0].book_id, bookId(2));
  assert.notEqual(valid.queue[1].book_id, bookId(9));
  assert.equal(valid.queue.some(q => q.book_id === bookId(10)), false);
  assert.equal((await publish(db, 'proposal:competing', s, proposal)).status, 'stale');
  assert.deepEqual((await publish(db, 'proposal:valid', s, proposal)).queue, valid.queue);
  await assert.rejects(publish(db, 'proposal:valid', s, choices([bookId(8)], `context:${theme}`)), { code: '22023' });
  const suggested = valid.queue.find(q => q.book_id === bookId(9));
  await result(db, 'public.up_next_remove($1)', [suggested.id]);
  const retry = await publish(db, 'proposal:valid', s, proposal);
  assert.equal(retry.status, 'duplicate');
  assert.equal(retry.refresh_id, valid.refresh_id);
  assert.equal(retry.queue.some(q => q.book_id === bookId(9)), false);
  assert.equal((await snapshot(db)).exclusions[0].book_id, bookId(9));
  assert.equal(await result(db, "(select count(*) from public.up_next_refreshes where librarian_request_key='proposal:valid')"), 1);
  assert.equal(await result(db, "(select librarian_proposal->>'publisher' from public.up_next_refreshes where id=$1)", [valid.refresh_id]), 'chatgpt_supabase_connector');
});

test('defaults, contradictory context and canonical feedback corrections invalidate committed suggestions', async t => {
  const db = await setup(t);
  const feedbackId = '90000000-0000-0000-0000-000000000001';
  const profileId = '90000000-0000-0000-0000-000000000002';
  const revision = '2026-11-23T12:53:00.123456Z';
  await db.query(`insert into public.reading_feedback(id,user_id,book_id,aspect,user_feedback,sentiment,generalisable,updated_at)
    values($1,$2,$3,'Exploration','I enjoyed the exploration.','Positive',true,$4)`, [feedbackId, owner, bookId(99), revision]);
  await db.query(`insert into public.taste_profile(id,user_id,dimension,preference,direction)
    values($1,$2,'Exploration','Exploration appeals to me.','Positive')`, [profileId, owner]);
  await db.query('insert into public.taste_evidence(taste_profile_id,feedback_id,relation) values($1,$2,\'supports\')', [profileId, feedbackId]);
  const theme = await record(db, 'context:sourced', { source_kind: 'reading_feedback', source_ref: feedbackId, source_revision: revision });
  const established = new Date(Date.now() - 1000);
  const expires = new Date(established.getTime() + 14 * 86400000);
  const shortFiction = { kind: 'appetite', topic_key: 'short-fiction', established_at: established.toISOString() };
  const appetite = await record(db, 'context:tonight', shortFiction);
  assert.equal(await record(db, 'context:tonight', { ...shortFiction, expires_at: expires.toISOString() }), appetite);
  const inferred = await record(db, 'context:inferred', { basis: 'inferred', stance: 'avoid' });
  const aged = await record(db, 'context:review-due', { basis: 'inferred', established_at: '2026-01-01T01:00:00Z' });
  let s = await snapshot(db);
  assert.equal(s.observations.find(x => x.id === inferred).conflicting_explicit, true);
  assert.equal(s.observations.find(x => x.id === aged).review_due, true);
  assert.deepEqual(s.reading_feedback.find(f => f.id === feedbackId).taste_links, [{ relation: 'supports', taste_ref: `taste:${profileId}` }]);
  for (const id of [inferred, aged]) await assert.rejects(publish(db, `proposal:${id}`, s, choices([bookId(8)], `context:${id}`)), { code: '22023' });
  assert.equal((await publish(db, 'proposal:source-supported', s, choices([bookId(8)], `context:${theme}`))).status, 'published');
  s = await snapshot(db);
  await db.query("update public.reading_feedback set user_feedback='I meant the opposite.',sentiment='Negative' where id=$1", [feedbackId]);
  assert.equal((await publish(db, 'proposal:stale-feedback', s, choices([bookId(8)], `context:${theme}`))).status, 'stale');
  assert.equal((await refresh(db)).refreshed, true);
  assert.equal((await storedQueue(db)).every(q => q.ranking_details.decision_origin === 'fallback'), true);
  assert.equal((await snapshot(db)).observations.some(x => x.id === theme), false);
  const supported = await publish(db, 'proposal:direct-feedback', await snapshot(db), choices([bookId(8)], `feedback:${feedbackId}`));
  assert.equal(supported.status, 'published');
  await db.query('delete from public.reading_feedback where id=$1', [feedbackId]);
  assert.equal((await refresh(db)).refreshed, true);
  assert.equal((await snapshot(db)).reading_feedback.some(x => x.id === feedbackId), false);
  s = await snapshot(db);
  await record(db, 'context:withdrawal', { ...shortFiction, stance: 'withdraw', supersedes_id: appetite });
  assert.equal((await publish(db, 'proposal:stale-context', s, choices([bookId(8)], `context:${appetite}`))).status, 'stale');
  assert.equal(await result(db, '(select count(*) from public.taste_profile)'), 1);

  const times = (await db.query("select clock_timestamp() as established,clock_timestamp()+interval '3 seconds' as expires")).rows[0];
  const temporary = await record(db, 'context:expiring', {
    kind: 'appetite', established_at: times.established.toISOString(), expires_at: times.expires.toISOString()
  });
  assert.equal((await publish(db, 'proposal:temporary', await snapshot(db), choices([bookId(8)], `context:${temporary}`))).status, 'published');
  await db.exec('select pg_sleep(3)');
  assert.equal((await refresh(db)).refreshed, true);
  assert.equal((await storedQueue(db)).every(q => q.ranking_details.decision_origin === 'fallback'), true);
});

test('planning snapshot is bounded while old consumers and automatic fallback retain full eligibility', async t => {
  const db = await setup(t);
  const ids = Array.from({ length: 60 }, (_, i) => bookId(i + 100));
  await db.query("insert into public.books(id,title,synopsis) select id,'Another eligible title',repeat('x',800) from unnest($1::uuid[]) id", [ids]);
  await db.query(`insert into public.library_entries(user_id,book_id,overall_status,ownership_status)
    select $1,id,'Wishlist','On Order' from unnest($2::uuid[]) id`, [owner, ids]);
  const legacy = await result(db, 'public.next_read_planning_snapshot()');
  const s = await snapshot(db);
  assert.equal(legacy.candidates.length, 72);
  assert.equal(s.candidates.length, 48);
  assert.ok(s.candidates.some(c => c.synopsis?.length === 480));
  assert.equal(s.candidates.some(c => 'acquisition_signal' in c || 'next_fit' in c), false);

  const theme = await record(db, 'context:metadata');
  const accepted = await publish(db, 'proposal:metadata', await snapshot(db), choices([bookId(8)], `context:${theme}`));
  assert.equal(accepted.queue[0].book_id, bookId(8));
  await db.query("update public.books set notes='An unrelated private note' where id=$1", [bookId(8)]);
  assert.equal((await refresh(db)).refreshed, false);
  await db.query("update public.books set synopsis='The synopsis was corrected.' where id=$1", [bookId(8)]);
  assert.equal((await refresh(db)).refreshed, true);
  assert.equal((await storedQueue(db)).every(q => q.ranking_details.decision_origin === 'fallback'), true);
  await result(db, 'private.record_up_next_intent($1,null,$2,$3)', [owner, 'transition:changed-preference', {
    desired_book_ids: [bookId(11), bookId(3)]
  }]);
  const changed = await snapshot(db);
  assert.equal(changed.publication_revision, 1);
  assert.ok(changed.observations.some(observation => observation.id === theme));
  assert.deepEqual(changed.queue.slice(0, 2).map(q => q.book_id), [bookId(11), bookId(3)]);
});
