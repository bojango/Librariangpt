import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { bookId, owner, plannerDb, queue, rpc, sessionId } from '../helpers/planner-db.js';
import { enrichmentDb } from '../helpers/enrichment-db.js';

const readingMigration = 'supabase/migrations/20261129092316_phase1_reading_progress_integrity.sql';
const deployedLibrary = 'tests/fixtures/v-library-deployed-phase-one.sql';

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
    create or replace function auth.uid() returns uuid language sql stable as $$
      select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid $$;
    insert into auth.users values ('${owner}'),('${bookId(9)}');
    update private.app_state set owner_user_id='${owner}';
    select set_config('request.jwt.claim.sub','${owner}',false);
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
  await db.exec(await readFile(deployedLibrary, 'utf8'));
  await db.exec(await readFile(readingMigration, 'utf8'));
  await db.exec(`
    create function private.reject_fixture_progress() returns trigger language plpgsql as $$
    begin
      if new.page=440 then
        if new.total_pages_snapshot is distinct from 450
           or not exists(select 1 from public.reading_sessions where id=new.session_id and total_pages=450 and current_page=440)
           or not exists(select 1 from public.library_entries where book_id=new.book_id and total_pages=450 and current_page=440)
           or not exists(select 1 from public.editions where book_id=new.book_id and page_count=450 and page_count_verified and identity_locked)
           or not exists(select 1 from public.library_events where session_id=new.session_id and event_type='page_count_set') then
          raise exception 'Fixture reached progress insert without the expected first-stage changes';
        end if;
        raise exception 'Injected failure after page-count changes' using errcode='23514';
      end if;
      return new;
    end $$;
    create trigger reject_fixture_progress before insert on public.progress_logs
      for each row execute function private.reject_fixture_progress();
  `);
  await db.exec('begin; set local role authenticated');
  const save = (page, total) => rpc(db, 'save_reading_progress', [bookId(1), page, total]);
  const view = () => db.query('select total_pages,reading_total_pages,edition_page_count from public.v_library').then(result => result.rows[0]);
  const persisted = () => db.query(`select
    (select jsonb_agg(to_jsonb(s)) from reading_sessions s) sessions,
    (select jsonb_agg(to_jsonb(l)) from library_entries l) library,
    (select jsonb_agg(to_jsonb(e)) from editions e) editions,
    (select jsonb_agg(to_jsonb(p)) from progress_logs p) progress,
    (select jsonb_agg(to_jsonb(e)) from library_events e) events`).then(result => result.rows[0]);
  assert.deepEqual(await view(), { total_pages: 432, reading_total_pages: null, edition_page_count: 432 });
  await assert.rejects(save(451, 450), /Page exceeds total pages/);
  assert.deepEqual(await view(), { total_pages: 432, reading_total_pages: null, edition_page_count: 432 });
  assert.equal((await db.query('select count(*) n from public.progress_logs')).rows[0].n, 0);
  const before = await persisted();
  await assert.rejects(save(440, 450), { code: '23514', message: 'Injected failure after page-count changes' });
  assert.deepEqual(await persisted(), before);
  assert.equal((await save(449, 450)).page, 449);
  assert.deepEqual(await view(), { total_pages: 450, reading_total_pages: 450, edition_page_count: 450 });
  assert.deepEqual((await db.query('select page,total_pages_snapshot from public.progress_logs')).rows, [{ page: 449, total_pages_snapshot: 450 }]);
  await db.exec('rollback; begin; set local role anon');
  await assert.rejects(save(90, null), { code: '42501' });
  await db.exec(`rollback; begin; set local role authenticated; select set_config('request.jwt.claim.sub','${bookId(9)}',true)`);
  await assert.rejects(save(90, null), /Not authorized/);
  await db.exec('rollback; begin; set local role service_role');
  await assert.rejects(save(90, null), { code: '42501' });
  await db.exec('rollback');
});

test('the Phase 1 view appends reading pages and preserves every existing cover projection', async t => {
  const db = await enrichmentDb({ hardened: false });
  t.after(() => db.close());
  await db.exec(await readFile(deployedLibrary, 'utf8'));
  await db.exec(`insert into auth.users values ('${owner}')`);
  // Conflicting locked book/edition, edition-only lock, no edition, and a
  // locked book without its own URL. Present false verification is intentional.
  const cases = [
    { book: ['book-cover', 'book-source', true, true], edition: ['edition-cover', 'edition-source', false, true], expected: ['book-cover', 'book-source', true, true] },
    { book: ['book-cover', 'book-source', true, false], edition: ['edition-cover', 'edition-source', false, true], expected: ['edition-cover', 'edition-source', false, true] },
    { book: ['book-cover', 'book-source', true, false], edition: null, expected: ['book-cover', 'book-source', true, false] },
    { book: [null, null, false, true], edition: ['edition-cover', 'edition-source', true, false], expected: ['edition-cover', null, false, true] },
    { book: ['book-cover', 'book-source', true, true], edition: ['edition-cover', 'edition-source', false, false], expected: ['book-cover', 'book-source', true, true] }
  ];
  for (const [i, item] of cases.entries()) {
    const bid = bookId(i + 1);
    const eid = item.edition ? bookId(i + 21) : null;
    await db.query('insert into public.books(id,title,cover_url_preferred,cover_source,cover_verified,cover_locked) values($1,$2,$3,$4,$5,$6)', [bid, `Cover case ${i}`, ...item.book]);
    if (eid) await db.query('insert into public.editions(id,book_id,cover_url,cover_source,cover_verified,cover_locked,page_count) values($1,$2,$3,$4,$5,$6,432)', [eid, bid, ...item.edition]);
    await db.query('insert into public.library_entries(user_id,book_id,current_edition_id,total_pages) values($1,$2,$3,$4)', [owner, bid, eid, i === 0 ? 423 : null]);
  }
  const definition = () => db.query("select pg_get_viewdef('public.v_library'::regclass,true) as sql").then(result => result.rows[0].sql);
  const rows = () => db.query('select to_jsonb(v) as row from public.v_library v order by id').then(result => result.rows.map(({ row }) => row));
  const before = await rows();
  const originalDefinition = await definition();
  await db.exec(await readFile(readingMigration, 'utf8'));
  const after = await rows();
  assert.equal((await definition()).replace(/,\n\s+l\.total_pages AS reading_total_pages(?=\n)/, ''), originalDefinition);
  assert.deepEqual(after.map(({ reading_total_pages, ...legacy }) => legacy), before);
  assert.deepEqual(after.map(row => [row.cover_url,row.cover_source,row.cover_verified,row.cover_locked]), cases.map(item => item.expected));
  assert.deepEqual(after.map(row => row.reading_total_pages), [423, null, null, null, null]);
  assert.equal(after[1].total_pages, 432);
});
