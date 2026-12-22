-- Additive contract for exact-session final reviews and timed book completion.
alter table public.reading_sessions add column final_review_summary text;
alter table public.reading_time_sessions add column finished_book boolean not null default false;

create function private.qualitative_review(p_text text)
returns boolean language sql immutable set search_path='' as $$
  select coalesce(
    p_text ~ '[[:alpha:]]'
    and p_text !~* '^\s*(rating\s*:?\s*)?[0-9]+([.,][0-9]+)?\s*((/|out of)\s*[0-9]+(\s*stars?)?|stars?)?[\s.!]*$',
    false
  );
$$;

create function private.final_review_captured(p_user uuid,p_book uuid,p_session uuid)
returns boolean language sql stable set search_path='' as $$
  select exists (
    select 1 from public.reading_sessions r
    where r.user_id=p_user and r.book_id=p_book and r.id=p_session and r.status='Completed'
      and (private.qualitative_review(r.final_review_summary)
        or private.qualitative_review(r.review_notes) or private.qualitative_review(r.review)
        or exists (
          select 1 from public.reading_feedback f
          where f.user_id=r.user_id and f.book_id=r.book_id and f.session_id=r.id
            and f.reading_stage in ('Post-read','Finished') and f.aspect='Overall Review'
            and private.qualitative_review(f.user_feedback)
        ))
  );
$$;

create function private.recent_reading_completion(p_user uuid)
returns jsonb language sql stable set search_path='' as $$
  select jsonb_build_object(
    'book_id',r.book_id,'library_entry_id',l.id,'session_id',r.id,'title',b.title,
    'completed_at',r.completed_at,'rating',r.user_rating_5,
    'current_page',r.current_page,'total_pages',coalesce(r.total_pages,l.total_pages),
    'final_review_captured',review.captured,'last_final_review_checkin',prompt.event
  )
  from public.reading_sessions r
  join public.library_entries l on l.user_id=r.user_id and l.book_id=r.book_id
  join public.books b on b.id=r.book_id
  cross join lateral (select private.final_review_captured(r.user_id,r.book_id,r.id) as captured) review
  left join lateral (
    select jsonb_build_object('id',e.id,'occurred_at',e.occurred_at,'payload',e.payload) as event
    from public.library_events e
    where e.user_id=r.user_id and e.book_id=r.book_id and e.session_id=r.id
      and e.event_type='reading_checkin' and e.payload->>'checkin_kind'='final_review'
    order by e.occurred_at desc,e.id desc limit 1
  ) prompt on true
  where r.user_id=p_user and r.status='Completed' and r.completed_at>=now()-interval '30 days'
  order by review.captured, (prompt.event is not null), r.completed_at desc,r.id desc
  limit 1;
$$;
revoke all on function private.qualitative_review(text),
  private.final_review_captured(uuid,uuid,uuid), private.recent_reading_completion(uuid)
  from public,anon,authenticated;
grant execute on function private.qualitative_review(text),
  private.final_review_captured(uuid,uuid,uuid), private.recent_reading_completion(uuid) to service_role;

-- Extend the existing JSON in place, retaining the ACLs and the spoiler-safe snapshot.
do $$
declare definition text;
begin
  definition := pg_get_functiondef('public.reading_checkin_progress_state(uuid)'::regprocedure);
  if position('from current_entry ce' in definition)=0 or position('where not exists (select 1 from current_entry)' in definition)=0 then
    raise exception 'Unexpected reading check-in progress state definition';
  end if;
  execute replace(definition, '''current_book'',',
    '''recent_completion'', private.recent_reading_completion(p_user_id), ''current_book'',');

  definition := pg_get_functiondef('public.reading_checkin_snapshot(uuid)'::regprocedure);
  if position('''state'', state.j,' in definition)=0 then
    raise exception 'Unexpected reading check-in snapshot definition';
  end if;
  execute replace(definition, '''state'', state.j,',
    '''state'', state.j, ''recent_completion'', state.j->''recent_completion'',');
end $$;

-- Claim one prompt for a specific completion. A claim is delivery history only.
create function public.claim_reading_final_review_checkin(p_book_id uuid,p_session_id uuid)
returns jsonb language plpgsql security definer set search_path='' as $$
declare
  u uuid := (select owner_user_id from private.app_state where singleton);
  r public.reading_sessions%rowtype;
  event_id bigint;
begin
  select * into r from public.reading_sessions
  where id=p_session_id and user_id=u and book_id=p_book_id
    and status='Completed' and completed_at>=now()-interval '30 days'
  for update;
  if not found then return jsonb_build_object('claimed',false,'reason','completion_unavailable'); end if;
  if private.final_review_captured(u,p_book_id,p_session_id) then
    return jsonb_build_object('claimed',false,'reason','review_captured');
  end if;
  if exists (
    select 1 from public.library_events e
    where e.user_id=u and e.book_id=p_book_id and e.session_id=p_session_id
      and e.event_type='reading_checkin' and e.payload->>'checkin_kind'='final_review'
  ) then
    return jsonb_build_object('claimed',false,'reason','already_claimed');
  end if;
  insert into public.library_events(user_id,book_id,session_id,event_type,source,payload)
    values(u,p_book_id,p_session_id,'reading_checkin','chatgpt',jsonb_build_object('checkin_kind','final_review'))
    returning id into event_id;
  return jsonb_build_object('claimed',true,'event_id',event_id);
end $$;

-- Keep the reader's words as evidence and the separate summary on the book page.
-- A replay returns the same evidence ID and leaves the original text intact.
create function public.save_reading_final_review(
  p_book_id uuid,p_session_id uuid,p_summary text,p_raw_feedback text
)
returns jsonb language plpgsql security definer set search_path='' as $$
declare
  u uuid := (select owner_user_id from private.app_state where singleton);
  feedback_id uuid;
  review_key text := 'final_review:' || p_session_id::text;
begin
  perform 1 from public.reading_sessions
  where id=p_session_id and user_id=u and book_id=p_book_id and status='Completed' and completed_at is not null
  for update;
  if not found then raise exception 'Completed reading session not found'; end if;
  if not private.qualitative_review(p_summary) or not private.qualitative_review(p_raw_feedback)
     or char_length(p_summary)>2000 or char_length(p_raw_feedback)>12000 then
    raise exception 'A qualitative summary and the reader''s qualitative feedback are required';
  end if;

  select id into feedback_id from public.reading_feedback
  where user_id=u and book_id=p_book_id and session_id=p_session_id and source_key=review_key;
  if found then return jsonb_build_object('saved',false,'feedback_id',feedback_id); end if;

  -- Reuse an existing qualitative review instead of creating a second evidence item.
  if private.final_review_captured(u,p_book_id,p_session_id) then
    return jsonb_build_object('saved',false,'reason','review_captured');
  end if;

  insert into public.reading_feedback(
    user_id,book_id,session_id,reading_stage,aspect,user_feedback,
    evidence_strength,confidence,generalisable,added_by,source_key
  ) values (
    u,p_book_id,p_session_id,'Post-read','Overall Review',p_raw_feedback,
    'Moderate','Medium',false,'chatgpt',review_key
  ) returning id into feedback_id;
  update public.reading_sessions set final_review_summary=btrim(p_summary) where id=p_session_id;
  return jsonb_build_object('saved',true,'feedback_id',feedback_id);
end $$;

revoke all on function public.claim_reading_final_review_checkin(uuid,uuid),
  public.save_reading_final_review(uuid,uuid,text,text) from public,anon,authenticated;
grant execute on function public.claim_reading_final_review_checkin(uuid,uuid),
  public.save_reading_final_review(uuid,uuid,text,text) to service_role;

-- Lock the canonical row before finishing. For timed finishes the canonical target
-- is already validated, and the rating belongs on the session/entry and event.
-- Avoid overwriting legacy book-scoped qualitative evidence with a numeric rating.
do $$
declare definition text;
begin
  definition := pg_get_functiondef('public.finish_reading(uuid,numeric,text,text)'::regprocedure);
  if position('created_at desc limit 1;' in definition)=0
    or position('if p_rating is not null or nullif' in definition)=0
    or position('current_page=coalesce(total_pages,current_page)' in definition)=0
    or position('''frontend'',''chatgpt'',''migration'',''manual'',''import''' in definition)=0 then
    raise exception 'Unexpected canonical finish definition';
  end if;
  definition := replace(definition,'created_at desc limit 1;', 'created_at desc limit 1 for update;');
  definition := replace(definition,'current_page=coalesce(total_pages,current_page)',
    'current_page=case when p_source=''nfc'' then coalesce(v_total,current_page) else coalesce(total_pages,current_page) end');
  definition := replace(definition,$old$overall_status='Read', completed_at=now(),$old$,
    $new$overall_status='Read', completed_at=now(), total_pages=case when p_source='nfc' then coalesce(v_total,total_pages) else total_pages end,$new$);
  definition := replace(definition,'if p_rating is not null or nullif(btrim(p_review),'''') is not null then',
    'if (p_rating is not null and p_source is distinct from ''nfc'') or nullif(btrim(p_review),'''') is not null then');
  execute replace(definition,'''frontend'',''chatgpt'',''migration'',''manual'',''import''',
    '''frontend'',''chatgpt'',''migration'',''manual'',''import'',''nfc''');
end $$;

-- Keep the original three-argument RPC for existing clients. New clients classify
-- and resolve the timer under a single lock, in the same transaction as any finish.
create function private.finish_nfc_reading_session(
  p_session_id uuid,p_page integer,p_skip boolean,p_kind text,p_finish_book boolean,
  p_rating numeric,p_reading_session_id uuid
)
returns jsonb language plpgsql security definer set search_path='' as $$
declare
  u uuid := (select auth.uid());
  s public.reading_time_sessions%rowtype;
  r public.reading_sessions%rowtype;
  l public.library_entries%rowtype;
  target integer;
  result jsonb;
begin
  if u is null or not private.is_owner() then raise exception 'Not authorized'; end if;
  select * into s from public.reading_time_sessions where id=p_session_id and user_id=u for update;
  if not found then raise exception 'Session not found'; end if;
  if s.ended_at is null then raise exception 'Session has not ended'; end if;
  if s.progress_state<>'pending' then
    if p_finish_book and not s.finished_book then raise exception 'This session was already saved without finishing the book'; end if;
    return jsonb_build_object('status',s.progress_state,'book_id',s.book_id,'book_finished',s.finished_book);
  end if;

  if not p_finish_book then
    perform private.set_nfc_session_kind(s.id,p_kind);
    return private.finish_nfc_reading_session(s.id,p_page,p_skip);
  end if;

  if p_skip or p_kind is distinct from 'reading' or s.session_kind<>'reading'
    or s.reading_session_id is distinct from p_reading_session_id then
    raise exception 'This session is no longer eligible to finish the book';
  end if;

  -- Match the canonical finish selector (including Paused) before invoking it.
  select * into r from public.reading_sessions
  where user_id=u and book_id=s.book_id and status in ('Reading','Paused')
  order by started_at desc nulls last,created_at desc limit 1 for update;
  select * into l from public.library_entries where user_id=u and book_id=s.book_id for update;
  target := coalesce(r.total_pages,l.total_pages);
  if r.id is distinct from s.reading_session_id or r.status is distinct from 'Reading'
    or not exists (select 1 from private.nfc_eligible_books(u)
                   where book_id=s.book_id and reading_session_id=s.reading_session_id
                     and edition_id is not distinct from s.edition_id)
    or target is null or target<=0 or p_page is distinct from target
    or p_page<greatest(s.start_page,r.current_page,l.current_page) then
    raise exception 'Reading progress, target or edition has changed. Reload the session before finishing.';
  end if;

  if r.total_pages is null then
    update public.reading_sessions set total_pages=target where id=r.id;
  end if;
  result := public.finish_reading(s.book_id,p_rating,null,'nfc');
  if (result->>'session_id')::uuid is distinct from r.id then raise exception 'Reading session changed'; end if;
  update public.reading_time_sessions
  set end_page=p_page,progress_state='submitted',progress_submitted_at=clock_timestamp(),finished_book=true
  where id=s.id;
  return jsonb_build_object('status','submitted','book_id',s.book_id,'book_finished',true);
end $$;
create function public.finish_nfc_reading_session(
  p_session_id uuid,p_page integer,p_skip boolean,p_kind text,p_finish_book boolean,
  p_rating numeric,p_reading_session_id uuid
)
returns jsonb language sql security invoker set search_path='' as $$
  select private.finish_nfc_reading_session(p_session_id,p_page,p_skip,p_kind,p_finish_book,p_rating,p_reading_session_id);
$$;
revoke all on function private.finish_nfc_reading_session(uuid,integer,boolean,text,boolean,numeric,uuid),
  public.finish_nfc_reading_session(uuid,integer,boolean,text,boolean,numeric,uuid)
  from public,anon,authenticated,service_role;
grant execute on function private.finish_nfc_reading_session(uuid,integer,boolean,text,boolean,numeric,uuid),
  public.finish_nfc_reading_session(uuid,integer,boolean,text,boolean,numeric,uuid) to authenticated;
