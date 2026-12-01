import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { enrichmentDb } from '../helpers/enrichment-db.js';
import { bookId, owner, other } from '../helpers/planner-db.js';
import { scannedIsbn } from '../../src/utils/scanned-isbn.js';

const isbn = '9780316153409';
const second = '9780307277671';
const outsider = '9780802130303';
const fixture = '9780143127741';
const newBook = '9780141439518';
const work = bookId(1);
const wishlist = bookId(2);
const recommendation = bookId(3);
const edition = bookId(11);
const otherEdition = bookId(12);
const wishlistEdition = bookId(13);
const active = bookId(21);
const completed = bookId(22);
const automatic = 'https://covers.openlibrary.org/b/id/100-L.jpg';
const improved = 'https://covers.openlibrary.org/b/id/200-L.jpg';
const chosen = 'https://fixture.supabase.co/storage/v1/object/public/book-covers/upload.jpg';

test('normalise ISBN-10 aliases; reject invalid, non-Bookland and music barcodes', () => {
  assert.equal(scannedIsbn('0-316-15340-0'), isbn);
  assert.equal(scannedIsbn('0-316-15340-0', true), null);
  assert.equal(scannedIsbn('0 8044 2957 x'), '9780804429573');
  assert.equal(scannedIsbn(isbn, true), isbn);
  for (const value of ['ISBN 9780316153409', '9780316153408', '4006381333931', '9790001234566', '']) assert.equal(scannedIsbn(value), null);
});

const migration = name => readFile(`supabase/migrations/${name}.sql`, 'utf8');
const definition = (sql, start, end) => sql.slice(sql.indexOf(start), sql.indexOf(end));

test('scanner migration preserves legacy covers, work identity, lifecycle history and independent pagination', async t => {
  const db = await enrichmentDb({ hardened: false });
  t.after(() => db.close());
  await db.exec(`
    create or replace function auth.uid() returns uuid language sql stable as $$select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid$$;
    insert into auth.users values ('${owner}'),('${other}');
    update private.app_state set owner_user_id='${owner}';
    select set_config('request.jwt.claim.sub','${owner}',false);
    grant usage on schema auth,private to authenticated,anon,service_role;
    grant execute on function private.is_owner() to authenticated;
    grant select,insert,update,delete on all tables in schema public to authenticated;
    grant usage,select on all sequences in schema public to authenticated;
    alter table public.recommendations add column if not exists is_active boolean default true,
      add column if not exists deactivated_at timestamptz,add column if not exists deactivation_reason text;
    alter table public.editions add column if not exists physical_dimensions text,add column if not exists chapter_map_source text,
      add column if not exists chapter_map_status text,add column if not exists chapter_map_last_checked_at timestamptz;
  `);
  for (const version of ['20260907182827_add_book_admin_editor','20260908061803_add_browse_and_switch_editions',
    '20260908152906_add_existing_book_to_library','20261125192148_preserve_work_publication_year']) await db.exec(await migration(version));
  const stability = await migration('20261009184736_reading_room_stability');
  await db.exec(definition(stability, 'create or replace function public.save_cover_selection(', '-- Preserve column ordering'));
  await db.exec(await readFile('tests/fixtures/v-library-deployed-phase-one.sql', 'utf8'));
  await db.exec(await migration('20261129092316_phase1_reading_progress_integrity'));
  const narrative = await migration('20261130141246_phase4a_narrative_intelligence');
  await db.exec(definition(narrative, 'alter table public.reading_sessions add column', 'alter table public.edition_chapters alter column'));
  await db.exec(definition(narrative, 'create function private.invalidate_narrative_position', 'create table private.narrative_research_work'));
  await db.exec(definition(narrative, 'create table private.narrative_reading_spans', 'create table private.narrative_section_completions'));
  await db.exec('create function private.recommendation_connector_check(uuid) returns void language plpgsql as $$begin assert private.is_owner(); end$$;');
  await db.exec(definition(narrative, 'create function private.narrative_position(', 'create function private.current_narrative_publication('));
  // The browser RPC consumes only existence. Research publication is covered by the Phase 4A release tests.
  await db.exec('create function private.reviewed_narrative_sections(uuid) returns setof integer language sql as $$select 1 where false$$;');

  await db.exec(`
    insert into public.books(id,title,cover_url_preferred,cover_source) values
      ('${work}','Test Journey','${chosen}','Google Books'),('${wishlist}','Wishlist Title',null,null),('${recommendation}','Recommended Title',null,null);
    insert into public.authors(name) values ('Example Author');
    insert into public.book_authors(book_id,author_id) select b.id,a.id from public.books b cross join public.authors a;
    insert into public.editions(id,book_id,isbn10,page_count,cover_url,cover_source,owned) values
      ('${edition}','${work}','0316153400',336,'${chosen}','Open Library',true),
      ('${otherEdition}','${work}',null,356,'${automatic}','Automatic · Open Library',true);
    update public.editions set isbn13='${second}' where id='${otherEdition}';
    insert into public.editions(id,book_id,google_books_volume_id) values ('${wishlistEdition}','${wishlist}','existing-volume');
    insert into public.library_entries(user_id,book_id,overall_status,ownership_status,current_edition_id,current_page,total_pages) values
      ('${owner}','${work}','Currently Reading','Owned','${edition}',290,302),('${owner}','${wishlist}','Wishlist','Not Owned',null,null,null);
    insert into public.recommendations(user_id,book_id,recommendation_status) values ('${owner}','${recommendation}','New');
    insert into public.reading_sessions(id,user_id,book_id,edition_id,status,current_page,total_pages,user_rating_5) values
      ('${active}','${owner}','${work}','${edition}','Reading',290,302,null),('${completed}','${owner}','${work}','${edition}','Completed',302,302,4.5);
  `);
  await db.exec(await migration('20261201054430_barcode_edition_accuracy'));

  const rows = async (sql, args) => (await db.query(sql, args)).rows;
  const scalar = async (sql, args) => Object.values((await rows(sql, args))[0])[0];
  const lookup = (code, target = null, result = null) => scalar('select public.resolve_scanned_isbn($1,$2,$3)', [code, target, result]);
  const save = (code, resolution, { target = null, result = null, action = 'verify', confirmed = false } = {}) =>
    scalar('select public.save_scanned_isbn($1,$2,$3,$4,$5,$6)', [code, target, result, action, resolution.snapshot || null, confirmed]);

  assert.deepEqual(await rows('select cover_provenance,cover_url_preferred from public.books where id=$1', [work]), [{ cover_provenance: 'unknown', cover_url_preferred: chosen }]);
  await db.exec('set role authenticated');
  await assert.rejects(lookup('4006381333931'), /Invalid book ISBN/);
  const owned = await lookup(isbn, work);
  assert.equal(owned.edition_id, edition);
  assert.deepEqual(owned.warnings, []);
  assert.equal((await lookup(isbn, wishlist)).state, 'wrong_work');
  assert.equal((await save(isbn, owned, { target: work, result: { isbn13: isbn, publisher: 'Example Press', page_count: 399, cover_url: improved, provider: 'Open Library' } })).verified, true);
  assert.deepEqual(await rows('select isbn13,page_count,page_count_verified,cover_url,publisher from public.editions where id=$1', [edition]),
    [{ isbn13: isbn, page_count: 336, page_count_verified: false, cover_url: chosen, publisher: 'Example Press' }]);
  assert.equal(await scalar('select reading_total_pages from public.v_library where id=$1', [work]), 302);
  await scalar('select public.set_book_page_count($1,336,$2)', [work, 'physical copy confirmation']);
  assert.equal(await scalar('select printed_pagination_verified from public.v_library where id=$1', [work]), true);
  await db.exec('reset role');
  assert.equal(await scalar('select exact_edition from private.narrative_position($1,$2)', [owner, active]), true);
  await scalar('select public.save_reading_progress($1,290,302)', [work]);
  const progress = await scalar('select max(id) from public.progress_logs where session_id=$1', [active]);
  assert.equal(await scalar('select private.record_narrative_reading_span($1,$2,$3,$4,275,290,$5)', [owner, active, edition, progress, 'reader:fixture']), 'recorded');
  assert.equal(await scalar('select count(*) from private.narrative_read_spans($1,$2)', [owner, active]), 1);

  await db.exec('set role authenticated');
  const conflict = await lookup(second, work);
  assert.equal(conflict.warnings.length, 2);
  assert.equal((await save(second, conflict, { target: work })).state, 'changed');
  assert.equal((await save(second, conflict, { target: work, confirmed: true, result: { isbn13: second, cover_url: improved, provider: 'Open Library' } })).corrected, true);
  assert.equal(await scalar('select cover_url from public.v_library where id=$1', [work]), chosen);
  assert.equal(await scalar('select cover_url from public.editions where id=$1', [otherEdition]), improved);
  await db.exec('reset role');
  assert.equal(await scalar('select exact_edition from private.narrative_position($1,$2)', [owner, active]), false);
  assert.equal(await scalar('select count(*) from private.narrative_read_spans($1,$2)', [owner, active]), 0);
  assert.deepEqual(await rows('select edition_id,total_pages,current_page,printed_position_needs_confirmation,user_rating_5::text from public.reading_sessions order by id'), [
    { edition_id: otherEdition, total_pages: 302, current_page: 290, printed_position_needs_confirmation: true, user_rating_5: null },
    { edition_id: edition, total_pages: 302, current_page: 302, printed_position_needs_confirmation: false, user_rating_5: '4.50' }
  ]);

  await db.exec('set role authenticated');
  await scalar('select public.set_book_page_count($1,356,$2)', [work, 'physical copy confirmation']);
  await scalar('select public.save_reading_progress($1,301,302)', [work]);
  await db.exec('reset role');
  assert.equal(await scalar('select exact_edition from private.narrative_position($1,$2)', [owner, active]), true);
  assert.equal(await scalar('select count(*) from private.narrative_read_spans($1,$2)', [owner, active]), 0);
  const readingProgress = await scalar('select public.save_reading_progress($1,302,302)', [work]);
  assert.equal(readingProgress.progress_percent, 100);
  await db.query("update public.reading_sessions set status='Paused' where id=$1", [active]);
  await db.query("update public.library_entries set overall_status='Paused' where book_id=$1", [work]);
  assert.equal(await scalar('select public.start_reading($1,$2,356)', [work, otherEdition]), active);
  assert.equal(await scalar('select total_pages from public.reading_sessions where id=$1', [active]), 302);

  await db.exec("set role service_role; select set_config('request.jwt.claim.sub','',false)");
  await db.query('update public.books set cover_url_preferred=$1 where id=$2', [improved, work]);
  await db.query('update public.editions set cover_url=$1 where id=$2', [improved, edition]);
  await db.query('update public.editions set cover_url=$1 where id=$2', [automatic, otherEdition]);
  assert.equal(await scalar('select cover_url_preferred from public.books where id=$1', [work]), chosen);
  assert.equal(await scalar('select cover_url from public.editions where id=$1', [edition]), chosen);
  assert.equal(await scalar('select cover_url from public.editions where id=$1', [otherEdition]), improved);
  await scalar("select public.save_cover_selection($1,$2,$3,$4,'Uploaded image','Reader photo',true,true)", [owner, work, otherEdition, chosen]);
  assert.equal(await scalar('select cover_provenance from public.books where id=$1', [work]), 'manual_upload');
  await db.exec('reset role; set role authenticated');
  await db.query("select set_config('request.jwt.claim.sub',$1,false)", [owner]);
  await scalar('select public.reset_automatic_cover($1)', [work]);
  assert.equal(await scalar('select cover_url_preferred from public.books where id=$1', [work]), null);
  assert.equal(await scalar("select count(*) from public.book_cover_candidates where book_id=$1 and source_url=$2", [work, chosen]), 1);
  const provider = (code, title) => ({ isbn13: code, title, authors: ['Example Author'], publisher: 'Example Press', provider: 'Google Books' });
  for (const [code, id, title, action] of [[outsider, wishlist, 'Wishlist Title', 'library'], [fixture, recommendation, 'Recommended Title', 'wishlist']]) {
    const result = provider(code, title);
    if (id === wishlist) result.google_books_volume_id = 'existing-volume';
    assert.equal((await lookup(code)).state, 'lookup');
    const resolved = await lookup(code, null, result);
    assert.equal(resolved.book_id, id);
    if (id === wishlist) assert.equal(resolved.edition_id, wishlistEdition);
    assert.equal((await save(code, resolved, { action, result })).added, true);
  }
  assert.equal(await scalar('select count(*) from public.books'), 3);
  assert.deepEqual(await rows('select ownership_status from public.library_entries order by book_id'),
    [{ ownership_status: 'Owned' }, { ownership_status: 'Owned' }, { ownership_status: 'Not Owned' }]);
  assert.equal(await scalar('select count(*) from public.library_accuracy() where confirmed'), 2);
  const newResult = provider(newBook, 'New Catalogue Work');
  const newResolution = await lookup(newBook, null, newResult);
  assert.equal(newResolution.state, 'new');
  const newSaved = await save(newBook, newResolution, { action: 'library', result: newResult });
  assert.equal(newSaved.verified, true);
  assert.equal(newSaved.background_enrichment, true);
  assert.equal((await save(newBook, newResolution, { action: 'library', result: newResult })).state, 'changed');
  assert.equal(await scalar('select count(*) from public.books'), 4);
  await db.query("select set_config('request.jwt.claim.sub',$1,false)", [other]);
  await assert.rejects(lookup(isbn), /Not authorized/);
  await assert.rejects(scalar('select public.reset_automatic_cover($1)', [work]), /Not authorized/);
  assert.equal(await scalar('select count(*) from public.library_accuracy()'), 0);
});
