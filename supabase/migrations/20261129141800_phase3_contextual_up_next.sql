-- Up Next consumes accepted librarian proposals through the existing queue composer.
-- Connector entry points stay in private and use the verified project SQL role.
alter table public.up_next_refreshes
  add column librarian_request_key text,
  add column librarian_proposal jsonb;
create unique index up_next_librarian_request_idx
  on public.up_next_refreshes(user_id,librarian_request_key) where librarian_request_key is not null;
alter table public.up_next_planner_state add column librarian_refresh_id uuid
  references public.up_next_refreshes(id) on delete set null;

-- Both authorized entry points normalize appetite identically before the
-- Phase 3A validator and its revision and retry checks.
create function private.record_librarian_context_for_owner(u uuid,p_request_key text,p_evidence jsonb) returns uuid
language plpgsql set search_path='' as $$
begin
  if p_evidence->>'kind'='appetite' and p_evidence->>'stance'<>'withdraw'
     and p_evidence->>'expires_at' is null
     and p_evidence->>'established_at' ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}(\.[0-9]{1,6})?(Z|[+-][0-9]{2}:[0-9]{2})$' then
    p_evidence:=jsonb_set(p_evidence,'{expires_at}',to_jsonb(to_char(
      ((p_evidence->>'established_at')::timestamptz+interval '336 hours') at time zone 'UTC',
      'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')));
  end if;
  return private.append_librarian_context(u,p_request_key,p_evidence);
end $$;
create or replace function private.record_librarian_context(p_request_key text,p_evidence jsonb) returns uuid
language plpgsql security definer set search_path='' as $$
begin
  if not private.is_owner() then raise exception 'Not authorized' using errcode='42501'; end if;
  return private.record_librarian_context_for_owner((select auth.uid()),p_request_key,p_evidence);
end
$$;

-- Separate plan inputs from queue projection and progress counters. Context and
-- canonical source clocks are evaluated again after acquiring publication locks.
create function private.up_next_context(u uuid,as_of timestamptz) returns jsonb
language sql stable set search_path='' set timezone='UTC' as $$
with reading as materialized (
  select 'session:'||rs.id ref,rs.id session_id,rs.book_id,b.title,b.primary_genre,rs.status,
    rs.started_at,rs.completed_at,rs.user_rating_5,rs.total_pages
  from public.reading_sessions rs join public.books b on b.id=rs.book_id
  where rs.user_id=u and rs.status in ('Reading','Paused','Completed')
  order by (rs.status='Completed'),coalesce(rs.completed_at,rs.started_at,rs.created_at) desc,rs.id
), current_reading as (
  select * from reading where status in ('Reading','Paused') limit 5
), completed as (
  select * from reading where status='Completed' limit 5
), usable as materialized (
  select 'context:'||e.id ref,e.id,e.kind,e.topic_key,e.stance,e.basis,e.confidence,e.evidence_strength,
    e.summary,e.source_kind,e.source_ref,e.source_revision,e.established_at,e.recorded_at,e.expires_at,
    case when e.kind='thematic_interest' and e.basis='inferred'
      then e.established_at+interval '2160 hours' end review_due_at
  from public.librarian_context_evidence e
  where e.user_id=u and e.stance<>'withdraw' and (e.expires_at is null or e.expires_at>as_of)
    and not exists(select 1 from public.librarian_context_evidence s where s.user_id=u and s.supersedes_id=e.id)
    and (e.source_kind<>'reading_feedback' or exists(select 1 from public.reading_feedback f
      where f.user_id=u and f.id=case when e.source_kind='reading_feedback' then e.source_ref::uuid end
        and f.updated_at=e.source_revision))
    and (e.source_kind<>'next_read_intent' or exists(select 1 from public.next_read_intents i
      where i.user_id=u and i.id=case when e.source_kind='next_read_intent' then e.source_ref::uuid end
        and i.created_at=e.source_revision))
), observations as materialized (
  select e.*, coalesce(e.review_due_at<=as_of,false) review_due,
    exists(select 1 from usable x where x.kind=e.kind and x.topic_key=e.topic_key
      and x.stance<>e.stance and x.basis='explicit') conflicting_explicit
  from usable e
), observed as (
  select * from observations order by review_due,(basis='explicit') desc,established_at desc,id limit 24
), relevant_labels as (
  select coalesce(array_agg(distinct label),'{}') labels
  from public.library_entries l join public.books b on b.id=l.book_id
  cross join lateral unnest(private.planner_labels(b.themes_tags||array[b.primary_genre])) label
  where l.user_id=u and l.overall_status in ('Owned - Unread','Wishlist','Recommended','Paused','Currently Reading')
), taste as materialized (
  select 'taste:'||t.id ref,t.id,t.updated_at revision,t.dimension,left(t.preference,500) preference,
    t.direction,t.strength,t.confidence
  from public.taste_profile t,relevant_labels l where t.user_id=u
    and l.labels && private.planner_labels(regexp_split_to_array(t.dimension,' / '))
  order by (t.direction in ('Negative','Mixed')) desc nulls last,t.updated_at desc,t.id
), feedback as materialized (
  select 'feedback:'||f.id ref,f.id,f.updated_at revision,f.book_id,
    f.aspect,f.sentiment,f.evidence_strength,f.confidence,f.generalisable,
    left(f.user_feedback,500) reader_words,left(f.preference_interpretation,400) interpretation,
    coalesce((select jsonb_agg(to_jsonb(link)) from (
      select t.ref taste_ref,x.relation from public.taste_evidence x join taste t on t.id=x.taste_profile_id
      where x.feedback_id=f.id order by x.id limit 8) link),'[]') taste_links
  from public.reading_feedback f,relevant_labels l where f.user_id=u and (
    f.book_id in (select book_id from current_reading union select book_id from completed)
    or (f.generalisable and l.labels && private.planner_labels(regexp_split_to_array(f.aspect,' / ')))
    or exists(select 1 from observations e where e.source_kind='reading_feedback' and e.source_ref=f.id::text)
    or exists(select 1 from public.taste_evidence x join taste t on t.id=x.taste_profile_id where x.feedback_id=f.id))
  order by (f.sentiment in ('Negative','Mixed')) desc nulls last,f.updated_at desc,f.id
)
select jsonb_build_object(
  'current_reading',coalesce((select jsonb_agg(to_jsonb(r)) from current_reading r),'[]'),
  'recent_completed',coalesce((select jsonb_agg(to_jsonb(r)) from completed r),'[]'),
  'active_intent',(select (to_jsonb(i)-array['user_id','request_payload','request_key']) ||
    jsonb_build_object('ref','intent:'||i.id) from public.next_read_intents i where i.user_id=u and i.state='active'),
  'observations',coalesce((select jsonb_agg(to_jsonb(o)) from observed o),'[]'),
  'taste_profile',coalesce((select jsonb_agg(to_jsonb(t)) from (select * from taste limit 10) t),'[]'),
  'reading_feedback',coalesce((select jsonb_agg(to_jsonb(f)) from (select * from feedback limit 12) f),'[]'),
  'next_context_boundary',(select min(least(expires_at,case when not review_due then review_due_at end)) from observations),
  'evidence_revision',encode(sha256(convert_to(jsonb_build_array(
    (select jsonb_agg(to_jsonb(o) order by o.id) from observations o),
    (select jsonb_agg(to_jsonb(t) order by t.id) from taste t),
    (select jsonb_agg(to_jsonb(f) order by f.id) from feedback f))::text,'UTF8')),'hex'));
$$;

create function private.up_next_book_revision(b public.books) returns text
language sql immutable set search_path='' as $$
  select encode(sha256(convert_to(jsonb_build_array(b.title,b.fiction_nonfiction,b.primary_genre,b.themes_tags,
    left(b.synopsis,480))::text,'UTF8')),'hex');
$$;

create function private.up_next_snapshot(u uuid,as_of timestamptz,deadline timestamptz default null) returns jsonb
language sql stable set search_path='' set timezone='UTC' as $$
with context as materialized (select private.up_next_context(u,as_of) data),
candidates as (
  select x,ord,b.synopsis,private.up_next_book_revision(b) metadata_revision,
    exists(select 1 from jsonb_array_elements(context.data->'observations') o
      where not (o->>'review_due')::boolean and o->>'stance'='seek'
      and (x->'labels') ? replace(o->>'topic_key','-',' ')) thematic_label
  from context, jsonb_array_elements(private.next_read_candidates(u)) with ordinality a(x,ord)
  join public.books b on b.id=(x->>'book_id')::uuid
  where not (x->>'deferred')::boolean or coalesce((x->>'locked')::boolean,false)
  order by ((x->>'desired')::boolean or (x->>'old_position') is not null) desc,thematic_label desc,ord
  limit 48
), queue_rows as materialized (
  select q.id queue_id,q.book_id,q.position,q.locked,q.source
  from public.up_next_queue q where q.user_id=u order by q.position,q.id
), excluded as materialized (
  select e.book_id,left(e.reason,240) reason,e.created_at from public.up_next_exclusions e where e.user_id=u
  order by e.created_at desc,e.book_id
), snapshot as (
  select data || jsonb_build_object(
    'version','up-next-v1','owner_id',u,'target_count',8,'visible_count',5,
    'context_revision',encode(sha256(convert_to(data::text,'UTF8')),'hex'),
    'current_reading',coalesce((select jsonb_agg(r||jsonb_build_object('current_page',rs.current_page) order by ord)
      from jsonb_array_elements(data->'current_reading') with ordinality a(r,ord)
      join public.reading_sessions rs on rs.id=(r->>'session_id')::uuid and rs.user_id=u),'[]'),
    'queue',coalesce((select jsonb_agg(to_jsonb(q)) from (select * from queue_rows limit 24) q),'[]'),
    'exclusions',coalesce((select jsonb_agg(to_jsonb(e)) from (select * from excluded limit 32) e),'[]'),
    'exclusion_count',(select count(*) from excluded),
    'queue_revision',encode(sha256(convert_to(jsonb_build_array(
      (select jsonb_agg(to_jsonb(q) order by q.position,q.queue_id) from queue_rows q),
      (select jsonb_agg(to_jsonb(e) order by e.book_id) from excluded e))::text,'UTF8')),'hex'),
    'manual_revision',(select count(*) from public.up_next_refreshes h where h.user_id=u
      and h.reason in ('manual_add','manual_add_first','manual_remove','manual_lock','manual_reorder')),
    'publication_revision',(select count(*) from public.up_next_refreshes h where h.user_id=u and h.librarian_request_key is not null),
    'last_publication',(select s.librarian_refresh_id from public.up_next_planner_state s where s.user_id=u),
    'candidates',coalesce((select jsonb_agg(jsonb_build_object('book_id',x->'book_id','title',x->'title',
      'fiction_nonfiction',x->'fiction_nonfiction','primary_genre',x->'primary_genre',
      'themes_tags',x->'themes_tags','synopsis',left(synopsis,480),'metadata_revision',metadata_revision,
      'pages',x->'pages','ownership_status',x->'ownership_status','available_on',x->'expected_available_on',
      'availability',x->'availability','reading_priority',x->'reading_priority','match_score_10',x->'match_score_10',
      'match_confidence',x->'match_confidence','desired',x->'desired','deferred',x->'deferred','locked',x->'locked')
      order by x->>'book_id') from candidates),'[]')) payload,
    coalesce(deadline,to_timestamp((floor(extract(epoch from as_of)/300)+6)*300)) expires_at
  from context
)
select payload || jsonb_build_object('expires_at',expires_at,
  'revision',encode(sha256(convert_to(jsonb_build_array(payload,expires_at)::text,'UTF8')),'hex'))
from snapshot;
$$;

-- No JWT is supplied by the project SQL connector. Its invoker session role
-- must be postgres, and every requested owner must match private.app_state.
create function private.up_next_connector_owner() returns uuid
language plpgsql stable set search_path='' as $$
declare u uuid;
begin
  if current_user<>'postgres' or session_user<>'postgres' then
    raise exception 'Trusted Librarian connector required' using errcode='42501';
  end if;
  select owner_user_id into u from private.app_state where singleton;
  if u is null then raise exception 'Reading Room owner is not configured' using errcode='42501'; end if;
  return u;
end $$;

create function private.librarian_up_next_snapshot() returns jsonb
language sql stable set search_path='' as $$
  select private.up_next_snapshot(private.up_next_connector_owner(),statement_timestamp());
$$;

create function private.record_up_next_context(p_owner uuid,p_request_key text,p_evidence jsonb) returns uuid
language plpgsql set search_path='' as $$
declare u uuid:=private.up_next_connector_owner();
begin
  if p_owner is distinct from u then
    raise exception 'Reading Room owner mismatch' using errcode='42501';
  end if;
  return private.record_librarian_context_for_owner(u,p_request_key,p_evidence);
end $$;

create function private.next_read_dispatch_for_owner(u uuid,action text,session uuid,payload jsonb,request_key text)
returns jsonb language plpgsql set search_path='' as $$
declare sid uuid; bid uuid; iid uuid; previous public.next_read_intents%rowtype; result jsonb; k text;
begin
  if action='snapshot' then return private.next_read_snapshot(u); end if;
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('next-read:'||u::text,0));
  if action='refresh' then
    return private.refresh_next_read(u,left(coalesce(payload->>'reason','explicit_refresh'),200),coalesce((payload->>'force')::boolean,true));
  elsif action='expire' then
    if nullif(btrim(payload->>'reason'),'') is null then raise exception 'Expiry reason required'; end if;
    update public.next_read_intents set state='expired',expiry_reason=left(payload->>'reason',200),expired_at=now(),updated_at=now() where user_id=u and state='active';
    return private.refresh_next_read(u,'intent_expired');
  elsif action in ('save','acknowledge') then
    -- Retry lookup comes before session validation: a completed transition cannot resurrect old intent.
    if action='save' then
      if request_key is null or length(request_key) not between 1 and 200 then raise exception 'A stable request key is required'; end if;
      select * into previous from public.next_read_intents i where i.user_id=u and i.request_key=next_read_dispatch_for_owner.request_key;
      if found then
        if previous.source_session_id is distinct from session or previous.request_payload is distinct from payload then
          raise exception 'Request key already used with different intent';
        end if;
        return jsonb_build_object('intent_id',previous.id,'state',previous.state,'duplicate',true);
      end if;
    end if;
    if session is not null then
      select rs.id,rs.book_id into sid,bid from public.reading_sessions rs
        where rs.user_id=u and rs.id=session and rs.status in ('Reading','Paused','Completed','DNF');
      if sid is null then raise exception 'Reading transition not found'; end if;
      if exists(select 1 from public.reading_sessions newer join public.reading_sessions source on source.id=sid
        where newer.user_id=u and newer.id<>sid and newer.started_at>coalesce(source.completed_at,source.started_at)
          and newer.book_id<>source.book_id and newer.status in ('Reading','Completed')) then
        raise exception 'Reading transition has passed';
      end if;
    elsif action='acknowledge' then raise exception 'Session required'; end if;
    if action='acknowledge' then
      if coalesce(payload->>'status','') not in ('asked','skipped') then raise exception 'Invalid acknowledgement'; end if;
      insert into public.next_read_transitions(user_id,session_id,status) values(u,sid,payload->>'status')
        on conflict(user_id,session_id) do nothing returning session_id into sid;
      return jsonb_build_object('acknowledged',sid is not null,'session_id',session);
    end if;
    if jsonb_typeof(payload) is distinct from 'object' then raise exception 'Intent must be an object'; end if;
    for k in select jsonb_object_keys(payload) loop
      if not(k=any(array['fiction_nonfiction','preferred_genres','avoided_genres','preferred_max_pages','prefer_shorter','change_of_pace',
          'desired_styles','avoided_styles','desired_book_ids','deferred_book_ids','context','confidence','source'])) then raise exception 'Unknown intent field: %',k; end if;
    end loop;
    foreach k in array array['preferred_genres','avoided_genres','desired_styles','avoided_styles','desired_book_ids','deferred_book_ids'] loop
      if payload ? k and (jsonb_typeof(payload->k)<>'array' or jsonb_array_length(payload->k)>50) then raise exception 'Invalid intent array: %',k; end if;
      if exists(select 1 from jsonb_array_elements(coalesce(payload->k,'[]')) x where jsonb_typeof(x)<>'string' or length(x #>> '{}')>200) then raise exception 'Invalid intent label: %',k; end if;
    end loop;
    if exists(select 1 from jsonb_array_elements_text(coalesce(payload->'desired_book_ids','[]') || coalesce(payload->'deferred_book_ids','[]')) x
      where not exists(select 1 from public.library_entries le where le.user_id=u and le.book_id=x::uuid)) then raise exception 'Intent books must belong to your library'; end if;
    update public.next_read_intents set state='expired',expiry_reason='replaced_by_new_intent',expired_at=now(),updated_at=now() where user_id=u and state='active';
    insert into public.next_read_intents(user_id,source_session_id,source_book_id,fiction_nonfiction,preferred_genres,avoided_genres,
      preferred_max_pages,prefer_shorter,change_of_pace,desired_styles,avoided_styles,desired_book_ids,deferred_book_ids,context,confidence,source,request_key,request_payload)
    values(u,sid,bid,payload->>'fiction_nonfiction',
      array(select jsonb_array_elements_text(coalesce(payload->'preferred_genres','[]'))),array(select jsonb_array_elements_text(coalesce(payload->'avoided_genres','[]'))),
      (payload->>'preferred_max_pages')::integer,coalesce((payload->>'prefer_shorter')::boolean,false),coalesce((payload->>'change_of_pace')::boolean,false),
      array(select jsonb_array_elements_text(coalesce(payload->'desired_styles','[]'))),array(select jsonb_array_elements_text(coalesce(payload->'avoided_styles','[]'))),
      array(select x::uuid from jsonb_array_elements_text(coalesce(payload->'desired_book_ids','[]')) x),array(select x::uuid from jsonb_array_elements_text(coalesce(payload->'deferred_book_ids','[]')) x),
      payload->>'context',coalesce(payload->>'confidence','Medium'),coalesce(payload->>'source','user'),request_key,payload) returning id into iid;
    if sid is not null then
      insert into public.next_read_transitions(user_id,session_id,status) values(u,sid,'captured')
        on conflict(user_id,session_id) do update set status='captured',acknowledged_at=now();
    end if;
    result:=private.refresh_next_read(u,'intent_saved');
    return result || jsonb_build_object('intent_id',iid,'state','active','duplicate',false);
  end if;
  raise exception 'Invalid planner action';
end $$;

-- Keep the legacy browser and service RPCs on their existing authorization
-- boundary. The connector can call only the save action through its own wrapper.
create or replace function private.next_read_dispatch(action text,session uuid default null,payload jsonb default '{}',request_key text default null)
returns jsonb language sql security definer set search_path='' as $$
  select private.next_read_dispatch_for_owner(private.planner_owner(),action,session,payload,request_key);
$$;

create function private.record_up_next_intent(p_owner uuid,p_session_id uuid,p_request_key text,p_intent jsonb) returns jsonb
language plpgsql set search_path='' as $$
declare u uuid:=private.up_next_connector_owner();
begin
  if p_owner is distinct from u then
    raise exception 'Reading Room owner mismatch' using errcode='42501';
  end if;
  return private.next_read_dispatch_for_owner(u,'save',p_session_id,p_intent,p_request_key);
end $$;

create function private.compose_next_read(u uuid,why text,force_refresh boolean,
  proposal jsonb default null,request_key text default null) returns jsonb
language plpgsql set search_path='' set timezone='UTC' as $$
declare
  candidates jsonb; before_q jsonb; after_q jsonb; c jsonb; suggestion jsonb;
  chosen uuid[]:='{}'; named_books uuid[]; bid uuid; pos integer; target integer; first_open integer;
  result_id uuid; plan_id uuid; active_plan jsonb; origin text; reason text;
  first_availability integer; visible_unowned integer; total_unowned integer; owned_remaining integer;
begin
  perform pg_advisory_xact_lock(hashtextextended('next-read:'||u::text,0));
  select s.librarian_refresh_id,h.librarian_proposal into plan_id,active_plan
  from public.up_next_planner_state s left join public.up_next_refreshes h
    on h.id=s.librarian_refresh_id and h.user_id=s.user_id where s.user_id=u;
  if proposal is not null then
    active_plan:=proposal;
  elsif active_plan is not null and (active_plan->>'context_revision' is distinct from
    encode(sha256(convert_to(private.up_next_context(u,clock_timestamp())::text,'UTF8')),'hex')
    or exists(select 1 from jsonb_array_elements(active_plan->'choices') p
      join public.books b on b.id=(p->>'book_id')::uuid
      join public.library_entries l on l.book_id=b.id and l.user_id=u
      left join public.editions e on e.id=coalesce(l.current_edition_id,b.reference_edition_id)
      where p#>>'{candidate,metadata_revision}' is distinct from private.up_next_book_revision(b)
        or p#>'{candidate,pages}' is distinct from coalesce(to_jsonb(coalesce(l.total_pages,e.page_count)),'null'))) then
    active_plan:=null;
    plan_id:=null;
    force_refresh:=true;
  end if;
  if not force_refresh and exists(select 1 from public.up_next_planner_state where user_id=u and not dirty
    and refreshed_at>now()-interval '1 day') then
    return jsonb_build_object('refreshed',false,'queue_count',jsonb_array_length(private.planner_queue(u)));
  end if;

  before_q:=private.planner_queue(u);
  candidates:=private.next_read_candidates(u);
  select desired_book_ids into named_books from public.next_read_intents where user_id=u and state='active';
  delete from public.up_next_queue q where q.user_id=u
    and not exists(select 1 from jsonb_array_elements(candidates) x where (x->>'book_id')::uuid=q.book_id);
  select coalesce(array_agg(book_id),'{}') into chosen from public.up_next_queue where user_id=u and locked;
  target:=greatest(8,cardinality(chosen));
  select min(slot) into first_open from generate_series(1,target) slot where not exists(
    select 1 from public.up_next_queue where user_id=u and locked and position=slot);
  select coalesce(max((x->>'availability')::integer),0) into first_availability
    from jsonb_array_elements(candidates) x where not ((x->>'book_id')::uuid=any(chosen))
      and not (x->>'deferred')::boolean;

  for pos in 1..greatest(target,coalesce((select max(position) from public.up_next_queue where user_id=u and locked),0)) loop
    if exists(select 1 from public.up_next_queue where user_id=u and locked and position=pos) then continue; end if;
    exit when cardinality(chosen)>=target;
    select count(*) filter(where q.position<=5),count(*) into visible_unowned,total_unowned
    from public.up_next_queue q where q.user_id=u and q.book_id=any(chosen)
      and exists(select 1 from jsonb_array_elements(candidates) x where (x->>'book_id')::uuid=q.book_id
        and (x->>'availability')::integer=0);
    select count(*) into owned_remaining from jsonb_array_elements(candidates) x
      where not ((x->>'book_id')::uuid=any(chosen)) and (x->>'availability')::integer>=1
      and not (x->>'deferred')::boolean;

    select x,p.choice into c,suggestion from jsonb_array_elements(candidates) with ordinality a(x,ord)
    left join jsonb_array_elements(active_plan->'choices') with ordinality p(choice,rank)
      on p.choice->>'book_id'=x->>'book_id'
    where not ((x->>'book_id')::uuid=any(chosen)) and not (x->>'deferred')::boolean
      and (pos is distinct from first_open or ((x->>'availability')::integer>=first_availability
        and not (x->>'ownership_status'='On Order' and (x->>'availability')::integer=0)))
      and ((x->>'availability')::integer>=1 or owned_remaining=0 or (x->>'exceptional_unowned')::boolean
        or (total_unowned<2 and (pos>5 or visible_unowned<1)))
    order by array_position(named_books,(x->>'book_id')::uuid) nulls last,p.rank nulls last,ord limit 1;
    if c is null then continue; end if;
    bid:=(c->>'book_id')::uuid;
    chosen:=array_append(chosen,bid);
    origin:=case when (c->>'desired')::boolean then 'intent'
      when suggestion is not null then 'librarian' else 'fallback' end;
    reason:=case origin when 'intent' then
        case when (c->>'availability')::integer=0 then 'You named it as a next read. It remains a later option while availability is uncertain.'
          else 'You named it as a book you want to read next.' end
      when 'librarian' then suggestion->>'reason'
      else case
        when (c->>'availability')::integer=0 and c->>'ownership_status'='On Order' then
          'Arrival is still uncertain, so this remains a later option.'
        when (c->>'conflicts')::integer>0 then
          'It remains an eligible option, though part of your current request points elsewhere.'
        when (c->>'appetite_matches')::integer>0 then
          'Its genre, themes or length fit part of your current request.'
        when (c->>'soon')::boolean then 'You previously marked this as a reading priority.'
        when (c->>'contrast')::integer>0 and c->>'primary_genre' is not null then
          'It offers a change of genre with '||lower(c->>'primary_genre')||'.'
        when (c->>'taste_signal')::numeric+(c->>'feedback_signal')::numeric>0 then
          'Your Taste Profile or previous feedback supports this subject.'
        when c->>'match_score_10' is not null then
          'Its recorded compatibility helps place it among your eligible reads.'
        else 'This is an eligible option from your library.' end end;
    insert into public.up_next_queue(user_id,book_id,position,source,reason,ai_score,confidence,ranking_details)
    values(u,bid,pos,'AI',reason,case when origin<>'librarian' then (c->>'next_fit')::numeric end,
      case origin when 'librarian' then suggestion->>'confidence' else c->>'match_confidence' end,
      c || jsonb_build_object('decision_origin',origin) || case when origin='librarian' then
        jsonb_build_object('librarian_reconsidered_at',active_plan->'published_at','evidence_refs',suggestion->'evidence_refs')
        else '{}'::jsonb end)
    on conflict(user_id,book_id) do update set position=excluded.position,source=excluded.source,
      reason=excluded.reason,ranking_details=excluded.ranking_details,ai_score=excluded.ai_score,confidence=excluded.confidence
    where (up_next_queue.position,up_next_queue.source,up_next_queue.reason,up_next_queue.ranking_details,
      up_next_queue.ai_score,up_next_queue.confidence) is distinct from (excluded.position,excluded.source,
      excluded.reason,excluded.ranking_details,excluded.ai_score,excluded.confidence);
  end loop;
  delete from public.up_next_queue where user_id=u and not(book_id=any(chosen));
  -- Eligible locks keep their actual stored position, reason, and identity.
  after_q:=private.planner_queue(u);
  insert into public.up_next_refreshes(user_id,reason,algorithm_version,before_queue,after_queue,candidates,
    librarian_request_key,librarian_proposal)
  values(u,why,'context-v3b',before_q,after_q,candidates,request_key,proposal) returning id into result_id;
  if proposal is not null then plan_id:=result_id; end if;
  insert into public.up_next_planner_state(user_id,dirty,reasons,refreshed_at,librarian_refresh_id)
    values(u,false,'{}',now(),plan_id) on conflict(user_id) do update
    set dirty=false,reasons='{}',refreshed_at=now(),librarian_refresh_id=excluded.librarian_refresh_id;
  return jsonb_build_object('refreshed',true,'refresh_id',result_id,'queue_count',jsonb_array_length(after_q));
end $$;

create or replace function private.refresh_next_read(u uuid,why text,force_refresh boolean default true) returns jsonb
language sql set search_path='' as $$
  select private.compose_next_read(u,why,force_refresh);
$$;

create function private.publish_librarian_up_next(p_owner uuid,p_request_key text,p_snapshot_revision text,
  p_snapshot_expires_at timestamptz,p_choices jsonb) returns jsonb
language plpgsql set search_path='' set timezone='UTC' as $$
declare
  prior public.up_next_refreshes; snapshot jsonb; evidence jsonb; cited jsonb;
  payload jsonb; plan jsonb; choice jsonb; candidate jsonb; ref text;
  seen_books text[]:='{}'; audited_choices jsonb:='[]'; result jsonb; as_of timestamptz;
begin
  if p_owner is distinct from private.up_next_connector_owner() then
    raise exception 'Reading Room owner mismatch' using errcode='42501';
  end if;
  if current_setting('transaction_isolation')<>'read committed' then
    raise exception 'Publication requires read committed isolation' using errcode='25000';
  end if;
  if p_request_key is null or p_request_key !~ '^[a-z0-9][a-z0-9:_-]{7,159}$'
     or p_snapshot_revision is null or p_snapshot_revision !~ '^[0-9a-f]{64}$'
     or p_snapshot_expires_at is null or not isfinite(p_snapshot_expires_at)
     or jsonb_typeof(p_choices) is distinct from 'array' or octet_length(p_choices::text)>24000 then
    raise exception 'Invalid publication envelope' using errcode='22023';
  end if;
  if jsonb_array_length(p_choices) not between 1 and 8 then
    raise exception 'Supply one to eight ordered choices' using errcode='22023';
  end if;

  -- SHARE prevents inserts, corrections and withdrawals of evidence even via
  -- older writers and direct SQL. Queue locks also cover legacy direct DML.
  -- Take all locks without waiting to avoid inverting the queue RPC's lock order.
  begin
    if not pg_try_advisory_xact_lock(hashtextextended('next-read:'||p_owner::text,0)) then
      return jsonb_build_object('status','busy');
    end if;
    lock table private.app_state,public.books,public.editions,public.library_entries,public.library_events,
      public.reading_sessions,public.progress_logs,public.recommendations,public.next_read_intents,
      public.librarian_context_evidence,public.reading_feedback,public.taste_profile,public.taste_evidence in share mode nowait;
    lock table public.up_next_queue,public.up_next_exclusions,public.up_next_planner_state,
      public.up_next_refreshes in share row exclusive mode nowait;
  exception when lock_not_available then
    return jsonb_build_object('status','busy');
  end;
  if p_owner is distinct from private.up_next_connector_owner() then
    raise exception 'Reading Room owner mismatch' using errcode='42501';
  end if;
  payload:=jsonb_build_object('snapshot_revision',p_snapshot_revision,'snapshot_expires_at',p_snapshot_expires_at,'choices',p_choices);
  select * into prior from public.up_next_refreshes where user_id=p_owner and librarian_request_key=p_request_key;
  if found then
    if prior.librarian_proposal->'request' is distinct from payload then
      raise exception 'Publication key already used for another proposal' using errcode='22023';
    end if;
    return jsonb_build_object('status','duplicate','refresh_id',prior.id,'queue',private.planner_queue(p_owner));
  end if;

  as_of:=clock_timestamp();
  if p_snapshot_expires_at<=as_of then
    return jsonb_build_object('status','stale','reason','snapshot_expired');
  end if;
  if p_snapshot_expires_at>as_of+interval '30 minutes' or mod(extract(epoch from p_snapshot_expires_at),300)<>0 then
    raise exception 'Invalid snapshot deadline' using errcode='22023';
  end if;
  snapshot:=private.up_next_snapshot(p_owner,as_of,p_snapshot_expires_at);
  if snapshot->>'revision' is distinct from p_snapshot_revision then
    return jsonb_build_object('status','stale','reason','planning_inputs_changed');
  end if;
  evidence:=(snapshot->'observations')||(snapshot->'taste_profile')||(snapshot->'reading_feedback')||
    (snapshot->'current_reading')||(snapshot->'recent_completed')||coalesce(snapshot->'active_intent','null');
  for choice in select value from jsonb_array_elements(p_choices) loop
    if jsonb_typeof(choice) is distinct from 'object' then
      raise exception 'Each choice must be an object' using errcode='22023';
    end if;
    if not choice ?& array['book_id','reason','confidence','evidence_refs']
       or (choice-array['book_id','reason','confidence','evidence_refs'])<>'{}'
       or jsonb_typeof(choice->'book_id') is distinct from 'string'
       or jsonb_typeof(choice->'reason') is distinct from 'string'
       or jsonb_typeof(choice->'evidence_refs') is distinct from 'array'
       or coalesce(choice->>'confidence','') not in ('Low','Medium','High')
       or length(choice->>'reason')>240 or choice->>'reason' !~ '[^[:space:]]'
       or choice->>'reason' ~ '[[:cntrl:]]' then
      raise exception 'Invalid choice fields' using errcode='22023';
    end if;
    if jsonb_array_length(choice->'evidence_refs') not between 1 and 6 then
      raise exception 'Cite one to six planning evidence references per choice' using errcode='22023';
    end if;
    select x into candidate from jsonb_array_elements(snapshot->'candidates') x
      where x->>'book_id'=choice->>'book_id' and not (x->>'deferred')::boolean
        and not coalesce((x->>'locked')::boolean,false);
    if candidate is null or (choice->>'book_id')=any(seen_books) then
      raise exception 'Duplicate, locked or ineligible candidate' using errcode='22023';
    end if;
    seen_books:=array_append(seen_books,choice->>'book_id');
    cited:='[]';
    for ref in select jsonb_array_elements_text(choice->'evidence_refs') loop
      select x into plan from jsonb_array_elements(evidence) x where x->>'ref'=ref
        and not coalesce((x->>'review_due')::boolean,false)
        and not (x->>'basis' is not distinct from 'inferred' and (x->>'conflicting_explicit')::boolean);
      if plan is null or exists(select 1 from jsonb_array_elements(cited) x where x->>'ref'=ref) then
        raise exception 'Duplicate, missing or unusable evidence reference' using errcode='22023';
      end if;
      cited:=cited||jsonb_build_array(plan);
    end loop;
    audited_choices:=audited_choices||jsonb_build_array(choice||jsonb_build_object('candidate',candidate,'evidence',cited));
  end loop;
  if clock_timestamp()>=p_snapshot_expires_at or snapshot->>'context_revision' is distinct from
    encode(sha256(convert_to(private.up_next_context(p_owner,clock_timestamp())::text,'UTF8')),'hex') then
    return jsonb_build_object('status','stale','reason','planning_inputs_expired');
  end if;

  plan:=jsonb_build_object('request',payload,'choices',audited_choices,'context_revision',snapshot->'context_revision',
    'publisher','chatgpt_supabase_connector','published_at',clock_timestamp());
  result:=private.compose_next_read(p_owner,'librarian_publication',true,plan,p_request_key);
  if clock_timestamp()>=least(p_snapshot_expires_at,(snapshot->>'next_context_boundary')::timestamptz) then
    raise exception 'Planning inputs expired during publication' using errcode='40001';
  end if;
  return jsonb_build_object('status','published','refresh_id',result->'refresh_id','queue',private.planner_queue(p_owner));
end $$;

-- Preserve the original view (including its frozen v_library column list).
create view public.v_up_next_contextual with (security_invoker=true) as
select v.*,case when v.locked then 'pinned' else q.ranking_details->>'decision_origin' end decision_origin,
  case when not v.locked and q.ranking_details->>'decision_origin'='librarian'
    then q.ranking_details->>'librarian_reconsidered_at' end librarian_reconsidered_at
from public.v_up_next v join public.up_next_queue q on q.id=v.queue_id;
revoke all on public.v_up_next_contextual from public,anon,authenticated,service_role;
grant select on public.v_up_next_contextual to authenticated;

-- Retain the edit contract and return its existing rows with additive labels.
create or replace function public.edit_up_next(p_action text,p_args jsonb default '{}') returns jsonb
language plpgsql security invoker set search_path='' as $$
begin
  if p_action='refresh' then
    perform public.refresh_up_next('manual_refresh',true);
  elsif p_action in ('add','add_first') then
    if p_action='add' then
      p_args:=jsonb_build_object('book_id',p_args->>'book_id','source','Manual','locked',true,
        'reason','Added manually from Library.');
    end if;
    perform private.edit_next_read_queue(p_action,p_args);
  elsif p_action in ('remove','lock','reorder') then
    if p_action='reorder' and jsonb_typeof(p_args->'expected_queue_ids') is distinct from 'array' then
      raise exception 'Expected queue order is required' using errcode='22023';
    end if;
    perform private.edit_next_read_queue(p_action,p_args);
  else
    raise exception 'Invalid queue action' using errcode='22023';
  end if;
  return (select coalesce(jsonb_agg(to_jsonb(q) order by q.position),'[]') from public.v_up_next_contextual q);
end $$;

revoke all on function private.up_next_connector_owner(),private.librarian_up_next_snapshot(),
  private.up_next_snapshot(uuid,timestamptz,timestamptz),private.up_next_context(uuid,timestamptz),
  private.publish_librarian_up_next(uuid,text,text,timestamptz,jsonb),
  private.record_up_next_context(uuid,text,jsonb),private.record_up_next_intent(uuid,uuid,text,jsonb),
  private.compose_next_read(uuid,text,boolean,jsonb,text),private.record_librarian_context_for_owner(uuid,text,jsonb),
  private.next_read_dispatch_for_owner(uuid,text,uuid,jsonb,text),
  private.up_next_book_revision(public.books)
  from public,anon,authenticated,service_role;
