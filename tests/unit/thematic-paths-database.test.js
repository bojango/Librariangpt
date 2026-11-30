import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { bookId, other, owner, plannerDb, sessionId } from '../helpers/planner-db.js';

const topic = 'archaeological-exploration';
const title = 'Lost Worlds & Forgotten Civilisations';
const journey = [
  ['Thunderhead', ['Douglas Preston', 'Lincoln Child'], 'Fiction', 'An expedition thriller about the search for a lost Ancestral Puebloan settlement.'],
  ['The Lost City of the Monkey God', ['Douglas Preston'], 'Nonfiction', 'A first-hand account of surveying and exploring ruins in Honduras.'],
  ['The Codex', ['Douglas Preston'], 'Fiction', 'A fictional expedition through the Honduran rainforest picks up the landscape of the previous book.'],
  ['The Lost City of Z', ['David Grann'], 'Nonfiction', 'A historical investigation into a different search for a lost city in the Amazon.'],
  ['Riptide', ['Douglas Preston', 'Lincoln Child'], 'Fiction', 'Transfers the excavation and lost-history theme to an island treasure hunt.'],
  ['Tyrannosaur Canyon', ['Douglas Preston'], 'Fiction', 'A fossil discovery and a remote field site broaden the journey into palaeontology.']
];

async function value(db, expression, args = []) {
  return (await db.query(`select ${expression} as value`, args)).rows[0].value;
}

async function setup(t, { phase3e = false } = {}) {
  const db = await plannerDb();
  t.after(() => db.close());
  for (const file of ['20260908080146_ai_recommendation_shelf.sql', '20261020205229_collections_reading_paths.sql',
    '20260908173820_delete_library_book.sql',
    '20261129133020_phase3_context_evidence.sql', '20261129141800_phase3_contextual_up_next.sql',
    '20261129144834_phase3_dynamic_recommendations.sql', '20261129163251_phase3_up_next_assessments.sql',
    '20261129163311_phase3_thematic_reading_paths.sql']) await db.exec(await readFile(`supabase/migrations/${file}`, 'utf8'));
  if (phase3e) {
    // The planner fixture starts after view dependencies have been installed.
    const ratings = await readFile('supabase/migrations/20260907113807_add_reviews_public_ratings_and_precision_v3.sql', 'utf8');
    const table = ratings.slice(ratings.indexOf('create table if not exists public.public_ratings'));
    await db.exec(table.slice(0, table.indexOf(';') + 1));
    await db.exec('alter table public.library_entries add column review_notes text');
    await db.exec(await readFile('supabase/migrations/20261130092923_phase3e_proactive_librarian.sql', 'utf8'));
  }
  for (const [index,[name,authors,kind]] of journey.entries()) {
    const id = bookId(index + 1);
    // The Lost City of Z starts with only a verified catalogue identity.
    if (index === 3) continue;
    await db.query('insert into public.books(id,title,fiction_nonfiction,themes_tags) values($1,$2,$3,$4)',
      [id, name, kind, ['Archaeological exploration']]);
    for (const [authorIndex,author] of authors.entries()) {
      await db.query('insert into public.authors(name) values($1) on conflict do nothing', [author]);
      await db.query('insert into public.book_authors(book_id,author_id,author_order) select $1,id,$3 from public.authors where name=$2', [id,author,authorIndex + 1]);
    }
  }
  await db.exec(`insert into public.collection_catalogue_books(key,title,authors,source_url,verified_at)
    values('lost-z','The Lost City of Z','David Grann','https://example.test/lost-z',current_date),
      ('thunderhead','THUNDERHEAD','Lincoln Child, Douglas Preston','https://example.test/thunderhead',current_date);
    insert into public.collections(key,name,kind,description,source_url)
      values('expeditions','Expeditions','series','Fixture series','https://example.test/series');
    insert into public.collection_memberships values('expeditions','thunderhead',3);`);
  await db.query(`insert into public.library_entries(user_id,book_id,overall_status,ownership_status,total_pages)
    values($1,$2,'Read','Owned',340),($1,$3,'Read','Owned',340),($1,$4,'Owned - Unread','Owned',340),($1,$5,'Wishlist','On Order',340)`,
  [owner,bookId(1),bookId(2),bookId(3),bookId(5)]);
  await db.query(`insert into public.recommendations(user_id,book_id,recommendation_status,is_active,match_score_10,date_recommended)
    values($1,$2,'Acquired',false,8,current_date-30)`,[owner,bookId(2)]);
  await db.query(`insert into public.reading_sessions(id,user_id,book_id,status,started_at,completed_at)
    values($1,$2,$3,'Completed',now()-interval '2 weeks',now()-interval '1 week'),
    (gen_random_uuid(),$2,$4,'Completed',now()-interval '1 week',now()-interval '1 day')`, [sessionId,owner,bookId(1),bookId(2)]);
  // A canonical session overrides the stale unread projection for The Codex.
  await db.query(`insert into public.reading_sessions(user_id,book_id,status,started_at,current_page)
    values($1,$2,'Reading',now(),52)`, [owner,bookId(3)]);
  return db;
}

const observe = (db, key, fields = {}) => value(db, 'private.record_up_next_context($1,$2,$3)', [owner,`context:${key}`,{
  kind:'thematic_interest', topic_key:topic, stance:'seek', basis:'explicit', confidence:'High', evidence_strength:'Strong',
  summary:'I keep returning to archaeological expeditions and lost cities in both fiction and reportage.',
  source_kind:'conversation', source_ref:`message:${key}`, established_at:new Date(Date.now()-1000).toISOString(), ...fields
}]);
const snapshot = (db, id = null) => value(db,'private.thematic_path_snapshot($1,$2)',[topic,id]);
const pathRead = (db, id = null) => value(db,'public.read_thematic_paths($1)',[id]);
const publish = (db, key, s, proposal, id = null, rev = 0, user = owner) => value(db,
  'private.publish_thematic_path($1,$2,$3,$4,$5,$6,$7)',[user,key,topic,id,rev,s.evidence_revision,proposal]);
const change = (db, id, revision, action, proposal = null, edits = {}) => value(db,
  'public.change_thematic_path($1,$2,$3,$4,$5)',[id,revision,action,proposal,edits]);

function proposalFor(s, indexes, {initial = true, refs = s.evidence.filter(e=>e.supports).map(e=>e.ref)} = {}) {
  return {
    ...(initial && {title,description:'Follow real expeditions and fictional excavations into lost settlements.'}),
    reason:'Reader feedback and conversations repeatedly return to archaeological exploration.',
    evidence_refs:refs,
    entries:indexes.map(i=>({ ...(i===3?{work_key:'lost-z'}:{book_id:bookId(i+1)}), reasoning:journey[i][3],
      evidence_refs:[s.evidence.find(e=>e.ref.startsWith('session:') && e.content.book_id===bookId(i+1))?.ref || refs[0]] }))
  };
}

test('historical journey joins canonical and catalogue works, evolves by review, and preserves reader decisions', async t => {
  const db = await setup(t);
  const collection = await value(db,'public.save_reading_path($1,$2)',['expeditions',[{work_key:'thunderhead',selection:'optional'}]]);
  const theme = await observe(db,'journey-conversation');
  const feedback = (await db.query(`insert into public.reading_feedback(user_id,book_id,session_id,sentiment,aspect,user_feedback,
    evidence_strength,confidence,generalisable) values($1,$2,$3,'Positive','Archaeological exploration',
    'The discovery and field archaeology were the part I wanted more of.','Strong','High',true) returning id`, [owner,bookId(1),sessionId])).rows[0].id;
  const work = (await value(db,'private.claim_recommendation_work($1,$2)',[owner,8])).items.find(candidate=>candidate.book.book_id===bookId(2));
  const assessment = await value(db,'private.publish_recommendation_assessment($1,$2,$3,$4,$5,$6,$7)',
    [owner,work.recommendation_id,'assessment:archaeology',work.version,work.lease_token,work.input_fingerprint,{
      compatibility:{score:9,confidence:'High',reason:'The field survey matches the evidenced interest.',evidence_refs:[]},
      ...(work.relevance && {relevance:{score:null,reason:null,evidence_refs:[]}}),themes:['Archaeological Exploration']
    }]);
  assert.equal(assessment.status,'published');
  const recommendation = await value(db,'private.create_librarian_recommendation($1,$2,$3)',
    [owner,'create:riptide-journey',bookId(5)]);
  const nextWork = (await value(db,'private.claim_recommendation_work($1,$2)',[owner,8])).items
    .find(item=>item.recommendation_id===recommendation);
  assert.ok(nextWork.evidence_refs.includes(`feedback:${feedback}`));
  const nextAssessment = await value(db,'private.publish_recommendation_assessment($1,$2,$3,$4,$5,$6,$7)',
    [owner,recommendation,'assessment:journey-riptide',nextWork.version,nextWork.lease_token,nextWork.input_fingerprint,{
      compatibility:{score:8.6,confidence:'High',reason:'The island search follows the reader’s interest in field discovery.',
        evidence_refs:[`feedback:${feedback}`]},
      relevance:{score:null,reason:null,evidence_refs:[]},themes:['Archaeological Exploration']
    }]);
  assert.equal(nextAssessment.status,'published');
  const planner = await value(db,'private.librarian_up_next_snapshot()');
  assert.equal(planner.current_reading[0].title,'The Codex');
  assert.deepEqual(new Set(planner.recent_completed.map(book=>book.title)),new Set(journey.slice(0,2).map(book=>book[0])));
  const candidate = planner.candidates.find(book=>book.book_id===bookId(5));
  assert.equal(candidate.compatibility_source,'assessment');
  assert.equal(candidate.match_score_10,8.6);
  const planned = await value(db,'private.publish_librarian_up_next($1,$2,$3,$4,$5)',
    [owner,'queue:journey-riptide',planner.revision,planner.expires_at,[{book_id:bookId(5),
      reason:'Continue the expedition theme after The Codex.',confidence:'High',evidence_refs:[`context:${theme}`]}]]);
  assert.equal(planned.status,'published');
  assert.equal(planned.queue.find(book=>book.book_id===bookId(5)).ranking_details.decision_origin,'librarian');
  assert.equal((await value(db,'private.claim_recommendation_work($1,$2)',[owner,8])).items.length,0);
  let s = await snapshot(db);
  assert.ok(s.candidate_topics.includes(topic));
  assert.ok(s.evidence.find(e=>e.ref===`feedback:${feedback}`).supports);
  assert.ok(s.evidence.find(e=>e.ref===`assessment:${assessment.assessment_id}`));
  const monkeyOutcome = s.evidence.find(e=>e.ref.startsWith('session:') && e.content.book_id===bookId(2));
  assert.ok(monkeyOutcome.content.outcome_id);
  assert.equal(monkeyOutcome.content.actual.status,'Completed');
  const proposal = proposalFor(s,[0,1,2,3]);
  const duplicateWork = { work_key:'thunderhead', reasoning:'Same work via the catalogue.', evidence_refs:proposal.evidence_refs };
  await assert.rejects(publish(db,'duplicate-alias',s,{...proposal,entries:[...proposal.entries,duplicateWork]}),{code:'22023'});
  const initial = await publish(db,'initial',s,proposal);
  assert.equal(initial.status,'proposed');
  const id = initial.path_id;
  assert.equal((await publish(db,'initial',s,proposal)).status,'duplicate');
  await assert.rejects(publish(db,'initial',s,{...proposal,reason:'Different request.'}),{code:'22023'});
  assert.equal((await publish(db,'same-topic',s,proposal)).status,'existing_path');
  const draft = await pathRead(db,id);
  assert.equal(draft.entries.length,0);
  assert.deepEqual(await value(db,'private.planner_queue($1)',[owner]),planned.queue);
  assert.deepEqual(draft.proposal.entries.map(({book})=>book.reading_state),['completed','completed','current','upcoming']);
  assert.equal(draft.proposal.entries[3].book.work_key,'lost-z');
  assert.equal(draft.proposal.entries[3].book.book_id,null);
  let path = (await change(db,id,0,'accept',initial.proposal_id)).path;
  assert.deepEqual(path.progress,{read:2,total:4});
  assert.deepEqual(path.entries.map(({book})=>book.title),journey.slice(0,4).map(([name])=>name));
  assert.deepEqual(path.entries.slice(0,3).map(({book})=>book.fiction_nonfiction),['Fiction','Nonfiction','Fiction']);
  assert.equal(path.entries[0].book.authors,'Douglas Preston, Lincoln Child');
  await assert.rejects(change(db,id,1,'edit',null,{entry_id:path.entries[0].id,skipped:true}),{code:'22023'});

  // Acquiring a catalogue work resolves its existing membership in place.
  await db.query(`insert into public.books(id,title,fiction_nonfiction) values($1,'The Lost City of Z','Nonfiction')`,[bookId(4)]);
  await db.exec("insert into public.authors(name) values('David Grann')");
  await db.query("insert into public.book_authors(book_id,author_id) select $1,id from public.authors where name='David Grann'",[bookId(4)]);
  assert.equal((await pathRead(db,id)).entries[3].book.book_id,bookId(4));
  s = await snapshot(db,id);
  await assert.rejects(publish(db,'known-alias',s,{...proposalFor(s,[3],{initial:false}),entries:[{...duplicateWork,work_key:'lost-z'}]},id,1),{code:'22023'});

  await observe(db,'expedition-follow-up',{basis:'inferred',confidence:'Medium',evidence_strength:'Moderate',
    summary:'The interest also covers field discoveries and the history around them.'});
  s = await snapshot(db,id);
  const pending = await publish(db,'expeditions-revision',s,proposalFor(s,[4,5],{initial:false}),id,1);
  assert.equal(pending.status,'proposed');
  assert.equal((await publish(db,'competing-revision',s,proposalFor(s,[5],{initial:false}),id,1)).status,'pending_review');
  assert.equal((await pathRead(db,id)).proposal.entries[0].book.ownership_status,'On Order');
  await db.query("select public.set_book_availability($1,'Owned',null)",[bookId(5)]);
  assert.equal((await pathRead(db,id)).proposal.entries[0].book.ownership_status,'Owned');
  const queueAfterReceipt = await value(db,'private.planner_queue($1)',[owner]);
  const movedId = path.entries[3].id;
  path = (await change(db,id,1,'edit',null,{entry_id:movedId,direction:-1})).path;
  assert.deepEqual(path.entries.map(e=>e.book.title),[journey[0][0],journey[1][0],journey[3][0],journey[2][0]]);
  assert.equal((await change(db,id,1,'accept',pending.proposal_id)).status,'stale');
  assert.equal((await publish(db,'stale-revision',s,proposalFor(s,[4,5],{initial:false}),id,1)).status,'stale');
  s = await snapshot(db,id);
  const reason = 'The reader singled out the rainforest survey and field discoveries in this account.';
  const fresh = await publish(db,'revised-expeditions',s,{
    ...proposalFor(s,[4,5],{initial:false}),updates:[{entry_id:path.entries[1].id,reasoning:reason,
      evidence_refs:[monkeyOutcome.ref,`assessment:${assessment.assessment_id}`]}]
  },id,2);
  assert.notEqual((await pathRead(db,id)).entries[1].reasoning,reason);
  assert.equal((await pathRead(db,id)).proposal.updates[0].previous_reasoning,journey[1][3]);
  path = (await change(db,id,2,'accept',fresh.proposal_id)).path;
  assert.deepEqual(path.entries.map(e=>e.book.title),[journey[0][0],journey[1][0],journey[3][0],journey[2][0],journey[4][0],journey[5][0]]);
  assert.deepEqual(path.progress,{read:2,total:6});
  assert.ok(path.entries.every(e=>e.reasoning.length>30));
  assert.equal(path.entries[1].reasoning,reason);
  path = (await change(db,id,3,'edit',null,{entry_id:path.entries[4].id,skipped:true})).path;
  assert.deepEqual(path.progress,{read:2,total:5});
  s = await snapshot(db,id);
  await assert.rejects(publish(db,'cannot-reintroduce-skipped',s,proposalFor(s,[4],{initial:false}),id,4),{code:'22023'});
  await db.exec(`insert into public.collection_catalogue_books(key,title,authors,source_url,verified_at)
    values('another-journey','Another expedition','Another author','https://example.test/another-journey',current_date)`);
  const extra = proposalFor(s,[4],{initial:false});
  delete extra.entries[0].book_id;
  extra.entries[0].work_key = 'another-journey';
  const declined = await publish(db,'decline-extra',s,extra,id,4);
  assert.equal((await change(db,id,4,'decline',declined.proposal_id)).path.entries.length,6);
  await assert.rejects(publish(db,'cannot-reintroduce-declined',s,extra,id,5),{code:'22023'});
  assert.equal((await change(db,id,5,'pause')).path.state,'paused');
  assert.equal((await publish(db,'no-paused-revision',s,extra,id,6)).status,'stale');
  assert.equal((await change(db,id,6,'resume')).path.state,'accepted');
  await db.query(`insert into public.library_entries(user_id,book_id,overall_status,ownership_status,total_pages)
    values($1,$2,'Owned - Unread','Owned',350)`,[owner,bookId(6)]);
  s = await snapshot(db,id);
  const staleOnDeletion = await publish(db,'rethink-canyon',s,{
    ...proposalFor(s,[],{initial:false}),updates:[{entry_id:path.entries[5].id,
      reasoning:'The fossil discovery extends the fieldwork theme.',evidence_refs:[monkeyOutcome.ref]}]
  },id,7);
  assert.equal(staleOnDeletion.status,'proposed');
  // Library deletion continues to work for canonical journey books and invalidates their pending reasoning.
  assert.equal(await value(db,'public.delete_library_book($1)',[bookId(6)]),true);
  assert.deepEqual(await change(db,id,7,'accept',staleOnDeletion.proposal_id),{status:'stale',reason:'identity_changed'});
  assert.equal((await pathRead(db,id)).entries.length,5);
  assert.ok((await pathRead(db,id)).entries.every(({book})=>book.book_id!==bookId(6)));
  assert.equal((await change(db,id,7,'archive')).path.state,'archived');
  assert.equal((await publish(db,'respect-archive',s,proposal)).status,'existing_path');
  const history = (await snapshot(db,id)).history;
  assert.equal(history.find(h=>h.id===pending.proposal_id).status,'superseded');
  assert.ok(history.find(h=>h.id===fresh.proposal_id).evidence.sources.some(e=>e.ref===`feedback:${feedback}`));
  assert.equal(await value(db,"(select official_number::integer from public.collection_memberships where work_key='thunderhead')"),3);
  assert.equal(await value(db,'(select selection from public.reading_path_entries where path_id=$1)',[collection]),'optional');
  assert.equal(await value(db,'(select count(*)::int from public.library_entries)'),4);
  assert.deepEqual(await value(db,'private.planner_queue($1)',[owner]),queueAfterReceipt);
});

test('temporary, weak, duplicated and conflicting evidence cannot publish; reader review detects corrected evidence', async t => {
  const db = await setup(t);
  const message = 'message:one';
  const first = await observe(db,'one',{source_ref:message});
  await observe(db,'temporary',{kind:'appetite'});
  const repeated = await observe(db,'duplicate-message',{source_ref:message});
  let s = await snapshot(db);
  assert.equal((await publish(db,'isolated-interest',s,proposalFor(s,[0,1],{refs:[`context:${first}`,`context:${repeated}`]}))).status,'insufficient_evidence');
  const second = await observe(db,'second',{confidence:'Medium',evidence_strength:'Moderate'});
  s = await snapshot(db);
  const conflicting = await observe(db,'avoid',{stance:'avoid',summary:'I want to leave this subject alone.'});
  const refs = [`context:${first}`,`context:${second}`];
  const proposal = proposalFor(s,[0,1],{refs});
  assert.equal((await publish(db,'pre-conflict',s,proposal)).status,'stale');
  s = await snapshot(db);
  assert.equal((await publish(db,'explicit-conflict',s,proposal)).status,'insufficient_evidence');
  await observe(db,'withdraw-avoid',{stance:'withdraw',supersedes_id:conflicting});
  s = await snapshot(db);
  const pending = await publish(db,'after-withdrawal',s,proposal);
  assert.equal(pending.status,'proposed');
  await assert.rejects(publish(db,'different-owner',s,proposal,null,0,other),{code:'42501'});
  await observe(db,'retract-support',{stance:'withdraw',supersedes_id:second});
  assert.deepEqual(await change(db,pending.path_id,0,'accept',pending.proposal_id),{status:'stale',reason:'evidence_changed'});
  await db.exec('set role authenticated');
  await assert.rejects(snapshot(db),{code:'42501'});
  assert.equal((await pathRead(db,pending.path_id)).state,'proposed');
  assert.equal(await value(db,'(select count(*)::int from public.reading_paths)'),0);
  assert.equal((await change(db,pending.path_id,0,'decline',pending.proposal_id)).path.state,'archived');
  await db.query("select set_config('request.jwt.claim.sub',$1,false)",[other]);
  await assert.rejects(pathRead(db),{code:'42501'});
  await assert.rejects(change(db,pending.path_id,1,'archive'),{code:'42501'});
});

test('Phase 3E replays expeditions through research, reader review, adaptive order and a fresh horizon', async t => {
  const db = await setup(t, { phase3e: true });
  const claim = async () => (await value(db, 'private.claim_librarian_discovery($1,3,false)', [owner])).items;
  const status = () => value(db, 'private.librarian_discovery_status()');
  const complete = (work,result) => value(db, 'private.publish_librarian_discovery($1,$2,$3,$4,$5,$6)',
    [owner,work.scope,work.version,work.lease_token,work.fingerprint,result]);
  const readPlan = id => value(db, 'private.librarian_journey_plan($1)', [id]);
  const reorder = (p,key,order,ref) => value(db, 'private.reorder_librarian_journey($1,$2,$3,$4,$5,$6,$7,$8)',
    [owner,p.path.id,key,p.path.revision,p.revision,order,'A reportage detour fits the reader’s current interest in nonfiction.',[ref]]);
  assert.equal((await status()).pending,0);
  await db.query("update public.reading_sessions set current_page=75 where book_id=$1 and status='Reading'", [bookId(3)]);
  assert.deepEqual(await claim(),[]);

  const monkeySession = await value(db, "(select id from public.reading_sessions where book_id=$1 and status='Completed')", [bookId(2)]);
  const feedback = {
    sentiment:'Positive',aspect:'Archaeological exploration',
    reader_words:'The historical mystery, archaeological expedition and the lidar science were what I loved.',
    interpretation:'Strong interest in expedition science and how a historical investigation works.',
    strength:'Strong',confidence:'High',generalisable:true,stage:'Post-read'
  };
  const save = (key,session,book,fields=feedback) => value(db, 'private.save_recommendation_feedback($1,$2,$3,$4,$5)',
    [owner,key,book,session,fields]);
  const saved = await save('reader:monkey-god:1',monkeySession,bookId(2));
  assert.equal((await status()).pending,1);
  const work = (await claim())[0];
  const ref = 'feedback:'+saved.feedback_id;
  assert.ok(work.inputs.signals[ref]);
  assert.deepEqual(await claim(),[]);
  const unavailable = await value(db,'private.retry_librarian_discovery($1,$2,$3,$4,$5)',
    [owner,work.scope,work.version,work.lease_token,'research_unavailable']);
  assert.equal(unavailable,true);
  assert.equal((await status()).research_unavailable,1);
  assert.deepEqual(await claim(),[]);
  assert.equal((await complete(work,{decision:'no_research_needed',reason:'Old lease',candidates:[]})).status,'stale');
  await db.exec("update private.librarian_discovery_work set available_at=now()-interval '1 second'");
  const retry = (await claim())[0];
  assert.notEqual(work.lease_token,retry.lease_token);
  const candidate = (title,authors,kind) => ({
    title,authors,fiction_nonfiction:kind,narrative:'Field discovery drives the story, with alternating historical context.',
    compatibility:'Directly engages with the reader’s enthusiasm for field investigation.',
    appetite:'Good when the reader wants expedition science and a sustained narrative.',
    journey_fit:'Broadens fieldwork across geography and time.',
    potential_frustrations:'The narrative takes time to orient the reader before the field expedition.',
    reading_order:'No evidence of an essential prerequisite in this controlled fixture.',
    evidence_quality:'Controlled research fixture with a simulated source. This was not fetched externally.',
    evidence_refs:[ref],sources:[{url:'https://example.test/phase3e-fixture',fact:'Simulated catalogue and book evidence.'}]
  });
  const result = {decision:'researched',reason:'The transferable interest is historical investigation, field archaeology and expedition science.',
    research_sources:[{url:'https://example.test/phase3e-fixture',fact:'Simulated search.'}],
    candidates:[
      candidate('Riptide',['Douglas Preston','Lincoln Child'],'Fiction'),
      candidate('The Lost City of Z',['David Grann'],'Nonfiction'),
      {...candidate('Jungle of Stone',['William Carlsen'],'Nonfiction'),identifiers:{isbn13:'9780062407399'}},
      candidate('Tyrannosaur Canyon',['Douglas Preston'],'Fiction')
    ]};
  const resolved = await value(db,'private.lookup_librarian_discoveries($1,$2)',
    [owner,result.candidates.map(({title,authors,identifiers})=>({title,authors,identifiers}))]);
  assert.equal(resolved[0].ownership,'On Order');
  assert.equal(resolved[1].work_key,'lost-z');
  assert.equal(resolved[2].book_id,null);
  const registered = await complete(retry,result);
  assert.equal(registered.status,'completed');
  assert.equal((await complete(retry,result)).status,'duplicate');
  assert.equal(registered.candidates[0].book_id,bookId(5));
  assert.equal(registered.candidates[1].work_key,'lost-z');
  assert.equal(registered.candidates[3].book_id,bookId(6));
  const z = registered.candidates[1].book_id;
  const newBook = registered.candidates[2].book_id;
  assert.equal(await value(db,'(select count(*)::int from public.library_entries where book_id=$1)',[newBook]),0);
  assert.equal(await value(db,'(select count(*)::int from public.books where title=$1)',['Riptide']),1);
  assert.equal(await value(db,"(select book_id from public.collection_catalogue_books where key='lost-z')"),z);
  const assessmentBatch = await value(db,'private.claim_recommendation_work($1,12)',[owner]);
  const assessment = assessmentBatch.items.find(item=>item.recommendation_id===registered.candidates[2].recommendation_id);
  assert.ok(assessment.evidence_refs.includes(ref));
  const scored = await value(db,'private.publish_recommendation_assessment($1,$2,$3,$4,$5,$6,$7)',
    [owner,assessment.recommendation_id,'phase3e:jungle-of-stone',assessment.version,assessment.lease_token,assessment.input_fingerprint,
      {compatibility:{score:8.9,confidence:'Medium',reason:'Field documentation fits the reader’s feedback.',evidence_refs:[ref]},
        relevance:{score:null,reason:null,evidence_refs:[]},themes:['Archaeological exploration']}]);
  assert.equal(scored.status,'published');

  const done = await save('reader:thunderhead:1',sessionId,bookId(1),{...feedback,reader_words:'Searching for a hidden historical settlement was the high point.'});
  assert.ok(done.feedback_id);
  await observe(db,'independent-expedition-observation');
  await db.query("insert into public.library_entries(user_id,book_id,overall_status,ownership_status) values($1,$2,'Owned - Unread','Owned'),($1,$3,'Wishlist','On Order')",
    [owner,bookId(6),z]);
  await db.exec(`insert into public.books(title,fiction_nonfiction,primary_genre)
    select 'Available unrelated '||n,'Fiction','Science Fiction' from generate_series(1,55) n;
    insert into public.library_entries(user_id,book_id,overall_status,ownership_status,reading_priority)
    select '${owner}',id,'Owned - Unread','Owned','High' from public.books where title like 'Available unrelated %';`);
  let s = await snapshot(db);
  const initial = proposalFor(s,[0,1,2,4,3,5]);
  initial.entries.push({book_id:newBook,reasoning:'The early Maya expeditions make a distinct historical continuation.',evidence_refs:[ref]});
  const draft = await publish(db,'phase3e:initial',s,initial);
  assert.equal(draft.status,'proposed');
  let path = (await change(db,draft.path_id,0,'accept',draft.proposal_id)).path;
  assert.deepEqual(path.entries.slice(0,3).map(({book})=>book.reading_state),['completed','completed','current']);
  assert.equal(path.entries.at(-1).book.discovery.journey_fit,result.candidates[2].journey_fit);
  assert.equal(path.entries.at(-1).book.compatibility,8.9);
  assert.equal(path.entries.at(-1).book.overall_status,null);
  path = (await change(db,path.id,path.revision,'focus')).path;
  assert.equal(path.current_focus,true);
  const selected = (await pathRead(db))[0];
  assert.equal(selected.timeline.outside_current,false);
  assert.equal(selected.timeline.entries.find(e=>e.book.reading_state==='current').book.current_page,75);
  let planner = await value(db,'private.librarian_up_next_snapshot()');
  assert.equal(planner.candidates.length,48);
  assert.ok(planner.candidates.some(b=>b.book_id===bookId(6)));
  assert.ok(!planner.candidates.some(b=>b.book_id===newBook));

  const tCanyon = path.entries.find(e=>e.book.book_id===bookId(6));
  path = (await change(db,path.id,path.revision,'edit',null,{entry_id:tCanyon.id,pinned:true})).path;
  const newPosition = path.entries.find(e=>e.book.book_id===bookId(6)).position;
  const appetite = await observe(db,'nonfiction-now',{kind:'appetite',topic_key:'nonfiction',summary:'I want nonfiction next.',
    expires_at:new Date(Date.now()+86400000).toISOString()});
  let plan = await readPlan(path.id);
  const riptide = path.entries.find(e=>e.book.book_id===bookId(5));
  const lostZ = path.entries.find(e=>e.book.book_id===z);
  const jungle = path.entries.find(e=>e.book.book_id===newBook);
  const request = [lostZ.id,riptide.id,jungle.id];
  const reordered = await reorder(plan,'phase3e:nonfiction',request,'context:'+appetite);
  assert.equal(reordered.status,'applied');
  assert.equal((await reorder(plan,'phase3e:nonfiction',request,'context:'+appetite)).status,'duplicate');
  assert.equal((await reorder(plan,'phase3e:stale',request,'context:'+appetite)).status,'stale');
  path = await pathRead(db,path.id);
  assert.equal(path.entries.find(e=>e.id===tCanyon.id).position,newPosition);
  assert.deepEqual(path.entries.slice(3).map(e=>e.book.title),['The Lost City of Z','Riptide','Tyrannosaur Canyon','Jungle of Stone']);
  assert.equal(path.history.find(h=>h.action==='reorder').reason,'A reportage detour fits the reader’s current interest in nonfiction.');
  planner = await value(db,'private.librarian_up_next_snapshot()');
  const upNext = await value(db,'private.publish_librarian_up_next($1,$2,$3,$4,$5)',[owner,
    'phase3e:available-detour',planner.revision,planner.expires_at,[{
      book_id:bookId(6),reason:'An available field-science thriller while the nonfiction prospect is on order.',
      confidence:'Medium',evidence_refs:['context:'+appetite]
    }]]);
  assert.equal(upNext.status,'published');
  assert.equal(upNext.queue.find(item=>item.position===1)?.book_id,bookId(6));
  assert.equal((await pathRead(db,path.id)).entries[3].book.book_id,z);

  const dependency = (before,after,version,level) => value(db,'private.publish_reading_order_dependency($1,$2,$3,$4,$5,$6,$7)',
    [owner,before,after,version,level,'The earlier story establishes a relationship that the later story assumes.',
      [{url:'https://example.test/phase3e-sequence',fact:'Simulated dependency for tests only.'}]]);
  const required = await dependency(z,bookId(5),0,'essential');
  assert.equal(required.status,'published');
  assert.equal((await dependency(bookId(5),z,0,'essential')).status,'cyclic');
  plan = await readPlan(path.id);
  assert.equal((await reorder(plan,'phase3e:unsafe',[riptide.id,lostZ.id,jungle.id],'context:'+appetite)).status,'dependency_blocked');
  const move = {entry_id:riptide.id,direction:-1};
  const prompted = await change(db,path.id,path.revision,'edit',null,move);
  assert.deepEqual(prompted.warnings.map(w=>w.id),[required.dependency_id]);
  planner = await value(db,'private.librarian_up_next_snapshot()');
  assert.ok(!planner.candidates.some(b=>b.book_id===bookId(5)));
  path = (await change(db,path.id,path.revision,'edit',null,{...move,acknowledge:[required.dependency_id]})).path;
  assert.equal(path.entries.find(e=>e.id===riptide.id).reader_pinned,true);
  assert.equal(path.entries.find(e=>e.id===lostZ.id).reader_pinned,false);
  assert.equal(path.order_warnings.length,0);
  assert.equal((await dependency(z,bookId(5),0,'essential')).status,'duplicate');
  const advisory = await dependency(bookId(1),newBook,0,'beneficial');
  assert.equal(advisory.status,'published');
  planner = await value(db,'private.librarian_up_next_snapshot()');
  assert.ok(planner.candidates.some(b=>b.book_id===bookId(5)));

  await db.query("update public.reading_sessions set status='Completed',completed_at=now() where book_id=$1 and status='Reading'", [bookId(3)]);
  const sf = await value(db,"(select id from public.books where title='Available unrelated 1')");
  await db.query("insert into public.reading_sessions(user_id,book_id,status,started_at) values($1,$2,'Reading',now())", [owner,sf]);
  const outside = (await pathRead(db))[0];
  assert.equal(outside.state,'accepted');
  assert.equal(outside.current_focus,true);
  assert.equal(outside.timeline.outside_current,true);
  assert.notEqual(outside.timeline.entries[0].book.book_id,sf);
  const scienceJourney = (await db.query(`insert into public.reading_paths(user_id,kind,topic_key,title,description,origin_reason,state)
    values($1,'thematic','science-fiction','Science fiction','A second open journey.','A separate sustained interest.','accepted') returning id`,[owner])).rows[0].id;
  const open = (await pathRead(db)).filter(p=>p.state==='accepted');
  assert.equal(open.length,2);
  assert.deepEqual(open.filter(p=>p.timeline).map(p=>p.id),[path.id]);
  assert.equal(open.find(p=>p.id===scienceJourney).current_focus,false);

  // The next discovery can be inserted before an upcoming slot without moving either pin.
  await db.query("insert into public.books(id,title,fiction_nonfiction) values($1,'Field Notes on Stone','Nonfiction')",[bookId(81)]);
  s = await snapshot(db,path.id);
  const extension = {entries:[{book_id:bookId(81),reasoning:'Offers a change from treasure hunts to field notes.',evidence_refs:[ref]}],
    insert_before:jungle.id,reason:'Alternate nonfiction field methods with expedition suspense.',evidence_refs:s.evidence.filter(e=>e.supports).map(e=>e.ref)};
  const proposed = await publish(db,'phase3e:insertion',s,extension,path.id,path.revision);
  assert.equal(proposed.status,'proposed');
  assert.equal((await pathRead(db,path.id)).proposal.before_title,'Jungle of Stone');
  path = (await change(db,path.id,path.revision,'accept',proposed.proposal_id)).path;
  assert.deepEqual(path.entries.slice(-2).map(e=>e.book.title),['Field Notes on Stone','Jungle of Stone']);
  assert.equal(path.entries.find(e=>e.id===tCanyon.id).position,newPosition);
  const skip = {entries:[],reason:extension.reason,evidence_refs:extension.evidence_refs,
    updates:[{entry_id:jungle.id,skip:true,reasoning:'The new field notes offer more variety.',evidence_refs:[ref]}]};
  const skipProposal = await publish(db,'phase3e:proposed-skip',await snapshot(db,path.id),skip,path.id,path.revision);
  assert.equal(skipProposal.status,'proposed');
  assert.equal((await pathRead(db,path.id)).entries.find(e=>e.id===jungle.id).selection,'recommended');
  path = (await change(db,path.id,path.revision,'decline',skipProposal.proposal_id)).path;
  await assert.rejects(publish(db,'phase3e:declined-skip',await snapshot(db,path.id),skip,path.id,path.revision),{code:'22023'});

  for (const book of [bookId(5),z,bookId(6)]) {
    await db.query("insert into public.reading_sessions(user_id,book_id,status,started_at,completed_at) values($1,$2,'Completed',now()-interval '1 day',now())", [owner,book]);
  }
  assert.equal((await status()).short_journeys,1);
  const run = await claim();
  const horizon = run.find(item=>item.scope==='journey:'+path.id) || (await claim()).find(item=>item.scope==='journey:'+path.id);
  assert.ok(horizon);
  const noChange = {decision:'no_research_needed',reason:'The two remaining books already provide variety.',candidates:[]};
  assert.equal((await complete(horizon,noChange)).status,'completed');
  assert.equal((await status()).short_journeys,0);
  assert.equal((await change(db,path.id,path.revision,'pause')).path.current_focus,false);
  assert.equal((await claim()).some(item=>item.scope==='journey:'+path.id),false);
});

test('Phase 3E hides private writers and rejects unrelated owners', async t => {
  const db = await setup(t,{phase3e:true});
  await assert.rejects(value(db,'private.claim_librarian_discovery($1,2,false)',[other]),{code:'42501'});
  await db.exec('set role authenticated');
  await assert.rejects(value(db,'private.librarian_discovery_status()'),{code:'42501'});
  assert.deepEqual(await pathRead(db),[]);
  await db.exec('reset role');
  await db.query("select set_config('request.jwt.claim.sub',$1,false)",[other]);
  await assert.rejects(pathRead(db),{code:'42501'});
});

test('Phase 3E scopes historical activation and new aspect enthusiasm without durable taste', async t => {
  const db = await setup(t,{phase3e:true});
  await db.exec('alter table public.reading_feedback disable trigger librarian_discovery_feedback');
  const historical = (await db.query(`insert into public.reading_feedback
    (user_id,book_id,session_id,sentiment,aspect,user_feedback,evidence_strength,confidence,generalisable)
    values($1,$2,$3,'Positive','Survey engineering','I loved the engineering behind this expedition.',
      'Strong','High',false) returning id feedback_id,updated_at::text revision`,[owner,bookId(1),sessionId])).rows[0];
  await db.exec('alter table public.reading_feedback enable trigger librarian_discovery_feedback');
  const seed = (items, user=owner) => value(db,'private.seed_librarian_discovery($1,$2)',[user,items]);
  const claim = () => value(db,'private.claim_librarian_discovery($1,3,false)',[owner]);
  assert.deepEqual((await claim()).items,[]);
  await assert.rejects(seed([historical],other),{code:'42501'});
  await assert.rejects(seed([historical,historical]),{code:'22023'});
  assert.deepEqual(await seed([{...historical,revision:'2026-01-01T00:00:00Z'}]),{status:'stale_or_ineligible',queued:0});
  assert.deepEqual(await seed([historical]),{status:'ready',queued:1});
  assert.deepEqual(await seed([historical]),{status:'ready',queued:0});
  const [seeded] = (await claim()).items;
  assert.equal(seeded.inputs.signals['feedback:'+historical.feedback_id].content.generalisable,false);
  const result = await value(db,'private.publish_librarian_discovery($1,$2,$3,$4,$5,$6)',
    [owner,seeded.scope,seeded.version,seeded.lease_token,seeded.fingerprint,
      {decision:'no_research_needed',reason:'This reaction was specific to the book.',candidates:[]}]);
  assert.equal(result.status,'completed');
  assert.deepEqual(await seed([historical]),{status:'ready',queued:0});
  const monkey = await value(db,"(select id from public.reading_sessions where book_id=$1)",[bookId(2)]);
  const fresh = await value(db,'private.save_recommendation_feedback($1,$2,$3,$4,$5)',
    [owner,'release:live-aspect-fixture',bookId(2),monkey,{reader_words:'The laser mapping was the part I loved.',
      stage:'Post-read',aspect:'Lidar fieldwork',sentiment:'Positive',strength:'Strong',confidence:'High',generalisable:false}]);
  const [triggered] = (await claim()).items;
  assert.equal(triggered.inputs.signals['feedback:'+fresh.feedback_id].content.aspect,'Lidar fieldwork');
  assert.equal(triggered.inputs.signals['feedback:'+fresh.feedback_id].content.generalisable,false);
  assert.equal(await value(db,'(select count(*)::int from public.taste_profile)'),0);
  assert.equal(await value(db,'(select count(*)::int from public.librarian_context_evidence)'),0);
});
