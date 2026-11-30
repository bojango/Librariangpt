import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { bookId, other, owner, plannerDb, seed, sessionId } from '../helpers/planner-db.js';

const migration = 'supabase/migrations/20261129133020_phase3_context_evidence.sql';
const observation = {
  kind: 'thematic_interest', topic_key: 'archaeological-exploration', stance: 'seek',
  basis: 'explicit', confidence: 'High', evidence_strength: 'Strong',
  summary: 'The reader wants to explore archaeological adventure across multiple books.',
  source_kind: 'conversation', source_ref: 'message:phase3-fixture',
  established_at: '2026-11-23T12:53:00Z'
};

test('Phase 3 context evidence uses the Phase 1 schema and preserves owner authority', async t => {
  const db = await plannerDb();
  t.after(() => db.close());
  await seed(db);
  await db.exec(await readFile(migration, 'utf8'));

  const rows = async (sql, params = []) => (await db.query(sql, params)).rows;
  const record = async (key, evidence = observation) =>
    (await rows('select public.record_librarian_context($1,$2::jsonb) as id', [key, evidence]))[0].id;
  const current = async () => (await rows('select id from public.v_current_librarian_context order by id')).map(row => row.id);
  const claim = async (user = owner) => db.query("select set_config('request.jwt.claim.sub',$1,false)", [user]);
  const history = () => rows(`select id, kind, basis, stance, source_ref, supersedes_id
    from public.librarian_context_evidence order by recorded_at,id`);

  await db.exec('set role authenticated');
  let themeId;
  await t.test('replays exact requests and keeps theme distinct from expired appetite', async () => {
    themeId = await record('context:theme');
    assert.equal(await record('context:theme'), themeId);
    assert.equal(await record('context:theme', { ...observation, established_at: '2026-11-23T13:53:00+01:00', expires_at: null }), themeId);
    await assert.rejects(record('context:theme', { ...observation, confidence: 'Low' }), { code: '22023' });

    await record('context:appetite-expired', {
      ...observation, kind: 'appetite', expires_at: '2026-11-25T20:12:00Z'
    });
    assert.deepEqual(await current(), [themeId]);
    assert.equal((await history()).length, 2);
    assert.deepEqual(await rows('select id from public.taste_profile'), []);
    assert.deepEqual(await rows('select id from public.next_read_intents'), []);
    assert.deepEqual(await rows('select id from public.up_next_queue'), []);

    for (const invalid of [
      [], { ...observation, summary: ['invalid'] }, { ...observation, user_id: other },
      { ...observation, recorded_at: observation.established_at },
      { ...observation, established_at: '2026-11-23T12:53:00' },
      { ...observation, established_at: '2999-11-23T12:53:00Z' },
      { ...observation, source_kind: 'reading_feedback', source_ref: 'missing-revision' }
    ]) await assert.rejects(record('context:invalid', invalid), { code: '22023' });
    for (const invalid of [
      { ...observation, kind: 'appetite' }, { ...observation, stance: 'withdraw' },
      { ...observation, evidence_strength: 'Unknown' }, { ...observation, summary: '\t\n' },
      { ...observation, expires_at: '2026-11-23T12:53:00Z' }
    ]) await assert.rejects(record('context:invalid', invalid), { code: '23514' });
    assert.equal((await history()).length, 2);
  });

  await t.test('keeps opposing evidence and preserves history through correction and withdrawal', async () => {
    const opposing = await record('context:opposing', { ...observation, stance: 'avoid', basis: 'inferred' });
    assert.deepEqual(new Set(await current()), new Set([themeId, opposing]));

    await assert.rejects(record('context:inferred-replace', { ...observation, basis: 'inferred', supersedes_id: themeId }), /Invalid previous/);
    await assert.rejects(record('context:cross-topic', { ...observation, topic_key: 'other', supersedes_id: themeId }), /Invalid previous/);
    const correction = { ...observation, stance: 'avoid', supersedes_id: themeId, established_at: '2026-11-25T20:12:00Z' };
    const correctedId = await record('context:correction', correction);
    await assert.rejects(record('context:stale-version', correction), /already superseded/);
    assert.deepEqual(new Set(await current()), new Set([correctedId, opposing]));

    await record('context:withdraw', { ...correction, stance: 'withdraw', supersedes_id: correctedId });
    assert.deepEqual(await current(), [opposing]);
    assert.equal(await record('context:correction', correction), correctedId);
    assert.equal(await record('context:theme'), themeId);
    assert.deepEqual((await history()).filter(row => row.supersedes_id).map(row => row.supersedes_id), [themeId, correctedId]);
  });

  await t.test('validates canonical source ownership and exact source revisions', async () => {
    await db.exec('reset role');
    const revision = '2026-11-23T12:53:00.123456Z';
    const feedback = '90000000-0000-0000-0000-000000000001';
    const foreignFeedback = '90000000-0000-0000-0000-000000000002';
    const intent = '90000000-0000-0000-0000-000000000003';
    await db.query(`insert into public.reading_feedback(id,user_id,book_id,user_feedback,updated_at)
      values ($1,$2,$3,'Exploration appealed to me.',$4),($5,$6,$3,'Foreign response.',$4)`,
    [feedback, owner, bookId(99), revision, foreignFeedback, other]);
    await db.query(`insert into public.next_read_intents(id,user_id,source_session_id,source_book_id,request_key,
      request_payload,state,expiry_reason,expired_at,created_at,updated_at)
      values ($1,$2,$3,$4,'fixture:archived','{}','expired','next_book_started','2026-11-25T20:12:00Z',$5,'2026-11-25T20:12:00Z')`,
    [intent, owner, sessionId, bookId(99), revision]);
    await db.exec('set role authenticated');

    const fromFeedback = { ...observation, source_kind: 'reading_feedback', source_ref: feedback, source_revision: revision };
    const observationId = await record('context:from-feedback', fromFeedback);
    await assert.rejects(record('context:foreign-feedback', { ...fromFeedback, source_ref: foreignFeedback }), /Missing, foreign or stale/);
    const historicalTheme = await record('context:archived-intent', { ...fromFeedback, source_kind: 'next_read_intent', source_ref: intent, basis: 'inferred' });
    assert.ok((await current()).includes(historicalTheme));

    await db.exec('reset role');
    await db.query("update public.reading_feedback set user_feedback='Changed wording' where id=$1", [feedback]);
    await db.exec('set role authenticated');
    await assert.rejects(record('context:stale-feedback', fromFeedback), /Missing, foreign or stale/);
    assert.equal(await record('context:from-feedback', fromFeedback), observationId);
  });

  await t.test('denies direct writes and isolates other accounts, anonymous and service roles', async () => {
    for (const sql of [
      'update public.librarian_context_evidence set summary = \'rewritten\'',
      'delete from public.librarian_context_evidence',
      'insert into public.librarian_context_evidence default values'
    ]) await assert.rejects(db.exec(sql), { code: '42501' });

    await claim(other);
    assert.deepEqual(await current(), []);
    assert.deepEqual(await history(), []);
    await assert.rejects(record('context:unowned'), { code: '42501' });
    await assert.rejects(db.query('select private.record_librarian_context($1,$2::jsonb)', ['context:unowned', observation]), { code: '42501' });
    await claim('');
    await assert.rejects(record('context:unowned'), { code: '42501' });

    await claim();
    for (const role of ['anon', 'service_role']) {
      await db.exec(`set role ${role}`);
      await assert.rejects(record('context:unowned'), { code: '42501' });
      await assert.rejects(current(), { code: '42501' });
    }
  });
});
