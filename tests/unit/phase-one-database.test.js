import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { bookId, owner, plannerDb, queue, rpc, sessionId } from '../helpers/planner-db.js';
import { enrichmentDb } from '../helpers/enrichment-db.js';

test('the November transition promotes available named books without requiring recommendation records', async t => {
  const db = await plannerDb({ phaseOne: false });
  t.after(() => db.close());
  await db.exec('begin');
  // Selected candidate inputs from the recorded intent/receipt snapshots. IDs,
  // account and dates are synthetic. Keep absent recommendation rows absent.
  const candidates = [
    ['Revelation Space', 'Science Fiction', ['mystery', 'alien archaeology'], 'Owned', 8, true],
    ['Piranesi', 'Fantasy / Mystery', ['exploration', 'labyrinth'], 'Not Owned', 9, true],
    ['The Codex', 'Adventure thriller', [], 'On Order', null, false],
    ['Riptide', 'Adventure thriller', [], 'On Order', 9.4, false],
    ['Tyrannosaur Canyon', 'Science thriller', [], 'On Order', null, false],
    ['Project Hail Mary', 'Hard Science Fiction', ['scientific mystery'], 'Owned', 9.8, true],
    ['Sphere', 'Science Fiction / Techno-thriller', ['deep ocean'], 'Owned', 9.4, true],
    ['The Lost World', 'Science Fiction / Techno-thriller', ['expedition'], 'Owned', 8.9, true],
    ['The Beach', 'Adventure / Psychological Thriller', ['hidden place'], 'Not Owned', 8.8, true],
    ['Roadside Picnic', 'Science Fiction', ['alien artefacts'], 'Owned', 8.6, true],
    ['Pirate Latitudes', 'Historical Adventure', ['pirates'], 'Owned', 6.8, false]
  ];
  for (const [i, [title, genre, themes, ownership, score, soon]] of candidates.entries()) {
    const id = bookId(i + 1);
    await db.query("insert into public.books(id,title,fiction_nonfiction,primary_genre,themes_tags) values($1,$2,'Fiction',$3,$4)", [id, title, genre, themes]);
    await db.query("insert into public.library_entries(user_id,book_id,overall_status,ownership_status,reading_priority) values($1,$2,$3,$4,$5)", [owner, id, ownership === 'Owned' ? 'Owned - Unread' : 'Wishlist', ownership, soon ? 'High' : null]);
    if (score != null) await db.query("insert into public.recommendations(user_id,book_id,match_score_10) values($1,$2,$3)", [owner, id, score]);
  }
  await db.query("insert into public.books(id,title,fiction_nonfiction,primary_genre) values($1,'The Lost City of the Monkey God','Nonfiction','Reportage')", [bookId(99)]);
  await db.query("insert into public.library_entries(user_id,book_id,overall_status,ownership_status,current_page,total_pages) values($1,$2,'Currently Reading','Owned',260,275)", [owner, bookId(99)]);
  await db.query("insert into public.reading_sessions(id,user_id,book_id,status,started_at,current_page,total_pages) values($1,$2,$3,'Reading',now()-interval '10 days',260,275)", [sessionId, owner, bookId(99)]);
  await rpc(db, 'save_next_read_intent', [sessionId, {
    fiction_nonfiction: 'Fiction', preferred_genres: ['adventure', 'mystery', 'thriller'],
    desired_styles: ['lost city / archaeological mystery', 'expedition and exploration', 'dramatic fictional adventure'],
    desired_book_ids: [bookId(3), bookId(4), bookId(5)], confidence: 'High'
  }, 'november-transition']);
  assert.equal((await queue(db))[0].book_id, bookId(1));
  await rpc(db, 'set_book_availability', [bookId(3), 'Owned', null]);
  await rpc(db, 'refresh_up_next');
  const before = (await queue(db)).find(row => row.book_id === bookId(3));
  assert.ok(!before || before.position > 5);

  await db.exec(await readFile('supabase/migrations/20261129092003_phase1_up_next_intent_and_reorder.sql', 'utf8'));
  await rpc(db, 'refresh_up_next');
  const after = await queue(db);
  assert.equal(after[0].book_id, bookId(3));
  assert.match(after[0].reason, /You named it/);
  const snapshot = await rpc(db, 'next_read_planning_snapshot');
  assert.equal(snapshot.candidates.find(row => row.book_id === bookId(3)).match_score_10, null);
  assert.doesNotMatch(snapshot.candidates.find(row => row.book_id === bookId(1)).reason, /change of pace you asked for/);
  assert.equal((await db.query('select count(*) as n from public.recommendations')).rows[0].n, 9);
  await db.exec('rollback');
});

test('progress length and page persist atomically with the stored reading length', async t => {
  const db = await enrichmentDb({ hardened: false });
  t.after(() => db.close());
  await db.exec(`
    create or replace function auth.uid() returns uuid language sql stable as $$ select '${owner}'::uuid $$;
    insert into auth.users values ('${owner}'),('${bookId(9)}');
    update private.app_state set owner_user_id='${owner}';
    insert into public.books(id,title) values ('${bookId(1)}','Reading fixture');
    insert into public.editions(id,book_id,page_count) values ('${bookId(2)}','${bookId(1)}',432);
    insert into public.library_entries(user_id,book_id,overall_status,ownership_status,current_edition_id,current_page)
      values ('${owner}','${bookId(1)}','Currently Reading','Owned','${bookId(2)}',87);
    insert into public.reading_sessions(id,user_id,book_id,edition_id,status,current_page,total_pages)
      values ('${sessionId}','${owner}','${bookId(1)}','${bookId(2)}','Reading',87,423);
    grant usage on schema auth,private to authenticated;
    grant execute on function private.is_owner() to authenticated;
    grant select,insert,update on all tables in schema public to authenticated;
    grant usage,select on all sequences in schema public to authenticated;
  `);
  await db.exec(await readFile('tests/fixtures/v-library-production.sql', 'utf8'));
  await db.exec(await readFile('supabase/migrations/20261129092316_phase1_reading_progress_integrity.sql', 'utf8'));
  await db.exec('begin; set local role authenticated');
  const save = (page, total) => rpc(db, 'save_reading_progress', [bookId(1), page, total]);
  const view = () => db.query('select total_pages,reading_total_pages,edition_page_count from public.v_library').then(result => result.rows[0]);
  assert.deepEqual(await view(), { total_pages: 432, reading_total_pages: null, edition_page_count: 432 });
  await assert.rejects(save(451, 450), /Page exceeds total pages/);
  assert.deepEqual(await view(), { total_pages: 432, reading_total_pages: null, edition_page_count: 432 });
  assert.equal((await db.query('select count(*) n from public.progress_logs')).rows[0].n, 0);
  assert.equal((await save(449, 450)).page, 449);
  assert.deepEqual(await view(), { total_pages: 450, reading_total_pages: 450, edition_page_count: 450 });
  assert.deepEqual((await db.query('select page,total_pages_snapshot from public.progress_logs')).rows, [{ page: 449, total_pages_snapshot: 450 }]);
  await db.exec('rollback; begin; set local role anon');
  await assert.rejects(save(90, null), { code: '42501' });
  await db.exec('rollback');
});
