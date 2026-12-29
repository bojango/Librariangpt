import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { bookId, owner, plannerDb, sessionId } from './planner-db.js';

export const topic = 'expedition-investigations';
export const shadowPublisher = 'https://www.penguinrandomhouse.com/books/96300/shadow-divers-by-robert-kurson/';
export const shadowGoodreads = 'https://www.goodreads.com/book/show/9530.Shadow_Divers';
export const shadowCover = 'https://images.penguinrandomhouse.com/cover/9780375760983';
export const jungleSource = 'https://www.williamcarlsen.com/';
export const jungleCover = 'https://covers.openlibrary.org/b/isbn/9780062407399-L.jpg';
export const lastDiveSource = 'https://books.google.com/books?id=cnF_QgAACAAJ';
export const lastDiveCover = 'https://covers.openlibrary.org/b/isbn/9780060932596-L.jpg';
export const booksInOrder = [
  ['The Lost City of the Monkey God', ['Douglas Preston'], 'Nonfiction', 'Read'],
  ['The Codex', ['Douglas Preston'], 'Fiction', 'Currently Reading'],
  ['Riptide', ['Douglas Preston', 'Lincoln Child'], 'Fiction', 'Owned - Unread'],
  ['Tyrannosaur Canyon', ['Douglas Preston'], 'Fiction', 'Owned - Unread'],
  ['The Lost City of Z', ['David Grann'], 'Nonfiction', 'Wishlist']
];

const migration = name => readFile(`supabase/migrations/${name}.sql`, 'utf8');
const between = (sql, first, last) => sql.slice(sql.indexOf(first), sql.indexOf(last));

export async function proactiveDb({ updated = true, worker = false, connection } = {}) {
  const db = await plannerDb({ db: connection });
  try {
    const editions = await migration('20260907103646_add_book_metadata_enrichment');
    const ratings = await migration('20260907113807_add_reviews_public_ratings_and_precision_v3');
    const catalogue = await migration('20261026210308_catalogue_enrichment_assessments');
    const barcode = await migration('20261201054430_barcode_edition_accuracy');
    await db.exec(between(editions, 'alter table public.editions', 'create unique index'));
    await db.exec(between(ratings, 'create table if not exists public.public_ratings', 'create or replace function public.save_book_review'));
    await db.exec(await migration('20260907153109_add_metadata_resolution_state'));
    await db.exec(`alter table public.books add column cover_locked boolean default false;
      alter table public.library_entries add column review_notes text;
      alter table public.editions add column identity_locked boolean default false,
        add column exact_copy_verified boolean default false,add column page_count_verified boolean default false;`);
    for (const file of ['20260908080146_ai_recommendation_shelf', '20261020205229_collections_reading_paths',
      '20260908173820_delete_library_book', '20261129133020_phase3_context_evidence', '20261129141800_phase3_contextual_up_next',
      '20261129144834_phase3_dynamic_recommendations', '20261129163251_phase3_up_next_assessments',
      '20261129163311_phase3_thematic_reading_paths', '20261130092923_phase3e_proactive_librarian']) await db.exec(await migration(file));
    await db.exec(between(catalogue, 'alter table public.collection_catalogue_books', 'create table public.collection_assessment_jobs'));
    await db.exec(between(barcode, 'alter table public.books', '-- A provider or storage hostname'));
    await db.exec(between(barcode, 'create function private.scan_isbn13(', 'create function private.scan_label('));
    if (updated) await db.exec(await migration('20261201092150_proactive_librarian_reliability'));
    if (worker) await db.exec(await migration('20261229101101_proactive_librarian_worker'));
    return db;
  } catch (error) {
    await db.close();
    throw error;
  }
}

export async function value(db, expression, args = []) {
  return (await db.query(`select ${expression} as value`, args)).rows[0].value;
}

export async function readerValue(db, expression, args = [], userId = owner) {
  return db.transaction(async tx => {
    await tx.query("select set_config('request.jwt.claim.sub',$1,true)", [userId]);
    await tx.exec('set local role authenticated');
    return value(tx, expression, args);
  });
}

export const themeSnapshot = (db, pathId = null) => value(db, 'private.thematic_path_snapshot($1,$2)', [topic, pathId]);
export const pathRead = (db, pathId = null) => readerValue(db, 'public.read_thematic_paths($1)', [pathId]);
export const claimDiscovery = async db => (await value(db, 'private.claim_librarian_discovery($1,1,false)', [owner])).items[0];
export const saveResearch = (db, claim, result) => value(db, 'private.save_librarian_discovery_research($1,$2,$3,$4,$5,$6)',
  [owner, claim.scope, claim.version, claim.lease_token, claim.fingerprint, result]);
export const publishDiscovery = (db, claim, result) => value(db, 'private.publish_librarian_discovery($1,$2,$3,$4,$5,$6)',
  [owner, claim.scope, claim.version, claim.lease_token, claim.fingerprint, result]);
export const readReceipt = (db, claim) => value(db, 'private.read_librarian_discovery_receipt($1,$2,$3)',
  [owner, claim.scope, claim.version]);
export const followups = db => value(db, 'private.librarian_discovery_followups($1)', [owner]);

export function similarTitlesResearch(claim, pathId) {
  const publisherFact = { url: shadowPublisher, fact: 'The divers investigate an unidentified wartime wreck off New Jersey. This paperback edition has 432 pages.' };
  const authorFact = { url: jungleSource, fact: 'The book follows Stephens and Catherwood documenting Maya sites on a nineteenth-century expedition.' };
  const expected = title => ({ narrative: title,
    reading_order: 'The account stands on its own.', evidence_quality: 'Work identity and narrative premise appear on the linked public source.',
    evidence_refs: Object.keys(claim.inputs.signals), fiction_nonfiction: 'Nonfiction' });
  const shadow = {
    ...expected('Two wreck divers investigate the identity of a wartime submarine they find off the New Jersey coast.'),
    title: 'Shadow Divers', authors: ['Robert Kurson'], publication_year: 2004,
    identifiers: { isbn13: '9780375760983' }, sources: [publisherFact],
    compatibility: 'You enjoyed piecing together the evidence on an expedition. Here, the clues come from dives and wartime archives.',
    appetite: 'A good fit when a tightly focused field investigation appeals.', journey_fit: 'Moves the field investigation from forest to ocean.',
    potential_frustrations: 'The account spends time on diving technique and the cost of the divers’ obsession.',
    metadata: { genre: 'Maritime history', cover_url: shadowCover,
      synopsis: 'Two wreck divers find an unidentified Second World War submarine off New Jersey. Their search takes them between dangerous dives and historical records as they try to learn how the wreck came to be there.',
      edition: { page_count: 432, publisher: 'Random House Trade Paperbacks', format: 'Paperback', publication_year: 2005, source_url: shadowPublisher },
      goodreads: { rating_5: 4.38, rating_count: 39290, source_url: shadowGoodreads, retrieved_on: new Date().toISOString().slice(0, 10) } },
    journey_addition: { path_id: pathId, reasoning: 'Takes the journey’s search for buried evidence underwater, with archival work alongside the dives.' }
  };
  const jungle = {
    ...expected('Two travellers document Maya sites in nineteenth-century Central America.'), title: 'Jungle of Stone',
    authors: ['William Carlsen'], publication_year: 2016, sources: [authorFact],
    compatibility: 'The travel, mapping and documentation echo the expedition fieldwork you enjoyed.',
    appetite: 'A historical expedition with room for biography.', journey_fit: 'Adds a nineteenth-century counterpart to the modern archaeological survey.',
    potential_frustrations: 'There is more nineteenth-century biography and less modern field science.',
    metadata: { genre: 'Archaeological history', cover_url: jungleCover },
    journey_addition: { path_id: pathId, reasoning: 'Returns to Central America through the notebooks and drawings of an earlier expedition.' }
  };
  return { decision: 'researched', reason: 'Two reported expeditions match the reader’s specific interest in how discoveries are made.',
    research_sources: [publisherFact, authorFact], candidates: [shadow, jungle] };
}

export async function seedJourney(db) {
  for (const [index, [title, authors, kind, status]] of booksInOrder.entries()) {
    const id = bookId(index + 1);
    await db.query('insert into public.books(id,title,fiction_nonfiction) values($1,$2,$3)', [id, title, kind]);
    for (const [authorIndex, author] of authors.entries()) {
      await db.query('insert into public.authors(name) values($1) on conflict do nothing', [author]);
      await db.query('insert into public.book_authors(book_id,author_id,author_order) select $1,id,$3 from public.authors where name=$2', [id, author, authorIndex + 1]);
    }
    await db.query('insert into public.library_entries(user_id,book_id,overall_status,ownership_status) values($1,$2,$3,$4)',
      [owner, id, status, status === 'Wishlist' ? 'On Order' : 'Owned']);
  }
  await db.query(`insert into public.reading_sessions(id,user_id,book_id,status,started_at,completed_at) values
    ($1,$2,$3,'Completed',now()-interval '14 days',now()-interval '7 days'),
    (gen_random_uuid(),$2,$4,'Reading',now()-interval '2 days',null)`, [sessionId, owner, bookId(1), bookId(2)]);
  await db.query(`insert into public.collection_catalogue_books(key,title,authors,source_url,verified_at,synopsis,cover_url,publication_year)
    values('jungle-of-stone','Jungle of Stone','William Carlsen',$1,current_date,null,$2,2016),
    ('last-dive','The Last Dive','Bernie Chowdhury',$3,current_date,
      'A technical diver recounts the risks and ambitions of a father-and-son team exploring wrecks.', $4,2000)`,
  [jungleSource, jungleCover, lastDiveSource, lastDiveCover]);
  const refs = [];
  for (const [index, summary] of ['I love expeditions that show how the evidence is found.', 'I want more lost-history investigations that connect fieldwork with the archives.'].entries()) {
    const ref = await value(db, 'private.record_up_next_context($1,$2,$3)', [owner, `context:expedition:${index}`, {
      kind: 'thematic_interest', topic_key: topic, stance: 'seek', basis: 'explicit', confidence: 'High', evidence_strength: 'Strong',
      summary, source_kind: 'conversation', source_ref: `fixture:expedition:${index}`,
      established_at: new Date(Date.now() - 1000).toISOString()
    }]);
    refs.push(`context:${ref}`);
  }
  // Conversation signals above establish the journey. The research test starts with its own fresh feedback-triggered scope.
  await db.exec('delete from private.librarian_discovery_work');
  const snapshot = await themeSnapshot(db);
  const result = await value(db, 'private.publish_thematic_path($1,$2,$3,null,0,$4,$5)', [owner, 'fixture:initial:expeditions', topic,
    snapshot.evidence_revision, { title: 'Expeditions and lost histories', description: 'Follow investigators from the field to the archives.',
      reason: 'The reader keeps returning to expeditions that reconstruct missing history.', evidence_refs: refs,
      entries: booksInOrder.map((_, i) => ({ book_id: bookId(i + 1), reasoning: 'Connects field discovery with the search for historical evidence.', evidence_refs: [refs[0]] })) }]);
  assert.equal(result.status, 'proposed');
  const accepted = await readerValue(db, 'public.change_thematic_path($1,0,$2,$3,$4)', [result.path_id, 'accept', result.proposal_id, {}]);
  assert.equal(accepted.status, 'applied');
  const pinned = await readerValue(db, 'public.change_thematic_path($1,$2,$3,null,$4)',
    [result.path_id, accepted.path.revision, 'edit', { entry_id: accepted.path.entries[2].id, pinned: true }]);
  return { path: pinned.path, refs };
}

export async function saveExpeditionFeedback(db, key = 'feedback:monkey-god:lidar', fields = {}) {
  return value(db, 'private.save_recommendation_feedback($1,$2,$3,$4,$5,$6,$7)', [owner, key, bookId(1), sessionId, {
    reader_words: 'The chapters about finding and checking the ruins were my favourite. I especially liked seeing how their instruments narrowed the search.',
    stage: 'Finished', aspect: topic, sentiment: 'Positive', interpretation: 'The field investigation was the draw, from a first clue to checking physical evidence.',
    strength: 'Strong', confidence: 'High', generalisable: true, ...fields.feedback
  }, fields.id ?? null, fields.revision ?? null]);
}

export async function assessDiscoveredBook(db, recommendationId, ref) {
  const claim = (await value(db, 'private.claim_recommendation_work($1,12)', [owner])).items.find(item => item.recommendation_id === recommendationId);
  assert.ok(claim?.evidence_refs.includes(ref));
  const args = [owner, recommendationId, 'fixture:shadow-divers:assessment', claim.version, claim.lease_token, claim.input_fingerprint,
    { compatibility: { score: 8.9, confidence: 'High', reason: 'The underwater investigation and archival problem-solving match your interest in how expeditions establish what happened.', evidence_refs: [ref] },
      relevance: { score: null, reason: null, evidence_refs: [] }, themes: [topic] }];
  return value(db, 'private.publish_recommendation_assessment($1,$2,$3,$4,$5,$6,$7)', args);
}

export async function proposeAddition(db, path, key, request) {
  const snapshot = await themeSnapshot(db, path.id);
  return value(db, 'private.publish_thematic_addition($1,$2,$3,$4,$5,$6)',
    [owner, key, path.id, path.revision, snapshot.evidence_revision, request]);
}

export const decideAddition = (db, path, id, decision) => readerValue(db, 'public.change_thematic_addition($1,$2,$3,$4)',
  [path.id, path.revision, id, decision]);

export async function publishExpeditionScenario(db) {
  const { path, refs } = await seedJourney(db);
  const feedback = await saveExpeditionFeedback(db);
  const claim = await claimDiscovery(db);
  const result = similarTitlesResearch(claim, path.id);
  const published = await publishDiscovery(db, claim, result);
  assert.equal(published.status, 'completed', JSON.stringify(published));
  const [shadow, jungle] = published.candidates;
  const assessed = await assessDiscoveredBook(db, shadow.recommendation_id, `feedback:${feedback.feedback_id}`);
  assert.equal(assessed.status, 'published', JSON.stringify(assessed));
  const shadowProposal = await proposeAddition(db, path, 'fixture:shadow-divers:addition', { book_id: shadow.book_id, evidence_refs: refs,
    reasoning: result.candidates[0].journey_addition.reasoning, insert_before: path.entries[3].id });
  const jungleProposal = await proposeAddition(db, path, 'fixture:jungle-of-stone:addition', { book_id: jungle.book_id, evidence_refs: refs,
    reasoning: result.candidates[1].journey_addition.reasoning, insert_before: path.entries[3].id });
  assert.equal(shadowProposal.status, 'proposed', JSON.stringify(shadowProposal));
  assert.equal(jungleProposal.status, 'proposed', JSON.stringify(jungleProposal));
  return { path, refs, claim, shadow, jungle, shadowProposal, jungleProposal };
}
