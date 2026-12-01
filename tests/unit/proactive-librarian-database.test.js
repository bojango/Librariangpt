import test from 'node:test';
import assert from 'node:assert/strict';
import { bookId, other, owner } from '../helpers/planner-db.js';
import { assessDiscoveredBook, claimDiscovery, decideAddition, followups, pathRead, proactiveDb, proposeAddition,
  publishDiscovery, publishExpeditionScenario, readerValue, readReceipt, saveExpeditionFeedback, saveResearch,
  seedJourney, shadowCover, shadowGoodreads, similarTitlesResearch, themeSnapshot, topic, value } from '../helpers/proactive-librarian-db.js';

test('a bad legacy payload leaves the research missing and the work leased', async t => {
  const db = await proactiveDb({ updated: false });
  t.after(() => db.close());
  const { path } = await seedJourney(db);
  await saveExpeditionFeedback(db);
  const claim = await claimDiscovery(db);
  const result = similarTitlesResearch(claim, path.id);
  result.candidates = result.candidates.slice(0, 1).map(({ metadata, journey_addition, potential_frustrations, ...partial }) => partial);
  await assert.rejects(publishDiscovery(db, claim, result), { code: '22023', message: 'Invalid sourced discovery or assessment' });
  assert.equal(await value(db, "(select count(*)::int from public.books where title='Shadow Divers')"), 0);
  assert.equal(await value(db, '(select count(*)::int from private.librarian_discovery_receipts)'), 0);
  assert.equal(await value(db, '(select lease_token=$1 and version>completed_version from private.librarian_discovery_work)', [claim.lease_token]), true);
});

test('research is retained on validation or database failures and retries publish one canonical recommendation per work', async t => {
  const db = await proactiveDb();
  t.after(() => db.close());
  const { path } = await seedJourney(db);
  const feedback = await saveExpeditionFeedback(db);
  const original = await claimDiscovery(db);
  const result = similarTitlesResearch(original, path.id);
  const invalid = structuredClone(result);
  invalid.candidates[0].metadata.goodreads.source_url = 'https://ratings.example.test/shadow-divers';
  assert.deepEqual(await publishDiscovery(db, original, invalid), { status: 'validation_failed', field: 'metadata.goodreads', candidate: 1 });
  assert.equal((await readReceipt(db, original)).status, 'not_found');
  assert.equal(await value(db, '(select research from private.librarian_discovery_work where scope=$1)', [original.scope]).then(x => x.candidates.length), 2);

  await db.exec(`create function private.fixture_fail_edition() returns trigger language plpgsql as $$begin
    if new.isbn13='9780375760983' then raise exception 'fixture: unexpected metadata write failure'; end if;
    return new; end $$;
    create trigger fixture_fail_edition before insert on public.editions for each row execute function private.fixture_fail_edition();`);
  assert.deepEqual(await publishDiscovery(db, original, result), { status: 'publication_error', sqlstate: 'P0001', candidate: 1 });
  assert.equal(await value(db, "(select count(*)::int from public.books where title='Shadow Divers')"), 0);
  assert.equal(await value(db, '(select count(*)::int from public.recommendations)'), 0);
  assert.equal((await readReceipt(db, original)).status, 'not_found');
  await db.exec('drop trigger fixture_fail_edition on public.editions');

  await db.query("update private.librarian_discovery_work set lease_until=now()-interval '1 minute',available_at=now() where scope=$1", [original.scope]);
  assert.equal((await saveResearch(db, original, result)).lease_expired, true);
  assert.deepEqual(await publishDiscovery(db, original, result), { status: 'stale', reason: 'lease_expired', research_saved: true });
  const fresh = await claimDiscovery(db);
  assert.notEqual(fresh.lease_token, original.lease_token);
  assert.equal(fresh.research_matches_inputs, true);
  assert.deepEqual(fresh.research, result);
  assert.equal((await publishDiscovery(db, original, result)).reason, 'lease_replaced');
  assert.equal(await value(db, 'private.retry_librarian_discovery($1,$2,$3,$4,$5)',
    [owner, fresh.scope, fresh.version, fresh.lease_token, 'publication_error']), true);
  assert.equal(await claimDiscovery(db), undefined);
  await db.query('update private.librarian_discovery_work set available_at=now() where scope=$1', [fresh.scope]);
  const reclaimed = await claimDiscovery(db);
  result.candidates.push(result.candidates[0], { ...result.candidates[0], title: 'A Different Wreck', authors: ['Another Writer'] });
  const published = await publishDiscovery(db, reclaimed, result);
  assert.equal(published.status, 'completed', JSON.stringify(published));
  assert.deepEqual(published.candidates.map(x => x.status), ['registered', 'registered', 'duplicate_candidate', 'ambiguous']);
  assert.equal((await publishDiscovery(db, reclaimed, result)).status, 'duplicate');
  assert.equal((await publishDiscovery(db, reclaimed, { ...result, reason: 'A different receipt payload' })).reason, 'receipt_key_used');
  const receipt = await readReceipt(db, reclaimed);
  const [shadow, jungle] = receipt.candidates;
  assert.equal(receipt.status, 'committed');
  assert.equal(shadow.book_persisted, true);
  assert.equal(shadow.recommendation_persisted, true);
  assert.equal(shadow.assessment_id, null);
  assert.equal(shadow.goodreads_persisted, true);
  assert.equal(jungle.goodreads_persisted, false);
  assert.equal(jungle.work_key, 'jungle-of-stone');
  assert.equal(jungle.book_id, await value(db, "(select book_id from public.collection_catalogue_books where key='jungle-of-stone')"));
  assert.equal((await followups(db)).length, 2);

  const visible = await readerValue(db, "(select jsonb_agg(to_jsonb(r) order by r.title) from public.v_ai_recommendations r)");
  assert.deepEqual(visible.map(x => x.title), ['Jungle of Stone', 'Shadow Divers']);
  assert.equal(visible[1].match_score_10, null);
  assert.match(visible[1].why_recommended, /clues come from dives/);
  const detail = await readerValue(db, 'public.read_recommendation_book($1,null)', [shadow.book_id]);
  assert.equal(detail.book.has_library_entry, false);
  assert.equal(detail.book.cover_url, shadowCover);
  assert.equal(detail.book.edition_page_count, 432);
  assert.equal(detail.book.original_publication_year, 2004);
  assert.equal(detail.book.isbn13, '9780375760983');
  assert.equal(detail.book.primary_genre, 'Maritime history');
  assert.match(detail.book.synopsis, /unidentified Second World War submarine/);
  assert.equal(detail.goodreads.source_url, shadowGoodreads);
  assert.equal(detail.goodreads.rating_count, 39290);
  assert.equal(detail.goodreads.rating_5, 4.38);
  assert.equal(detail.goodreads.fetched_at.slice(0, 10), result.candidates[0].metadata.goodreads.retrieved_on);
  assert.equal((await readerValue(db, 'public.read_recommendation_book($1,null)', [jungle.book_id])).goodreads, null);
  await assert.rejects(readerValue(db, 'public.read_recommendation_book($1,null)', [shadow.book_id], other), { code: '42501' });
  await assert.rejects(readerValue(db, 'private.read_librarian_discovery_receipt($1,$2,$3)', [owner, reclaimed.scope, reclaimed.version]), { code: '42501' });

  assert.equal((await assessDiscoveredBook(db, shadow.recommendation_id, `feedback:${feedback.feedback_id}`)).status, 'published');
  const reevaluated = await readerValue(db, 'public.read_recommendation_book($1,null)', [shadow.book_id]);
  assert.equal(reevaluated.recommendation.match_score_10, 8.9);
  assert.match(reevaluated.recommendation.potential_frustrations, /diving technique/);
  assert.ok((await readReceipt(db, reclaimed)).candidates[0].assessment_id);
  assert.equal(await value(db, '(select count(*)::int from public.library_entries where book_id=$1 or book_id=$2)', [shadow.book_id, jungle.book_id]), 0);

  await db.query(`update public.books set metadata_status='manual',cover_locked=true,cover_provenance='manual_selection',
    cover_url_preferred='https://example.test/selected-cover.jpg',synopsis='A reader-corrected summary.' where id=$1`, [shadow.book_id]);
  await db.query(`update public.editions set page_count=430,page_count_verified=true,printed_pagination_verified_at=now(),
    cover_url='https://example.test/other-edition-cover.jpg' where book_id=$1`, [shadow.book_id]);
  await saveExpeditionFeedback(db, 'feedback:monkey-god:field-checks', { feedback: {
    reader_words: 'The physical checks in the field were especially interesting because they gave the survey results a real sense of place.' } });
  await db.query('update private.librarian_discovery_work set available_at=now() where scope=$1', [fresh.scope]);
  const again = await claimDiscovery(db);
  const republished = await publishDiscovery(db, again, similarTitlesResearch(again, path.id));
  assert.equal(republished.candidates[0].book_id, shadow.book_id);
  assert.equal(republished.candidates[0].recommendation_id, shadow.recommendation_id);
  const protectedBook = (await readerValue(db, 'public.read_recommendation_book($1,null)', [shadow.book_id])).book;
  assert.equal(protectedBook.synopsis, 'A reader-corrected summary.');
  assert.equal(protectedBook.cover_url, 'https://example.test/selected-cover.jpg');
  assert.equal(protectedBook.edition_page_count, 430);
});

test('individual review preserves protected positions, grouped changes, live dependencies and prior rejections', async t => {
  const db = await proactiveDb();
  t.after(() => db.close());
  const { path, refs, shadow, jungle, shadowProposal, jungleProposal } = await publishExpeditionScenario(db);
  const lastDive = { work_key: 'last-dive', reasoning: 'Examines the human cost of a different underwater expedition.', evidence_refs: refs };
  const catalogue = await proposeAddition(db, path, 'fixture:last-dive:pending', lastDive);
  assert.equal(catalogue.status, 'proposed');
  assert.equal((await proposeAddition(db, path, 'fixture:last-dive:pending', lastDive)).status, 'duplicate');
  assert.equal((await proposeAddition(db, path, 'fixture:last-dive:duplicate', lastDive)).proposal_id, catalogue.proposal_id);
  assert.equal((await pathRead(db))[0].pending_addition_count, 3);
  const detail = await readerValue(db, 'public.read_recommendation_book(null,$1)', ['last-dive']);
  assert.equal(detail.book.id, null);
  assert.match(detail.book.synopsis, /father-and-son/);
  assert.equal(detail.journeys[0].association, 'awaiting_approval');
  assert.equal(detail.goodreads, null);

  const snapshot = await themeSnapshot(db, path.id);
  const grouped = await value(db, 'private.publish_thematic_path($1,$2,$3,$4,$5,$6,$7)', [owner, 'fixture:group:pending', topic,
    path.id, path.revision, snapshot.evidence_revision, { reason: 'Propose a grouped review.', evidence_refs: refs, entries: [],
      updates: [{ entry_id: path.entries[4].id, reasoning: 'Try the investigation in another location first.', evidence_refs: [refs[0]] }] }]);
  assert.equal(grouped.status, 'pending_review');

  const plan = await value(db, 'private.librarian_journey_plan($1)', [path.id]);
  const reordered = await value(db, 'private.reorder_librarian_journey($1,$2,$3,$4,$5,$6,$7,$8)', [owner, path.id,
    'fixture:journey:reorder', path.revision, plan.revision, [path.entries[4].id, path.entries[3].id],
    'Continue with a reported expedition before returning to fiction.', [refs[0]]]);
  assert.equal(reordered.status, 'applied', JSON.stringify(reordered));
  assert.equal((await decideAddition(db, path, shadowProposal.proposal_id, 'accept')).status, 'stale');
  let current = await pathRead(db, path.id);
  assert.equal(current.pending_additions.length, 3);
  const accepted = await decideAddition(db, current, shadowProposal.proposal_id, 'accept');
  assert.equal(accepted.status, 'applied', JSON.stringify(accepted));
  assert.equal((await decideAddition(db, current, jungleProposal.proposal_id, 'reject')).status, 'stale');
  current = accepted.path;
  assert.equal(current.pending_additions.length, 2);
  assert.deepEqual(current.entries.slice(0, 3).map(({ id, position, reader_pinned }) => [id, position, reader_pinned]),
    path.entries.slice(0, 3).map(({ id, position, reader_pinned }) => [id, position, reader_pinned]));
  assert.equal(current.entries.find(e => e.book.book_id === shadow.book_id).position + 1,
    current.entries.find(e => e.id === path.entries[3].id).position);
  assert.equal(current.entries.find(e => e.book.book_id === bookId(5)).book.ownership_status, 'On Order');
  assert.equal((await readerValue(db, 'public.read_recommendation_book($1,null)', [shadow.book_id])).journeys[0].association, 'member');

  const order = await value(db, 'private.publish_reading_order_dependency($1,$2,$3,0,$4,$5,$6)', [owner, bookId(4), jungle.book_id,
    'essential', 'A controlled fixture for an externally evidenced prerequisite.', [{ url: 'https://example.test/order', fact: 'Sequence fixture only.' }]]);
  assert.equal(order.status, 'published');
  // The dependency is newer than the proposal. Refreshing may provide a valid position.
  assert.equal((await decideAddition(db, current, jungleProposal.proposal_id, 'accept')).status, 'dependency_blocked');
  assert.deepEqual((await followups(db)).map(item => item.book_id), [jungle.book_id]);
  assert.equal((await readerValue(db, 'public.read_recommendation_book($1,null)', [jungle.book_id])).reading_order[0].level, 'essential');
  const refreshedJungle = await proposeAddition(db, current, 'fixture:jungle:later', { book_id: jungle.book_id,
    reasoning: 'Place the book after the newly recorded prerequisite.', evidence_refs: refs });
  assert.equal(refreshedJungle.status, 'proposed');
  assert.equal((await decideAddition(db, current, jungleProposal.proposal_id, 'reject')).reason, 'proposal_changed');
  const rejected = await decideAddition(db, current, refreshedJungle.proposal_id, 'reject');
  assert.equal(rejected.status, 'applied');
  assert.equal(rejected.path.pending_additions.length, 1);
  assert.deepEqual(rejected.path.history.filter(h => /_addition$/.test(h.action)).map(h => [h.action, h.title]),
    [['reject_addition', 'Jungle of Stone'], ['accept_addition', 'Shadow Divers']]);
  assert.equal((await proposeAddition(db, rejected.path, 'fixture:jungle:repeat', { book_id: jungle.book_id,
    reasoning: 'Repeat proposal with fresh evidence.', evidence_refs: refs })).status, 'excluded');
  assert.equal((await followups(db)).length, 0);
  await assert.rejects(readerValue(db, 'public.change_thematic_addition($1,$2,$3,$4)',
    [path.id, rejected.path.revision, catalogue.proposal_id, 'accept'], other), { code: '42501' });
  assert.equal(await value(db, '(select count(*)::int from public.library_entries where book_id=$1 or book_id=$2)', [shadow.book_id, jungle.book_id]), 0);

  await value(db, 'private.record_up_next_context($1,$2,$3)', [owner, 'context:expedition:revised', {
    kind: 'thematic_interest', topic_key: topic, stance: 'seek', basis: 'explicit', confidence: 'High', evidence_strength: 'Strong',
    summary: 'I want more expeditions with archival discoveries, especially when the investigators explain how they verify each clue.',
    source_kind: 'conversation', source_ref: 'fixture:expedition:revised', supersedes_id: refs[0].slice('context:'.length),
    established_at: new Date().toISOString()
  }]);
  assert.equal((await decideAddition(db, rejected.path, catalogue.proposal_id, 'accept')).reason, 'evidence_changed');
  assert.equal((await decideAddition(db, rejected.path, catalogue.proposal_id, 'reject')).status, 'applied');
});
