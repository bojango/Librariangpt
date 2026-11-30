-- Run only against an isolated populated restore. No raw reader prose, user
-- identifiers or inferred page boundaries are emitted. Roll back all writes.
begin;
do $$
declare
  u uuid:=private.up_next_connector_owner();
  work record;
  reaction record;
  claim jsonb;
  manifest jsonb;
  source_object jsonb;
  context jsonb;
  original_feedback bigint;
  original_taste bigint;
  original_discovery bigint;
  linked_count integer:=0;
begin
  select count(*) into original_feedback from public.reading_feedback where user_id=u;
  select count(*) into original_taste from public.taste_profile where user_id=u;
  select count(*) into original_discovery from private.librarian_discovery_work where user_id=u;

  for work in select b.title,b.id,l.current_edition_id,s.id session_id,s.current_page
    from public.books b join public.library_entries l on l.book_id=b.id and l.user_id=u
    join lateral (select s.* from public.reading_sessions s where s.book_id=b.id and s.user_id=u and s.edition_id=l.current_edition_id
      order by s.started_at desc nulls last,s.id limit 1) s on true
    where b.title in ('The Codex','The Lost City of the Monkey God') order by b.title
  loop
    assert private.request_narrative_research(u,work.current_edition_id,0,'historical-source-review')->>'status'='queued';
    claim:=private.claim_narrative_research(u)->'items'->0;
    assert claim->>'edition_id'=work.current_edition_id::text;
    source_object:=case when work.title='The Codex' then '{"publisher":{"kind":"publisher","url":"https://www.panmacmillan.com/authors/douglas-preston/the-codex/9781447281740","revision":"2026-11-30","locator":"Description of the brothers’ search"}}'::jsonb
    else '{"publisher":{"kind":"publisher","url":"https://www.hachettebookgroup.com/wp-content/uploads/2018/03/lostcityofthemonkeygod_rgc_2018.pdf","revision":"2026-11-30","locator":"Historical searches, survey, investigation and aftermath"},
      "author":{"kind":"author","url":"https://www.nationalgeographic.com/magazine/article/lost-city-mosquitia-honduras-monkey-god","revision":"2026-11-30","locator":"Field expedition and archaeological findings"}}'::jsonb end;

    with evidence(key,category,fact,location,source_key) as (values
      ('codex-expedition','expedition','Groups set out to trace the missing father.','Expedition begins','publisher'),
      ('earlier-searches','history','The book recounts earlier attempts to locate the legendary city.','Historical background','publisher'),
      ('aerial-survey','discovery','The modern expedition uses an aerial lidar survey to identify promising sites.','Survey and preparations','publisher'),
      ('fieldwork','expedition','The expedition investigates the site on the ground and finds artifacts.','Jungle fieldwork','author'),
      ('medical-aftermath','science','The narrative discusses illness following the expedition.','Scientific aftermath','publisher'))
    select jsonb_build_object('limitation','identity_unverified','sections','[]'::jsonb,'sources',source_object,
      'developments',jsonb_agg(jsonb_build_object('event_key',key,'category',category,'fact',fact,
        'location',location,'fact_source_key',source_key,'confidence','high','verification','reviewed',
        'sensitivity','ordinary','significance','milestone','boundary_precision','unknown','boundary_verification','candidate',
        'boundary_confidence','low','boundary_source_key',source_key) order by key)) into manifest
    from evidence where (key='codex-expedition')=(work.title='The Codex');
    assert private.publish_narrative_research(u,work.current_edition_id,1,(claim->>'lease_token')::uuid,manifest)->>'status'='published';

    for reaction in
      with matches(key,aspect_pattern,observed_page,kind,safe_summary) as (values
        ('codex-expedition','Mystery / Resolution',164,'open_reaction','Enjoys the expedition and wants more of the search to unfold through clues.'),
        ('earlier-searches','Enjoyment of lighthearted prose%',88,'reaction','Earlier searches, their mysteries and historical tangents were engaging.'),
        ('aerial-survey','Engagement with lidar discoveries%',124,'reaction','Enjoyed survey discoveries and practical expedition preparations.'),
        ('fieldwork','Jungle expedition discoveries%',160,'reaction','Enjoyed camp operations and the uncertainty of field discoveries.'),
        ('medical-aftermath','Medical aftermath and nonfiction structure',259,'reaction','The medical aftermath initially held less interest than the expedition.'),
        ('medical-aftermath','Final qualitative review',302,'reaction','The aftermath gained interest when it connected back to the historical question.'))
      select m.*,d.id development_id,f.id feedback_id,f.updated_at from matches m
      join private.narrative_developments d on d.book_id=work.id and d.event_key=m.key and d.is_current
      join public.reading_feedback f on f.book_id=work.id and f.session_id=work.session_id and f.user_id=u
        and f.aspect ilike m.aspect_pattern
    loop
      assert private.link_narrative_feedback(u,reaction.feedback_id,reaction.updated_at,reaction.development_id,
        reaction.kind,true,reaction.observed_page,'feedback:'||reaction.feedback_id,reaction.safe_summary)='linked';
      if reaction.key in ('earlier-searches','aerial-survey','fieldwork') then
        assert jsonb_array_length(private.narrative_feedback_for_discovery(u,reaction.feedback_id,reaction.updated_at))=1;
      end if;
      linked_count:=linked_count+1;
    end loop;
  end loop;
  assert linked_count>=5,'The populated baseline must include the reviewed historical feedback';
  context:=private.reading_checkin_narrative_context(u);
  if context->'current_book'->>'title'='The Codex' then
    assert context->'confirmed_section'='null' and context->'recent_milestones'='[]';
    assert context->>'position_status'='exact_position_unverified';
    assert not (context->>'discussion_opportunity')::boolean;
    if (context->'current_book'->>'current_page')::integer>=164 then
      assert context->'open_reactions'->0->>'summary' like '%wants more%';
      assert context->>'question_mode'='contextual_feedback';
    end if;
  end if;
  assert (select count(*) from public.reading_feedback where user_id=u)=original_feedback;
  assert (select count(*) from public.taste_profile where user_id=u)=original_taste;
  assert (select count(*) from private.librarian_discovery_work where user_id=u)=original_discovery;
end $$;
rollback;
