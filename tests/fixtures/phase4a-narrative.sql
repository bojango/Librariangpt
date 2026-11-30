-- Entirely synthetic. The facts, pagination and copy provenance are invented.
begin;
insert into auth.users(id) values ('a4000000-0000-4000-8000-000000000001'),('a4000000-0000-4000-8000-000000000002');
insert into private.app_state(singleton,owner_user_id) values (true,'a4000000-0000-4000-8000-000000000001')
on conflict(singleton) do update set owner_user_id=excluded.owner_user_id;
insert into public.books(id,title) values ('a4000000-0000-4000-8000-000000000003','The Fictional Clocktower');
insert into public.editions(id,book_id,isbn13,page_count,exact_copy_verified,page_count_verified) values
  ('a4000000-0000-4000-8000-000000000004','a4000000-0000-4000-8000-000000000003','9780000000019',160,true,true),
  ('a4000000-0000-4000-8000-000000000005','a4000000-0000-4000-8000-000000000003','9780000000026',200,true,true);
insert into public.library_entries(user_id,book_id,overall_status,ownership_status,current_edition_id,current_page,total_pages) values
  ('a4000000-0000-4000-8000-000000000001','a4000000-0000-4000-8000-000000000003','Currently Reading','Owned',
   'a4000000-0000-4000-8000-000000000004',0,160);
insert into public.reading_sessions(id,user_id,book_id,edition_id,status,started_at,current_page,total_pages) values
  ('a4000000-0000-4000-8000-000000000006','a4000000-0000-4000-8000-000000000001','a4000000-0000-4000-8000-000000000003',
   'a4000000-0000-4000-8000-000000000004','Reading',now(),0,160);

create function pg_temp.advance(p_page integer,p_edition uuid,p_total integer) returns bigint language plpgsql as $$
declare anchor bigint;
begin
  update public.library_entries set current_page=p_page,current_edition_id=p_edition,total_pages=p_total
    where book_id='a4000000-0000-4000-8000-000000000003';
  update public.reading_sessions set current_page=p_page,edition_id=p_edition,total_pages=p_total
    where id='a4000000-0000-4000-8000-000000000006';
  insert into public.progress_logs(user_id,session_id,book_id,page,total_pages_snapshot,source,logged_at)
    values('a4000000-0000-4000-8000-000000000001','a4000000-0000-4000-8000-000000000006',
      'a4000000-0000-4000-8000-000000000003',p_page,p_total,'frontend',clock_timestamp()) returning id into anchor;
  return anchor;
end $$;

do $$
declare
  u constant uuid:='a4000000-0000-4000-8000-000000000001';
  b constant uuid:='a4000000-0000-4000-8000-000000000003';
  a constant uuid:='a4000000-0000-4000-8000-000000000004';
  alternative constant uuid:='a4000000-0000-4000-8000-000000000005';
  s constant uuid:='a4000000-0000-4000-8000-000000000006';
  manifest jsonb:='{
    "sources":{"fact":{"kind":"author","url":"https://example.test/fictional-work","revision":"fixture-1","locator":"Editor-reviewed synthetic facts"}},
    "limitation":"none",
    "sections":[{"sequence_no":1,"entry_type":"chapter","chapter_number":"1","chapter_title":"The Clockmaker Confesses",
      "start_page":11,"end_page":30,"precision":"exact","verification":"reviewed","confidence":"high","source_key":"copy"}],
    "developments":[
      {"event_key":"blue-key","category":"clue","fact":"The archivist finds a blue key.","location":"Opening investigation",
       "confidence":"high","verification":"reviewed","sensitivity":"ordinary","significance":"milestone",
       "taste_dimensions":["Clue-led mysteries"],"fact_source_key":"fact","boundary_precision":"exact","boundary_verification":"reviewed",
       "boundary_confidence":"high","start_page":18,"end_page":20,"boundary_source_key":"copy"},
      {"event_key":"confession","category":"resolution","fact":"The clockmaker confesses.","location":"End of first chapter",
       "confidence":"high","verification":"reviewed","sensitivity":"reveal","significance":"milestone",
       "fact_source_key":"fact","boundary_precision":"exact","boundary_verification":"reviewed","boundary_confidence":"high",
       "section_sequence":1,"boundary_source_key":"copy"},
      {"event_key":"estimation","category":"discovery","fact":"A false rumour is exposed.","location":"Estimated location",
       "confidence":"high","verification":"reviewed","sensitivity":"reveal","significance":"milestone",
       "fact_source_key":"fact","boundary_precision":"estimated","boundary_verification":"candidate","boundary_confidence":"low",
       "start_page":12,"end_page":16,"boundary_source_key":"copy"}]}';
  token uuid; claim jsonb; context jsonb; anchor bigint; clue uuid; reveal uuid; f uuid; revision timestamptz; delivery bigint;
begin
  manifest:=jsonb_set(manifest,'{sources,copy}',jsonb_build_object('kind','reader_copy','edition_id',a,'reference','copy:fixture-a',
    'revision','fixture-1','locator','Verified against the synthetic physical copy'));
  assert private.request_narrative_research(u,a,0,'initial')->>'status'='queued';
  assert private.request_narrative_research(u,a,0,'initial')->>'status'='duplicate';
  claim:=private.claim_narrative_research(u)->'items'->0;
  token:=(claim->>'lease_token')::uuid;
  assert claim->>'edition_id'=a::text;
  assert jsonb_array_length(private.claim_narrative_research(u)->'items')=0;
  assert private.publish_narrative_research(u,a,1,token,manifest)->>'status'='published';
  assert private.publish_narrative_research(u,a,1,token,manifest)->>'status'='duplicate';
  assert private.publish_narrative_research(u,a,1,token,manifest||'{"limitation":"partial"}')->>'status'='conflict';
  select id into clue from private.narrative_developments where book_id=b and event_key='blue-key' and is_current;
  select id into reveal from private.narrative_developments where book_id=b and event_key='confession' and is_current;

  anchor:=pg_temp.advance(18,a,160);
  assert private.record_narrative_reading_span(u,s,a,anchor,11,18,'reader:fixture-first')='recorded';
  context:=private.reading_checkin_narrative_context(u);
  assert context->'recent_milestones'='[]' and context->'confirmed_section'='null' and context->>'question_mode'='progress_only';
  assert (select encounter_state from private.narrative_encounters(u,s) where development_id=clue)='probably';
  anchor:=pg_temp.advance(19,a,160);
  assert private.record_narrative_reading_span(u,s,a,anchor,19,19,'reader:fixture-before-key')='recorded';
  assert private.reading_checkin_narrative_context(u)->'recent_milestones'='[]';
  anchor:=pg_temp.advance(20,a,160);
  assert private.record_narrative_reading_span(u,s,a,anchor,20,20,'reader:fixture-key')='recorded';
  assert private.record_narrative_reading_span(u,s,a,anchor,20,20,'reader:fixture-key')='duplicate';
  context:=private.reading_checkin_narrative_context(u);
  assert context->'recent_milestones'->0->>'id'=clue::text and (context->>'discussion_opportunity')::boolean
    and context->>'question_mode'='confirmed_narrative';
  assert context::text not ilike '%clockmaker confesses%' and context::text not ilike '%false rumour%';
  anchor:=pg_temp.advance(29,a,160);
  assert private.record_narrative_reading_span(u,s,a,anchor,21,29,'reader:fixture-before-reveal')='recorded';
  assert private.reading_checkin_narrative_context(u)->'confirmed_section'='null';
  anchor:=pg_temp.advance(30,a,160);
  assert private.record_narrative_reading_span(u,s,a,anchor,30,30,'reader:fixture-finish-chapter')='recorded';
  context:=private.reading_checkin_narrative_context(u);
  assert jsonb_array_length(context->'recent_milestones')=2 and context->'confirmed_section'->>'label'='Chapter 1';
  assert context::text not ilike '%example.test%' and context::text not ilike '%fixture-finish-chapter%';
  assert not exists(select 1 from jsonb_array_elements(context->'recent_milestones') e where e ? 'event_key' or e ? 'interpretation');
  insert into public.library_events(user_id,book_id,session_id,event_type) values(u,b,s,'reading_checkin') returning id into delivery;
  assert private.record_narrative_discussion(u,s,delivery,array[clue])='recorded';
  assert private.record_narrative_discussion(u,s,delivery,array[clue])='duplicate';
  context:=private.reading_checkin_narrative_context(u);
  assert not (context->>'discussion_opportunity')::boolean and context->'previously_discussed'->0->>'id'=clue::text;

  perform pg_temp.advance(31,a,160);
  assert private.reading_checkin_narrative_context(u)->'recent_milestones'->0->>'id'=reveal::text;
  update public.edition_chapters set chapter_title='Corrected unreviewed title' where edition_id=a and sequence_no=1;
  assert private.reading_checkin_narrative_context(u)->'confirmed_section'='null';
  assert private.reading_checkin_narrative_context(u)->'recent_milestones'='[]';
  perform pg_temp.advance(19,a,160);
  assert private.record_narrative_reading_span(u,s,a,anchor,11,30,'reader:fixture-stale')='stale_progress';
  anchor:=pg_temp.advance(45,a,160);
  assert private.record_narrative_reading_span(u,s,a,anchor,31,45,'reader:fixture-skipped-pages')='recorded';
  assert private.reading_checkin_narrative_context(u)->'recent_milestones'='[]';
  assert private.reading_checkin_narrative_context(u)->'confirmed_section'='null';

  perform pg_temp.advance(45,alternative,200);
  assert private.reading_checkin_narrative_context(u)->>'mapping_status'='unknown';
  assert private.reading_checkin_narrative_context(u)::text not ilike '%clockmaker confesses%';
  assert private.request_narrative_research(u,alternative,0,'second-edition')->>'status'='queued';
  claim:=private.claim_narrative_research(u)->'items'->0;
  token:=(claim->>'lease_token')::uuid;
  manifest:=jsonb_set(jsonb_set(jsonb_set(jsonb_set(jsonb_set(manifest,'{sources,copy,edition_id}',to_jsonb(alternative)),
     '{sections,0,start_page}','41'),'{sections,0,end_page}','60'),'{developments,0,start_page}','48'),'{developments,0,end_page}','50');
  assert private.publish_narrative_research(u,alternative,1,token,manifest)->>'status'='published';
  assert (select encounter_state from private.narrative_encounters(u,s) where development_id=clue)='unread';
  assert private.reading_checkin_narrative_context(u)->'recent_milestones'='[]';

  insert into public.reading_feedback(user_id,book_id,session_id,page_chapter,aspect,user_feedback,sentiment,evidence_strength,confidence,generalisable)
    values(u,b,s,'45 / 200','Clue-solving','I liked finding the blue key and figuring out what it fitted.',
      'Positive','Strong','High',true) returning id,updated_at into f,revision;
  assert private.link_narrative_feedback(u,f,revision,clue,'reaction',false,45,'message:fixture-true-reaction','Enjoyed solving the key clue.')='unconfirmed';
  -- An explicit reader report can locate this scene despite the page discrepancy.
  assert private.link_narrative_feedback(u,f,revision,clue,'reaction',true,45,'message:fixture-true-reaction','Enjoyed solving the key clue.')='linked';
  assert private.link_narrative_feedback(u,f,revision,clue,'reaction',true,45,'message:fixture-true-reaction','Enjoyed solving the key clue.')='duplicate';
  assert private.narrative_feedback_for_discovery(u,f,revision)->0->>'feedback_id'=f::text;
  context:=private.reading_checkin_narrative_context(u);
  assert context->>'question_mode'='contextual_feedback' and context->'recent_milestones'='[]';
  assert context->'previous_feedback'->0->>'summary'='Enjoyed solving the key clue.';
  assert (select count(*) from public.reading_feedback where book_id=b)=1;
  assert (select count(*) from public.taste_profile where user_id=u)=0;
  update public.reading_feedback set updated_at=clock_timestamp(),user_feedback='Edited wording.' where id=f;
  assert private.narrative_feedback_for_discovery(u,f,revision)='[]';
  assert private.reading_checkin_narrative_context(u)->>'question_mode'='progress_only';

  -- A new lifecycle for a reread cannot inherit a prior feedback link or span.
  update public.reading_sessions set status='Paused' where id=s;
  insert into public.reading_sessions(user_id,book_id,edition_id,session_type,status,started_at,current_page,total_pages)
    values(u,b,alternative,'Reread','Reading',now(),45,200);
  context:=private.reading_checkin_narrative_context(u);
  assert context->'active_session'->>'session_type'='Reread' and context->'recent_milestones'='[]'
    and context->'previously_discussed'='[]' and context->'previous_feedback'='[]';
  delete from public.reading_sessions where user_id=u and book_id=b and session_type='Reread';
  update public.reading_sessions set status='Reading' where id=s;

  perform pg_temp.advance(45,a,160);
  assert private.reading_checkin_narrative_context(u)->'confirmed_section'='null';
  assert private.request_narrative_research(u,a,1,'correction-pending')->>'status'='queued';
  claim:=private.claim_narrative_research(u)->'items'->0;
  token:=(claim->>'lease_token')::uuid;
  assert private.request_narrative_research(u,a,2,'conflicting-copy')->>'status'='queued';
  assert private.publish_narrative_research(u,a,2,token,manifest)->>'status'='stale';
  claim:=private.claim_narrative_research(u)->'items'->0;
  token:=(claim->>'lease_token')::uuid;
  assert private.publish_narrative_research(u,a,3,token,
    '{"sources":{},"sections":[],"developments":[],"limitation":"conflicting_sources"}')->>'status'='published';
  context:=private.reading_checkin_narrative_context(u);
  assert context->>'mapping_status'='conflicting_sources' and context->'recent_milestones'='[]';
  assert context->'current_book'->>'current_page'='45' and context->'latest_progress'->>'page'='45';
  assert context->>'question_mode'='progress_only';
  insert into public.reading_feedback(user_id,book_id,session_id,page_chapter,aspect,user_feedback,sentiment,evidence_strength,confidence,generalisable)
    values(u,b,s,'45 / 160','Expectation','I like comparing possible explanations as I read.',
      'Neutral','Moderate','High',false) returning id,updated_at into f,revision;
  assert private.link_narrative_feedback(u,f,revision,null,'expectation',false,45,
    'message:fixture-mapless-expectation','Likes comparing possible explanations.')='linked';
  context:=private.reading_checkin_narrative_context(u);
  assert context->>'question_mode'='contextual_feedback' and context->'recent_milestones'='[]'
    and context->'previous_feedback'->0->>'summary'='Likes comparing possible explanations.';
  delete from public.reading_feedback where id=f;
end $$;
commit;
