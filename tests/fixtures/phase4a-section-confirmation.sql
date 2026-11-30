-- Synthetic section structure and events. This entire fixture rolls back.
begin;
do $$
declare
  u uuid:=private.up_next_connector_owner();
  book constant uuid:='a4300000-0000-4000-8000-000000000001';
  other_book constant uuid:='a4300000-0000-4000-8000-000000000002';
  edition constant uuid:='a4300000-0000-4000-8000-000000000003';
  alternate constant uuid:='a4300000-0000-4000-8000-000000000004';
  session constant uuid:='a4300000-0000-4000-8000-000000000005';
  manifest jsonb; scope jsonb; context jsonb; old_edition jsonb; illicit jsonb;
begin
  insert into public.books(id,title) values(book,'Synthetic section structure'),(other_book,'Another work with numbered chapters');
  insert into public.editions(id,book_id,isbn13,exact_copy_verified,page_count_verified)
    values(edition,book,'9780000000101',false,false),(alternate,book,'9780000000118',false,false);
  insert into public.library_entries(user_id,book_id,overall_status,ownership_status,current_edition_id,updated_at)
    values(u,book,'Currently Reading','Owned',edition,clock_timestamp());
  insert into public.reading_sessions(id,user_id,book_id,edition_id,status,started_at)
    values(session,u,book,edition,'Reading',clock_timestamp());
  with headings(seq,num,title,reviewed,keys) as (values
    (1,'1','First chapter in the first part',true,'["pair"]'::jsonb),
    (2,'2','The title mentions the silver seal',true,'["number","title"]'::jsonb),
    (3,null,'The traitor is named',true,'["title"]'::jsonb),
    (4,'1','First chapter in the second part',false,'[]'::jsonb)
  ), facts(key,seq,fact,reviewed_completion) as (values
    ('silver-seal',2,'The archivist finds a silver seal.',true),
    ('late-reveal',3,'The captain was the traitor.',true),
    ('loose-association',2,'The unverified link names the accomplice.',false)
  )
  select jsonb_build_object('limitation','no_reliable_boundary',
    'sources',jsonb_build_object('copy',jsonb_build_object('kind','reader_copy','reference','copy:synthetic-structure',
      'edition_id',edition,'revision','fixture-1','locator','Reviewed synthetic section structure and placement'),
      'publisher',jsonb_build_object('kind','publisher','url','https://example.test/synthetic-structure',
        'revision','fixture-1','locator','Fictional publisher evidence','isbn13','9780000000101')),
    'sections',(select jsonb_agg(jsonb_build_object('sequence_no',seq,'entry_type','chapter','chapter_number',num,
      'chapter_title',title,'precision','unknown','verification',case when reviewed then 'reviewed' else 'candidate' end,
      'confidence','high','source_key','copy','structure_reviewed',reviewed,'confirmation_keys',keys) order by seq) from headings),
    'developments',(select jsonb_agg(jsonb_build_object('event_key',key,'category','discovery','fact',fact,
      'location','Within the specified chapter','confidence','high','verification','reviewed','sensitivity','reveal',
      'significance','milestone','fact_source_key','publisher','boundary_precision','unknown','boundary_verification','reviewed',
      'boundary_confidence','high','section_sequence',seq,'boundary_source_key','copy','section_completion',reviewed_completion)
      order by key) from facts)) into manifest;
  assert private.request_narrative_research(u,edition,0,'structure-one')->>'status'='queued';
  scope:=private.claim_narrative_research(u)->'items'->0;
  illicit:=jsonb_set(manifest,'{sources,copy,edition_id}',to_jsonb(alternate));
  begin
    perform private.publish_narrative_research(u,edition,1,(scope->>'lease_token')::uuid,illicit);
    raise exception 'Wrong-edition research was accepted';
  exception when invalid_parameter_value then null; end;
  assert private.publish_narrative_research(u,edition,1,(scope->>'lease_token')::uuid,manifest)->>'status'='published';
  context:=private.reading_checkin_narrative_context(u);
  assert context->>'position_status'='exact_position_unverified' and context->>'section_confirmation_version'='1'
    and context->>'question_mode'='progress_only';
  assert private.record_narrative_section_completion(u,session,book,edition,1,'chapter','2',null,'started','message:started')='not_completed';
  assert private.record_narrative_section_completion(u,session,book,edition,1,'part','2',null,'completed','message:wrong-kind')='unreviewed_section';
  assert private.record_narrative_section_completion(u,session,book,edition,1,null,'2',null,'completed','message:missing-kind')='unidentified_section';
  assert private.record_narrative_section_completion(u,session,book,edition,1,'chapter','1',null,'completed','message:ambiguous')='ambiguous_section';
  assert private.record_narrative_section_completion(u,session,book,edition,1,'chapter',null,'First chapter in the first part',
    'completed','message:pair-required')='unreviewed_section';
  assert private.record_narrative_section_completion(u,session,other_book,edition,1,'chapter','2',null,'completed','message:wrong-work')='unverified_scope';
  assert private.record_narrative_section_completion(u,session,book,alternate,1,'chapter','2',null,'completed','message:wrong-copy')='unverified_scope';
  assert private.record_narrative_section_completion(u,session,book,edition,2,'chapter','2',null,'completed','message:wrong-revision')='stale_structure';
  assert private.record_narrative_section_completion(u,session,book,edition,1,'chapter','2','Wrong title','completed','message:mismatch')='unreviewed_section';
  assert private.reading_checkin_narrative_context(u)->'recent_milestones'='[]';

  assert private.record_narrative_section_completion(u,session,book,edition,1,'chapter','2',null,'completed','message:finished')='recorded';
  assert private.record_narrative_section_completion(u,session,book,edition,1,'chapter','2',null,'completed','message:finished')='duplicate';
  assert private.record_narrative_section_completion(u,session,book,edition,1,'chapter',null,'The traitor is named','completed','message:finished')='conflict';
  context:=private.reading_checkin_narrative_context(u);
  assert context->>'question_mode'='confirmed_narrative' and context->'latest_progress'='null';
  assert context->'confirmed_section'->>'label'='Chapter 2' and context->'confirmed_section'->'start_page'='null';
  assert jsonb_array_length(context->'recent_milestones')=1
    and context->'recent_milestones'->0->>'confirmation'='reader_completed_section';
  assert context::text not ilike '%traitor%' and context::text not ilike '%accomplice%' and context::text not ilike '%synthetic-structure%';
  assert private.withdraw_narrative_section_completion(u,session,'message:finished');
  assert not private.withdraw_narrative_section_completion(u,session,'message:finished');
  assert private.reading_checkin_narrative_context(u)->>'question_mode'='progress_only';

  update public.library_entries set current_page=25 where book_id=book;
  update public.reading_sessions set current_page=25 where id=session;
  assert private.record_narrative_section_completion(u,session,book,edition,1,'chapter','2',null,'completed','message:new-proof')='recorded';
  update public.library_entries set current_page=12 where book_id=book;
  update public.reading_sessions set current_page=12 where id=session;
  update public.library_entries set current_page=25 where book_id=book;
  update public.reading_sessions set current_page=25 where id=session;
  assert private.reading_checkin_narrative_context(u)->'recent_milestones'='[]';
  assert private.record_narrative_section_completion(u,session,book,edition,1,'chapter','2',null,'completed','message:before-change')='recorded';
  update public.library_entries set current_edition_id=alternate where book_id=book;
  update public.reading_sessions set edition_id=alternate where id=session;
  assert private.reading_checkin_narrative_context(u)->'confirmed_section'='null';
  update public.library_entries set current_edition_id=edition where book_id=book;
  update public.reading_sessions set edition_id=edition where id=session;
  assert private.reading_checkin_narrative_context(u)->'confirmed_section'='null';

  assert private.record_narrative_section_completion(u,session,book,edition,1,'chapter','2',null,'completed','message:before-revision')='recorded';
  assert private.request_narrative_research(u,edition,1,'structure-revision')->>'status'='queued';
  assert private.reading_checkin_narrative_context(u)->'confirmed_section'='null';
  scope:=private.claim_narrative_research(u)->'items'->0;
  old_edition:=manifest;
  assert private.publish_narrative_research(u,edition,2,(scope->>'lease_token')::uuid,old_edition)->>'status'='published';
  assert private.reading_checkin_narrative_context(u)->'recent_milestones'='[]';
  assert private.record_narrative_section_completion(u,session,book,edition,2,null,null,'The traitor is named','completed','message:named')='recorded';
  context:=private.reading_checkin_narrative_context(u);
  assert jsonb_array_length(context->'recent_milestones')=1 and context->'confirmed_section'->>'label'='Chapter';
  assert context::text not ilike '%silver seal%' and context::text not ilike '%The traitor is named%';
  update public.edition_chapters set chapter_title='Corrected heading' where edition_id=edition and sequence_no=3;
  assert private.reading_checkin_narrative_context(u)->'recent_milestones'='[]';
  assert private.reading_checkin_narrative_context(u)->'confirmed_section'='null';
  update public.reading_sessions set status='Paused' where id=session;
  insert into public.reading_sessions(id,user_id,book_id,edition_id,status,session_type,started_at,current_page)
    values('a4300000-0000-4000-8000-000000000006',u,book,edition,'Reading','Reread',clock_timestamp(),25);
  assert private.record_narrative_section_completion(u,'a4300000-0000-4000-8000-000000000006',
    book,edition,2,'chapter','2',null,'completed','message:before-revision')='conflict';
  assert private.reading_checkin_narrative_context(u)->'recent_milestones'='[]';
end $$;
rollback;
