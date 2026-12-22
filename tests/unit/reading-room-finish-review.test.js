import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { enrichmentDb } from '../helpers/enrichment-db.js';
import { owner, other, bookId, sessionId, rpc } from '../helpers/planner-db.js';

const timedId = '50000000-0000-0000-0000-000000000001';
const bookmark = '40000000-0000-0000-0000-000000000001';
const rereadId = '30000000-0000-0000-0000-000000000002';

test('Reading Room finish and final-review RPCs in PostgreSQL', async t => {
  const db = await enrichmentDb();
  t.after(() => db.close());
  await db.exec(`
    create or replace function auth.uid() returns uuid language sql stable as $$
      select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid $$;
    grant usage on schema auth,private to authenticated;
    grant execute on function private.is_owner() to authenticated;
    insert into auth.users values ('${owner}'),('${other}');
    update private.app_state set owner_user_id='${owner}';
    select set_config('request.jwt.claim.sub','${owner}',false);
  `);
  for (const file of [
    '20260907114224_finish_reading_writes_review_feedback.sql',
    '20260908080146_ai_recommendation_shelf.sql',
    '20260907145038_add_edition_chapter_mapping.sql',
    '20260907184340_add_up_next_queue.sql',
    '20260909181552_book_quotes_and_passages.sql',
    '20260913171316_add_reading_card_notes_and_chapter_orchestration.sql',
    '20260913180154_add_reading_checkin_bridge_rpcs.sql',
    '20261001190514_nfc_reading_sessions.sql',
    '20261003055328_active_nfc_reading_sessions.sql',
    '20261003125936_nfc_session_kind.sql',
    '20261010110322_private_profile_activity.sql',
    '20261010154251_timed_reading_activity.sql',
    '20261222120000_reading_room_finish_and_final_review.sql'
  ]) {
    let sql = await readFile('supabase/migrations/' + file, 'utf8');
    if (file.includes('orchestration')) sql = sql.replace(/create or replace view public\.v_library_chapters[\s\S]*?;/gi, '');
    await db.exec(sql);
  }

  const scenario = (name, run) => t.test(name, async () => {
    await db.exec('begin');
    try { await run(); } finally { await db.exec('rollback'); }
  });
  const one = async (query, args) => (await db.query(query, args)).rows[0];
  const setup = async ({ target = 203, kind = 'reading' } = {}) => {
    await db.query("insert into books(id,title) values ($1,'Finish fixture'),($2,'Next book')", [bookId(1), bookId(2)]);
    await db.query(`
      insert into library_entries(user_id,book_id,overall_status,current_page,total_pages,user_review,review_notes)
      values($1,$2,'Currently Reading',180,$3,'Kept handwritten review','Kept handwritten notes'),
      ($1,$4,'Owned - Unread',null,220,null,null)
    `, [owner, bookId(1), target, bookId(2)]);
    await db.query(`
      insert into reading_sessions(id,user_id,book_id,status,started_at,current_page,total_pages)
      values($1,$2,$3,'Reading',now()-interval '1 day',180,$4)
    `, [sessionId, owner, bookId(1), target]);
    await db.query("insert into nfc_bookmarks(id,user_id,name,token_hash,token_hint) values($1,$2,'Fixture',repeat('0',64),'test')", [bookmark, owner]);
    await db.query(`
      insert into reading_time_sessions(id,user_id,bookmark_id,book_id,reading_session_id,started_at,ended_at,start_page,session_kind)
      values($1,$2,$3,$4,$5,'2026-10-01T10:00Z','2026-10-01T11:00Z',180,$6)
    `, [timedId, owner, bookmark, bookId(1), sessionId, kind]);
  };
  const finish = (page = 203, finishBook = true, kind = 'reading', rating = null, canonical = sessionId) =>
    rpc(db, 'finish_nfc_reading_session', [timedId, page, false, kind, finishBook, rating, canonical]);
  const status = () => one(`select r.status, r.current_page, r.user_rating_5, l.overall_status,
    l.current_page as library_page,l.user_review,l.review_notes,t.progress_state,t.end_page,t.finished_book
    from reading_time_sessions t join reading_sessions r on r.id=t.reading_session_id
    join library_entries l on l.book_id=t.book_id and l.user_id=t.user_id where t.id=$1`, [timedId]);
  const history = () => one(`select
    (select count(*)::int from library_events where event_type='reading_finished') finishes,
    (select count(*)::int from progress_logs) progress,
    (select count(*)::int from reading_time_sessions) timers,
    (select count(*)::int from reading_sessions) lifecycle`);

  await scenario('finishes 203/203 once, with optional rating and original timer timestamps', async () => {
    await setup();
    const timestamps = () => one('select started_at,ended_at from reading_time_sessions where id=$1', [timedId]);
    const before = await timestamps();
    await db.exec('set local role authenticated');
    assert.equal((await finish(203, true, 'reading', 4.25)).book_finished, true);
    assert.equal((await finish()).book_finished, true);
    await db.exec('reset role');
    assert.deepEqual(await timestamps(), before);
    assert.deepEqual(await status(), {
      status: 'Completed', current_page: 203, user_rating_5: '4.25', overall_status: 'Read', library_page: 203,
      user_review: 'Kept handwritten review', review_notes: 'Kept handwritten notes',
      progress_state: 'submitted', end_page: 203, finished_book: true
    });
    assert.deepEqual(await history(), { finishes: 1, progress: 1, timers: 1, lifecycle: 1 });
    assert.deepEqual(await one('select page,source from progress_logs'), { page: 203, source: 'nfc' });
  });

  await scenario('ordinary progress and timer save at 203/203 leave the book open', async () => {
    await setup();
    await rpc(db, 'update_reading_progress', [bookId(1), 203, 'frontend']);
    assert.equal((await status()).status, 'Reading');
    await finish(203, false);
    assert.equal((await status()).overall_status, 'Currently Reading');
    await finish(203, false);
    await assert.rejects(finish(), /saved without finishing/);
    assert.deepEqual(await history(), { finishes: 0, progress: 2, timers: 1, lifecycle: 1 });
  });

  for (const [name, options, page, kind, error, expected] of [
    ['partial', {}, 202, 'reading', /target or edition/, 202],
    ['unknown target', { target: null }, 203, 'reading', /target or edition/, 203],
    ['test timer', { kind: 'test' }, 203, 'test', /no longer eligible/, 180]
  ]) await scenario(name + ' preserves ordinary save', async () => {
    await setup(options);
    await assert.rejects(finish(page, true, kind), error);
    await assert.rejects(finish(203, true, 'reading', null, rereadId), /no longer eligible/);
    assert.equal((await status()).progress_state, 'pending');
    await finish(page, false, kind);
    assert.equal((await status()).current_page, expected);
    assert.equal((await status()).status, 'Reading');
  });

  await scenario('final timer write failure rolls back canonical progress, rating and event', async () => {
    await setup();
    await db.exec(`
      create function fail_timer() returns trigger language plpgsql as $$
      begin raise exception 'simulated timer write failure'; end $$;
      create trigger fail_timer before update on reading_time_sessions for each row
        when (new.finished_book) execute function fail_timer();
    `);
    await assert.rejects(finish(203, true, 'reading', 3), /simulated timer write failure/);
    assert.equal((await status()).current_page, 180);
    assert.equal((await status()).user_rating_5, null);
    assert.equal((await status()).status, 'Reading');
    assert.equal((await status()).progress_state, 'pending');
    assert.deepEqual(await history(), { finishes: 0, progress: 0, timers: 1, lifecycle: 1 });
    await db.exec('drop trigger fail_timer on reading_time_sessions');
    await finish();
    assert.equal((await status()).user_rating_5, null);
  });

  await scenario('reread completions have independent review and prompt states', async () => {
    await setup();
    await finish(203, true, 'reading', 4);
    await db.query(`
      insert into reading_feedback(user_id,book_id,session_id,reading_stage,aspect,user_feedback)
      values ($1,$2,$3,'Post-read','Overall Review','Rating: 4.00/5')
    `, [owner, bookId(1), sessionId]);
    const snapshot = async () => (await one('select reading_checkin_bridge_snapshot() result')).result;
    const claim = (book, id) => rpc(db, 'claim_reading_final_review_checkin', [book, id]);
    const save = (book, id, raw = '  The quiet ending worked for me.  ') =>
      rpc(db, 'save_reading_final_review', [book, id, 'I enjoyed the understated ending.', raw]);
    await db.exec('set local role authenticated');
    await assert.rejects(claim(bookId(1), sessionId), /permission denied/);
    await assert.rejects(save(bookId(1), sessionId), /permission denied/);
    await db.exec('reset role');

    await db.exec('set local role service_role');
    const first = await snapshot();
    assert.equal(first.state.current_book, null);
    assert.equal(first.recent_completion.session_id, sessionId);
    assert.deepEqual(first.recent_completion, first.state.recent_completion);
    assert.equal(first.recent_completion.final_review_captured, false);
    assert.equal(first.recent_completion.rating, 4);
    assert.equal(first.recent_completion.last_final_review_checkin, null);
    assert.equal((await claim(bookId(2), sessionId)).claimed, false);
    assert.equal((await claim(bookId(1), sessionId)).claimed, true);
    assert.equal((await claim(bookId(1), sessionId)).claimed, false);
    assert.equal((await snapshot()).recent_completion.final_review_captured, false);
    assert.ok((await snapshot()).recent_completion.last_final_review_checkin.id);
    await assert.rejects(save(bookId(1), sessionId, '4 stars'), /qualitative/);
    await db.exec('reset role');

    await db.query(`insert into reading_sessions(id,user_id,book_id,session_type,status,completed_at,current_page,total_pages)
      values($1,$2,$3,'Reread','Completed',now()-interval '1 hour',203,203)`, [rereadId, owner, bookId(1)]);
    await db.query("update library_entries set overall_status='Currently Reading' where book_id=$1", [bookId(2)]);
    await db.query("insert into reading_sessions(user_id,book_id,status,current_page,total_pages) values($1,$2,'Reading',24,220)", [owner, bookId(2)]);

    await db.exec('set local role service_role');
    const second = await snapshot();
    assert.equal(second.state.current_book.book_id, bookId(2));
    assert.equal(second.recent_completion.session_id, rereadId);
    assert.equal(second.recent_completion.last_final_review_checkin, null);
    const saved = await save(bookId(1), rereadId);
    assert.equal(saved.saved, true);
    assert.deepEqual(await save(bookId(1), rereadId, 'An attempted repeat.'), { saved: false, feedback_id: saved.feedback_id });
    assert.equal((await claim(bookId(1), rereadId)).reason, 'review_captured');
    assert.equal((await snapshot()).recent_completion.session_id, sessionId);
    await save(bookId(1), sessionId);
    assert.equal((await snapshot()).recent_completion.final_review_captured, true);
    await db.exec('reset role');

    assert.deepEqual(await one('select user_feedback,session_id from reading_feedback where id=$1', [saved.feedback_id]),
      { user_feedback: '  The quiet ending worked for me.  ', session_id: rereadId });
    assert.deepEqual(await one('select final_review_summary,user_rating_5 from reading_sessions where id=$1', [rereadId]),
      { final_review_summary: 'I enjoyed the understated ending.', user_rating_5: null });
    assert.equal((await status()).review_notes, 'Kept handwritten notes');
    assert.equal((await one('select reading_checkin_progress_state($1) result', [other])).result.recent_completion, null);
  });
});
