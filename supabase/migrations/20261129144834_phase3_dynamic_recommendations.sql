-- Recommendation history is separate from the existing lifecycle and queue.
create table public.recommendation_assessments (
  id uuid primary key default gen_random_uuid(),
  recommendation_id uuid not null references public.recommendations(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  work_version bigint not null,
  request_key text,
  request_fingerprint text,
  publisher text not null check (publisher in ('legacy_observed','legacy_insert','chatgpt_supabase_connector')),
  compatibility_score numeric(3,1) check (compatibility_score between 0 and 10),
  compatibility_confidence text check (compatibility_confidence in ('Low','Medium','High')),
  compatibility_reason text,
  relevance_score numeric(3,1) check (relevance_score between 0 and 10),
  relevance_reason text,
  relevance_valid_until timestamptz,
  themes text[] not null default '{}',
  evidence jsonb not null,
  reasons text[] not null,
  input_fingerprint text not null,
  compatibility_fingerprint text,
  relevance_fingerprint text,
  assessed_at timestamptz,
  recorded_at timestamptz not null default clock_timestamp(),
  unique(recommendation_id,work_version),
  unique(user_id,request_key)
);
create index recommendation_assessments_user_idx on public.recommendation_assessments(user_id);

-- Once selected, a first read can use that assessment even if a new one is
-- published before start. Subsequent reads get their own start-time anchor.
create table private.recommendation_selections (
  recommendation_id uuid primary key references public.recommendations(id) on delete cascade,
  assessment_id uuid references public.recommendation_assessments(id) on delete cascade,
  event_id bigint not null unique,
  selected_at timestamptz not null,
  legacy_prediction jsonb
);
create index recommendation_selections_assessment_idx on private.recommendation_selections(assessment_id);

create table public.recommendation_readings (
  recommendation_id uuid not null references public.recommendations(id) on delete cascade,
  session_id uuid not null,
  user_id uuid not null references auth.users(id) on delete cascade,
  assessment_id uuid references public.recommendation_assessments(id) on delete cascade,
  attribution text not null check (attribution in ('selected','started','unknown')),
  selection_event_id bigint,
  legacy_prediction jsonb,
  started_at timestamptz,
  primary key(recommendation_id,session_id)
);
create index recommendation_readings_session_idx on public.recommendation_readings(session_id);
create index recommendation_readings_assessment_idx on public.recommendation_readings(assessment_id);
create index recommendation_readings_user_idx on public.recommendation_readings(user_id);

create table public.recommendation_outcomes (
  id uuid primary key default gen_random_uuid(),
  recommendation_id uuid not null,
  session_id uuid not null,
  user_id uuid not null references auth.users(id) on delete cascade,
  revision integer not null,
  actual jsonb not null,
  material_fingerprint text not null,
  recorded_at timestamptz not null default clock_timestamp(),
  foreign key(recommendation_id,session_id)
    references public.recommendation_readings(recommendation_id,session_id) on delete cascade,
  unique(recommendation_id,session_id,revision)
);
create index recommendation_outcomes_user_idx on public.recommendation_outcomes(user_id);

alter table public.recommendation_assessments enable row level security;
alter table public.recommendation_readings enable row level security;
alter table public.recommendation_outcomes enable row level security;
create policy recommendation_assessments_owner on public.recommendation_assessments for select
  to authenticated using (user_id=(select auth.uid()) and (select private.is_owner()));
create policy recommendation_readings_owner on public.recommendation_readings for select
  to authenticated using (user_id=(select auth.uid()) and (select private.is_owner()));
create policy recommendation_outcomes_owner on public.recommendation_outcomes for select
  to authenticated using (user_id=(select auth.uid()) and (select private.is_owner()));
revoke all on public.recommendation_assessments,public.recommendation_readings,public.recommendation_outcomes
  from public,anon,authenticated,service_role;
grant select on public.recommendation_assessments,public.recommendation_readings,public.recommendation_outcomes to authenticated;

create table private.recommendation_work (
  recommendation_id uuid primary key references public.recommendations(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  version bigint not null default 1,
  compatibility boolean not null,
  relevance boolean not null,
  reasons text[] not null,
  topics text[] not null default '{}',
  dependency_refs text[] not null default '{}',
  pending_since timestamptz,
  available_at timestamptz not null default clock_timestamp(),
  lease_token uuid,
  lease_until timestamptz,
  claim_fingerprint text,
  attempts integer not null default 0,
  retries bigint not null default 0,
  stale_publications bigint not null default 0,
  review_at timestamptz
);
create index recommendation_work_pending_idx on private.recommendation_work(user_id,available_at,pending_since)
  where pending_since is not null;
create index recommendation_work_user_idx on private.recommendation_work(user_id);
create index recommendation_work_review_idx on private.recommendation_work(user_id,review_at)
  where review_at is not null;
create index recommendation_work_refs_idx on private.recommendation_work using gin(dependency_refs);
create index recommendation_work_topics_idx on private.recommendation_work using gin(topics);

create function private.recommendation_hash(value jsonb) returns text
language sql immutable strict set search_path='' as $$
  select encode(sha256(convert_to(value::text,'UTF8')),'hex');
$$;

create function private.recommendation_words(value text) returns text
language sql immutable set search_path='' as $$
  select nullif(btrim(regexp_replace(coalesce(value,''),'[[:space:]]+',' ','g')),'');
$$;

create function private.recommendation_topics(labels text[]) returns text[]
language sql immutable set search_path='' as $$
  select array(select distinct btrim(regexp_replace(lower(label),'[^[:alnum:]]+','-','g'),'-')
    from unnest(labels) label where label ~ '[[:alnum:]]' order by 1);
$$;

create function private.recommendation_baseline(r public.recommendations,origin text) returns void
language sql set search_path='' set timezone='UTC' as $$
  insert into public.recommendation_assessments
    (recommendation_id,user_id,work_version,publisher,compatibility_score,compatibility_confidence,
     compatibility_reason,themes,evidence,reasons,input_fingerprint,assessed_at)
  select r.id,r.user_id,0,origin,r.match_score_10,
    case when origin='legacy_insert' then r.match_confidence end,r.why_recommended,r.key_themes,
    jsonb_build_object('legacy',v),array[origin],private.recommendation_hash(v),r.last_evaluated_at
  from (select jsonb_build_object('source_created_at',r.created_at,'source_revision',r.updated_at,
    'date_recommended',r.date_recommended,'last_evaluated_at',r.last_evaluated_at,
    'recommended_by',r.recommended_by,'strength',r.recommendation_strength,'score',r.match_score_10,
    'confidence',r.match_confidence,'reason',r.why_recommended,'themes',r.key_themes,
    'outcome',r.outcome,'prediction_accuracy',r.prediction_accuracy_5,'learning',r.prediction_learning) v) source
  where r.user_id is not null
  on conflict (recommendation_id,work_version) do nothing;
$$;

select private.recommendation_baseline(r,'legacy_observed') from public.recommendations r;

create function private.recommendation_feedback_content(f public.reading_feedback) returns jsonb
language sql immutable set search_path='' as $$
  select jsonb_build_object('book_id',f.book_id,'session_id',f.session_id,'stage',f.reading_stage,
    'aspect',private.recommendation_words(f.aspect),'sentiment',f.sentiment,
    'raw_feedback',private.recommendation_words(f.user_feedback),
    'interpretation',private.recommendation_words(f.preference_interpretation),
    'strength',f.evidence_strength,'confidence',f.confidence,'generalisable',f.generalisable);
$$;

create function private.capture_recommendation_outcome(u uuid,s uuid) returns boolean
language plpgsql security definer set search_path='' set timezone='UTC' as $$
declare
  reading public.recommendation_readings;
  session_row public.reading_sessions;
  previous public.recommendation_outcomes;
  actual jsonb;
  fingerprint text;
  changed boolean := false;
begin
  for reading in select * from public.recommendation_readings
    where user_id=u and session_id=s order by recommendation_id for update
  loop
    select * into session_row from public.reading_sessions where id=s and user_id=u;
    if not found then return changed; end if;
    select * into previous from public.recommendation_outcomes o
      where o.recommendation_id=reading.recommendation_id and o.session_id=s order by revision desc limit 1;
    if previous.id is null and session_row.status not in ('Completed','DNF') then continue; end if;
    select jsonb_build_object(
      'status',session_row.status,'session_type',session_row.session_type,'completed_at',session_row.completed_at,
      'rating_5',session_row.user_rating_5,'review',session_row.review,
      'dnf_notes',case when session_row.status='DNF' then session_row.notes end,
      'feedback',coalesce(jsonb_agg(jsonb_build_object('id',f.id,'revision',f.updated_at,
        'reader_words',f.user_feedback,'content',private.recommendation_feedback_content(f)) order by f.id)
        filter (where f.id is not null),'[]'::jsonb))
    into actual from public.reading_feedback f where f.user_id=u and f.session_id=s and f.book_id=session_row.book_id;
    fingerprint:=private.recommendation_hash((actual - 'feedback' - 'review' - 'dnf_notes') ||
      jsonb_build_object('review',private.recommendation_words(session_row.review),
        'dnf_notes',private.recommendation_words(actual->>'dnf_notes'),'feedback',
        (select coalesce(jsonb_agg(x.content order by x.content),'[]') from
          (select distinct item->'content' content from jsonb_array_elements(actual->'feedback') item) x)));

    if previous.material_fingerprint is distinct from fingerprint then
      insert into public.recommendation_outcomes(recommendation_id,session_id,user_id,revision,actual,material_fingerprint)
      values(reading.recommendation_id,s,u,coalesce(previous.revision,0)+1,actual,fingerprint);
      changed:=true;
    end if;
  end loop;
  return changed;
end $$;

-- A legacy Wishlist event can prove the prediction fields it actually stored.
-- It cannot supply a time-versioned rationale or a historical assessment ID.
insert into private.recommendation_selections(recommendation_id,event_id,selected_at,legacy_prediction)
select distinct on (r.id) r.id,e.id,e.occurred_at,jsonb_build_object(
  'match_score_10',e.payload->'match_score_10','recommendation_strength',e.payload->'recommendation_strength')
from public.library_events e join public.recommendations r
  on r.id::text=e.payload->>'recommendation_id' and r.user_id=e.user_id and r.book_id=e.book_id
where e.event_type='wishlist_added_from_recommendation'
order by r.id,e.occurred_at,e.id;

-- Attribute older sessions only when a selection or a unique plausible row is known.
insert into public.recommendation_readings
  (recommendation_id,session_id,user_id,attribution,selection_event_id,legacy_prediction,started_at)
select candidate.id,s.id,s.user_id,'unknown',candidate.event_id,candidate.legacy_prediction,s.started_at
from public.reading_sessions s
cross join lateral (
  select r.id,x.event_id,x.legacy_prediction,count(*) over () possible
  from public.recommendations r left join private.recommendation_selections x on x.recommendation_id=r.id
    and s.session_type='First Read' and x.selected_at<=s.started_at
  where r.user_id=s.user_id and r.book_id=s.book_id and
    (x.event_id is not null or coalesce(r.date_recommended,r.created_at::date)<=coalesce(s.started_at,s.completed_at,s.created_at)::date)
  order by (x.event_id is not null) desc,x.selected_at,r.id limit 1
) candidate
where s.status in ('Reading','Paused','Completed','DNF') and (candidate.possible=1 or candidate.event_id is not null);

select private.capture_recommendation_outcome(s.user_id,s.id)
from (select distinct user_id,session_id id from public.recommendation_readings) s;

create function private.recommendation_candidate_topics(b public.books,r public.recommendations,a public.recommendation_assessments)
returns text[] language sql immutable set search_path='' as $$
  select private.recommendation_topics(b.themes_tags||array[b.primary_genre,b.fiction_nonfiction]||
    r.key_themes||coalesce(a.themes,'{}'));
$$;

-- Enqueue up to four unlinked candidates per signal. Reserve one place for a
-- matching older candidate, independently of shelf prominence.
create function private.queue_recommendation_changes(u uuid,books uuid[],refs text[],labels text[],
  why text,fit boolean,timely boolean,discover boolean) returns void
language sql set search_path='' as $$
  with candidates as materialized (
    select r.id,r.book_id,r.is_active,r.frontend_featured,r.user_interest,r.display_rank,
      a.recorded_at,private.recommendation_candidate_topics(b,r,a) && labels as matched,
      coalesce(w.pending_since is not null and w.topics && labels,false) already_discovering,
      coalesce(r.book_id=any(books) or w.dependency_refs && refs or (w.pending_since is not null and w.topics && labels),false) direct,
      (r.is_active and coalesce(r.recommendation_status,'New') in ('New','Shortlisted') and l.id is null
        or l.overall_status in ('Owned - Unread','Wishlist','Paused') and l.ownership_status in ('Owned','Borrowed','On Order')) surfaced
    from public.recommendations r join public.books b on b.id=r.book_id
    left join private.recommendation_work w on w.recommendation_id=r.id
    left join public.library_entries l on l.user_id=u and l.book_id=r.book_id
    left join lateral (select a.* from public.recommendation_assessments a where a.recommendation_id=r.id
      order by a.work_version desc limit 1) a on true
    where r.user_id=u and r.recommendation_status is distinct from 'Dismissed'
      and (discover or r.book_id=any(books) or w.dependency_refs && refs or (w.pending_since is not null and w.topics && labels))
  ), discovery_budget as (
    select greatest(0,4-count(*) filter(where already_discovering)) places from candidates
  ), top_discovery as (
    select id from candidates where discover and not direct and (matched or
      surfaced and not exists(select 1 from candidates where direct or matched))
    order by matched desc,surfaced desc nulls last,frontend_featured desc,
      user_interest in ('Very High','High') desc nulls last,display_rank,recorded_at,id
    limit (select greatest(0,places-1) from discovery_budget)
  ), older_discovery as (
    select id from candidates c where discover and not direct
      and (matched or (surfaced and not exists(select 1 from candidates where direct or matched)))
      and not exists(select 1 from top_discovery t where t.id=c.id)
    order by recorded_at nulls first,id limit (select least(places,1) from discovery_budget)
  ), affected as (
    select id from candidates where direct
    union select id from top_discovery
    union select id from older_discovery
  )
  insert into private.recommendation_work as w(recommendation_id,user_id,compatibility,relevance,reasons,topics,pending_since)
  select id,u,fit,timely,array[why],labels,clock_timestamp() from affected order by id
  on conflict(recommendation_id) do update set
    version=w.version+1,compatibility=w.compatibility or excluded.compatibility,relevance=w.relevance or excluded.relevance,
    reasons=array(select distinct x from unnest(w.reasons||excluded.reasons) x order by x),
    topics=array(select distinct x from unnest(w.topics||excluded.topics) x order by x limit 48),
    pending_since=coalesce(w.pending_since,excluded.pending_since),available_at=excluded.available_at,
    lease_token=null,lease_until=null,claim_fingerprint=null,attempts=0;
$$;

create function private.recommendation_lifecycle_change() returns trigger
language plpgsql security definer set search_path='' as $$
declare
  rid uuid;
  anchor uuid;
  selection private.recommendation_selections;
  has_selection boolean;
  changed boolean;
  labels text[];
begin
  if tg_op='DELETE' then
    if old.user_id is not null and old.status in ('Completed','DNF') then
      perform private.queue_recommendation_changes(old.user_id,array[old.book_id],array['session:'||old.id],
        '{}','reading_outcome',true,false,false);
    end if;
    return null;
  end if;
  if new.user_id is null then return null; end if;
  if new.status in ('Reading','Paused','Completed','DNF') and
      (tg_op='INSERT' or old.status='Planned' or old.started_at is null and new.started_at is not null) and
      not exists(select 1 from public.recommendation_readings where session_id=new.id) then
    select r.id into rid from public.recommendations r
    left join private.recommendation_selections x on x.recommendation_id=r.id
      and x.selected_at<=new.started_at and new.session_type='First Read'
    where r.user_id=new.user_id and r.book_id=new.book_id and (r.recommendation_status is distinct from 'Dismissed' or x.event_id is not null)
      and (new.started_at is null or r.created_at<=new.started_at or r.date_recommended<new.started_at::date)
    order by (x.event_id is not null) desc,r.is_active desc,r.created_at desc,r.id limit 1;
    if rid is not null then
      select * into selection from private.recommendation_selections
        where recommendation_id=rid and selected_at<=new.started_at and new.session_type='First Read';
      has_selection:=found;
      if has_selection then
        anchor:=selection.assessment_id;
      else
        select id into anchor from public.recommendation_assessments where recommendation_id=rid
          and recorded_at<=new.started_at order by work_version desc limit 1;
      end if;
      insert into public.recommendation_readings
        (recommendation_id,session_id,user_id,assessment_id,attribution,selection_event_id,legacy_prediction,started_at)
      values(rid,new.id,new.user_id,anchor,case when anchor is null then 'unknown' when has_selection then 'selected' else 'started' end,
        selection.event_id,selection.legacy_prediction,new.started_at)
      on conflict do nothing;
    end if;
  end if;
  if tg_op='UPDATE' and (new.status,new.session_type,new.completed_at,new.user_rating_5,
        private.recommendation_words(new.review),case when new.status='DNF' then private.recommendation_words(new.notes) end)
      is not distinct from (old.status,old.session_type,old.completed_at,old.user_rating_5,
        private.recommendation_words(old.review),case when old.status='DNF' then private.recommendation_words(old.notes) end) then
    return null;
  end if;
  changed:=private.capture_recommendation_outcome(new.user_id,new.id);
  if changed or new.status in ('Completed','DNF') or (tg_op='UPDATE' and old.status in ('Completed','DNF')) then
    select private.recommendation_topics(b.themes_tags||array[b.primary_genre])
      into labels from public.books b where b.id=new.book_id;
    perform private.queue_recommendation_changes(new.user_id,array[new.book_id],array['session:'||new.id],
      coalesce(labels,'{}'),'reading_outcome',true,false,true);
  end if;
  return null;
end $$;

create trigger recommendation_session_change
  after insert or update of status,started_at,completed_at,session_type,user_rating_5,review,notes or delete on public.reading_sessions
  for each row execute function private.recommendation_lifecycle_change();

create function private.recommendation_select_event() returns trigger
language plpgsql security definer set search_path='' as $$
declare rid uuid; anchor uuid;
begin
  if new.event_type<>'wishlist_added_from_recommendation' then return null; end if;
  select r.id into rid from public.recommendations r where r.id::text=new.payload->>'recommendation_id'
    and r.user_id=new.user_id and r.book_id=new.book_id and r.recommendation_status is distinct from 'Dismissed';
  if not found then return null; end if;
  select id into anchor from public.recommendation_assessments where recommendation_id=rid
    and recorded_at<=new.occurred_at order by work_version desc limit 1;
  insert into private.recommendation_selections(recommendation_id,assessment_id,event_id,selected_at)
  values(rid,anchor,new.id,new.occurred_at) on conflict(recommendation_id) do nothing;
  return null;
end $$;

create trigger recommendation_selection_event after insert on public.library_events
  for each row when (new.event_type='wishlist_added_from_recommendation')
  execute function private.recommendation_select_event();

create function private.recommendation_feedback_changed() returns trigger
language plpgsql security definer set search_path='' as $$
declare
  f public.reading_feedback;
  previous jsonb;
  current_value jsonb;
  labels text[];
  refs text[];
begin
  if tg_op<>'INSERT' then previous:=private.recommendation_feedback_content(old); end if;
  if tg_op<>'DELETE' then current_value:=private.recommendation_feedback_content(new); end if;
  if previous is not distinct from current_value then return null; end if;
  f:=case when tg_op='DELETE' then old else new end;
  if f.user_id is null then return null; end if;

  if f.session_id is not null then perform private.capture_recommendation_outcome(f.user_id,f.session_id); end if;
  if tg_op='UPDATE' and old.session_id is not null and old.session_id is distinct from new.session_id then
    perform private.capture_recommendation_outcome(old.user_id,old.session_id);
  end if;

  if tg_op='INSERT' and exists(select 1 from public.reading_feedback x
    where x.user_id=f.user_id and x.book_id=f.book_id and x.id<>f.id
      and private.recommendation_feedback_content(x)=current_value) then return null; end if;
  refs:=array['feedback:'||f.id,'context-source:'||f.id] || array(
    select 'taste:'||t.taste_profile_id from public.taste_evidence t where t.feedback_id=f.id);
  select private.recommendation_topics(
    regexp_split_to_array(case when f.generalisable and coalesce(f.evidence_strength,'Moderate')<>'Weak' then f.aspect end,' / ')
    ||regexp_split_to_array(case when tg_op='UPDATE' and old.generalisable
      and coalesce(old.evidence_strength,'Moderate')<>'Weak' then old.aspect end,' / ')
    ||coalesce(array_agg(e.topic_key) filter(where e.id is not null),'{}'::text[]))
  into labels from public.librarian_context_evidence e where e.user_id=f.user_id and e.source_kind='reading_feedback' and e.source_ref=f.id::text;

  perform private.queue_recommendation_changes(f.user_id,
    array_remove(array[f.book_id,case when tg_op='UPDATE' then old.book_id end],null),
    refs,labels,'feedback_changed',true,
    exists(select 1 from public.librarian_context_evidence e where e.user_id=f.user_id and e.source_kind='reading_feedback' and e.source_ref=f.id::text),
    cardinality(labels)>0);
  return null;
end $$;

create trigger recommendation_feedback_change after insert or update or delete on public.reading_feedback
  for each row execute function private.recommendation_feedback_changed();

create function private.recommendation_taste_content(t public.taste_profile) returns jsonb
language sql immutable set search_path='' as $$
  select jsonb_build_object('dimension',private.recommendation_words(t.dimension),
    'preference',private.recommendation_words(t.preference),'direction',t.direction,'strength',t.strength,'confidence',t.confidence);
$$;

create function private.recommendation_taste_changed() returns trigger
language plpgsql security definer set search_path='' as $$
declare t public.taste_profile; labels text[];
begin
  if tg_op='UPDATE' and private.recommendation_taste_content(old)=private.recommendation_taste_content(new) then return null; end if;
  t:=case when tg_op='DELETE' then old else new end;
  if t.user_id is null then return null; end if;
  labels:=private.recommendation_topics(regexp_split_to_array(t.dimension,' / ') ||
    regexp_split_to_array(case when tg_op='UPDATE' then old.dimension end,' / '));
  perform private.queue_recommendation_changes(t.user_id,'{}',array['taste:'||t.id],labels,'taste_changed',true,false,tg_op<>'DELETE');
  return null;
end $$;

create trigger recommendation_taste_change after insert or update or delete on public.taste_profile
  for each row execute function private.recommendation_taste_changed();

create function private.recommendation_taste_link_changed() returns trigger
language plpgsql security definer set search_path='' as $$
declare t public.taste_profile;
begin
  if tg_op='UPDATE' and (old.taste_profile_id,old.feedback_id,old.book_id,old.relation,old.weight)
      is not distinct from (new.taste_profile_id,new.feedback_id,new.book_id,new.relation,new.weight) then return null; end if;
  for t in select * from public.taste_profile where id in (
    case when tg_op<>'INSERT' then old.taste_profile_id end,case when tg_op<>'DELETE' then new.taste_profile_id end)
    order by id
  loop
    perform private.queue_recommendation_changes(t.user_id,'{}',array['taste:'||t.id],
      private.recommendation_topics(regexp_split_to_array(t.dimension,' / ')),'taste_evidence_changed',true,false,false);
  end loop;
  return null;
end $$;

create trigger recommendation_taste_link_change after insert or update or delete on public.taste_evidence
  for each row execute function private.recommendation_taste_link_changed();

create function private.recommendation_context_changed() returns trigger
language plpgsql security definer set search_path='' as $$
begin
  perform private.queue_recommendation_changes(new.user_id,'{}',
    array_remove(array['context:'||new.supersedes_id,'context:'||new.id],null),
    private.recommendation_topics(array[new.topic_key]),new.kind||'_changed',false,true,new.stance<>'withdraw');
  return null;
end $$;

create trigger recommendation_context_change after insert on public.librarian_context_evidence
  for each row execute function private.recommendation_context_changed();

create function private.recommendation_intent_changed() returns trigger
language plpgsql security definer set search_path='' as $$
declare i public.next_read_intents;
begin
  if tg_op='UPDATE' and old.state is not distinct from new.state then return null; end if;
  i:=case when tg_op='DELETE' then old else new end;
  perform private.queue_recommendation_changes(i.user_id,i.desired_book_ids||i.deferred_book_ids,
    array['intent:'||i.id],'{}','named_intent_changed',false,true,false);
  return null;
end $$;

create trigger recommendation_intent_change after insert or update of state or delete on public.next_read_intents
  for each row execute function private.recommendation_intent_changed();

create function private.recommendation_availability_changed() returns trigger
language plpgsql security definer set search_path='' as $$
declare l public.library_entries;
begin
  if tg_op='UPDATE' and (old.ownership_status,old.expected_available_on,old.overall_status='Not Interested')
      is not distinct from (new.ownership_status,new.expected_available_on,new.overall_status='Not Interested') then return null; end if;
  l:=case when tg_op='DELETE' then old else new end;
  if l.user_id is not null then
    perform private.queue_recommendation_changes(l.user_id,array[l.book_id],'{}','{}','availability_changed',false,true,false);
  end if;
  return null;
end $$;

create trigger recommendation_availability_change
  after insert or update of ownership_status,expected_available_on,overall_status or delete on public.library_entries
  for each row execute function private.recommendation_availability_changed();

create function private.recommendation_book_facts(b public.books) returns jsonb
language sql immutable set search_path='' as $$
  select jsonb_build_object('book_id',b.id,'title',b.title,'fiction_nonfiction',b.fiction_nonfiction,
    'primary_genre',b.primary_genre,
    'synopsis',private.recommendation_words(b.synopsis),'topics',private.recommendation_topics(b.themes_tags));
$$;

create function private.recommendation_book_changed() returns trigger
language plpgsql security definer set search_path='' as $$
declare u uuid;
begin
  if (private.recommendation_book_facts(old)-'title')=(private.recommendation_book_facts(new)-'title') then return null; end if;
  for u in select distinct user_id from public.recommendations where book_id=new.id and user_id is not null order by 1 loop
    perform private.queue_recommendation_changes(u,array[new.id],'{}','{}','book_facts_changed',true,true,false);
  end loop;
  return null;
end $$;

create trigger recommendation_book_change after update of fiction_nonfiction,primary_genre,synopsis,themes_tags on public.books
  for each row execute function private.recommendation_book_changed();

create function private.recommendation_row_changed() returns trigger
language plpgsql security definer set search_path='' as $$
begin
  if new.user_id is null then return null; end if;
  if tg_op='INSERT' then
    if new.match_score_10 is not null or new.why_recommended is not null then
      perform private.recommendation_baseline(new,'legacy_insert');
    end if;
    perform private.queue_recommendation_changes(new.user_id,array[new.book_id],'{}','{}','new_recommendation',true,true,false);
  elsif new.recommendation_status='Dismissed' then
    update private.recommendation_work set pending_since=null,lease_token=null,lease_until=null,
      claim_fingerprint=null,version=version+1,reasons='{}',topics='{}',compatibility=false,relevance=false,review_at=null
      where recommendation_id=new.id and (pending_since is not null or review_at is not null);
  elsif old.recommendation_status='Dismissed' or old.key_themes is distinct from new.key_themes then
    perform private.queue_recommendation_changes(new.user_id,array[new.book_id],'{}','{}','recommendation_changed',true,true,false);
  end if;
  return null;
end $$;

create trigger recommendation_row_change after insert or update of recommendation_status,key_themes on public.recommendations
  for each row execute function private.recommendation_row_changed();


-- Snapshots use content revisions for material equality. The source clock is
-- retained for attribution and for the Phase 3A source-revision contract.
create function private.recommendation_inputs(w private.recommendation_work,as_of timestamptz) returns jsonb
language sql stable set search_path='' set timezone='UTC' as $$
with candidate as materialized (
  select r.book_id,private.recommendation_book_facts(b) book_facts,
    private.recommendation_candidate_topics(b,r,a)||w.topics labels,
    jsonb_build_object('ownership',l.ownership_status,'available_on',l.expected_available_on,
      'in_library',l.id is not null,'opted_out',coalesce(l.overall_status='Not Interested',false)) availability,
    jsonb_build_object('id',a.id,'score',a.compatibility_score,'confidence',a.compatibility_confidence,
      'reason',a.compatibility_reason,'relevance_score',a.relevance_score,'relevance_reason',a.relevance_reason,
      'assessed_at',a.assessed_at,'publisher',a.publisher,'themes',a.themes) previous
  from public.recommendations r join public.books b on b.id=r.book_id
  left join public.library_entries l on l.user_id=w.user_id and l.book_id=r.book_id
  left join lateral (select * from public.recommendation_assessments a where a.recommendation_id=r.id
    order by work_version desc limit 1) a on true
  where r.id=w.recommendation_id and r.user_id=w.user_id and r.recommendation_status is distinct from 'Dismissed'
), taste as materialized (
  select t.id,'taste:'||t.id ref,t.updated_at source_revision,
    private.recommendation_taste_content(t) content,
    coalesce((select jsonb_agg(to_jsonb(x) order by x.id) from (
      select x.id,x.feedback_id,x.book_id,x.relation,x.weight,
        private.recommendation_hash(private.recommendation_feedback_content(f)) feedback_revision
      from public.taste_evidence x left join public.reading_feedback f on f.id=x.feedback_id and f.user_id=w.user_id
      where x.taste_profile_id=t.id order by (x.relation='contradicts') desc,x.id limit 8) x),'[]') links
  from public.taste_profile t cross join candidate c
  where w.compatibility and t.user_id=w.user_id
    and ('taste:'||t.id=any(w.dependency_refs) or c.labels && private.recommendation_topics(regexp_split_to_array(t.dimension,' / ')))
  order by ('taste:'||t.id=any(w.dependency_refs)) desc,(t.direction in ('Negative','Mixed')) desc nulls last,t.id
  limit 8
), feedback_matching as (
  select f.id,'feedback:'||f.id ref,f.updated_at source_revision,private.recommendation_feedback_content(f) content,
    f.book_id=c.book_id direct,'feedback:'||f.id=any(w.dependency_refs) linked,
    f.evidence_strength,f.sentiment,f.created_at
  from public.reading_feedback f cross join candidate c
  where w.compatibility and f.user_id=w.user_id
    and (f.book_id=c.book_id or 'feedback:'||f.id=any(w.dependency_refs)
      or exists(select 1 from taste t cross join lateral jsonb_array_elements(t.links) link
        where link->>'feedback_id'=f.id::text)
      or (f.generalisable and coalesce(f.evidence_strength,'Moderate')<>'Weak'
        and c.labels && private.recommendation_topics(regexp_split_to_array(f.aspect,' / '))))
), feedback as (
  select * from (
    select distinct on (content) * from feedback_matching order by content,linked desc,created_at,id
  ) f order by linked desc,direct desc,(sentiment in ('Negative','Mixed')) desc nulls last,created_at desc,id limit 10
), sessions as (
  select 'session:'||s.id ref,s.updated_at source_revision,
    jsonb_build_object('book_id',s.book_id,'title',b.title,'session_id',s.id,'session_type',s.session_type,
      'status',s.status,'rating_5',s.user_rating_5,'review',left(private.recommendation_words(s.review),1200),
      'dnf_notes',case when s.status='DNF' then left(private.recommendation_words(s.notes),1200) end,
      'completed_at',s.completed_at,'assessment_id',rr.assessment_id,'attribution',rr.attribution) content
  from public.reading_sessions s join public.books b on b.id=s.book_id cross join candidate c
  left join public.recommendation_readings rr on rr.recommendation_id=w.recommendation_id and rr.session_id=s.id
  where w.compatibility and s.user_id=w.user_id and s.status in ('Completed','DNF')
    and (s.book_id=c.book_id or 'session:'||s.id=any(w.dependency_refs)
      or c.labels && private.recommendation_topics(b.themes_tags||array[b.primary_genre]))
  order by ('session:'||s.id=any(w.dependency_refs)) desc,(s.book_id=c.book_id) desc,
    coalesce(s.completed_at,s.started_at,s.created_at) desc,s.id limit 6
), usable_context as materialized (
  select e.*,least(e.expires_at,case when e.kind='thematic_interest' and e.basis='inferred'
      then e.established_at+interval '2160 hours' end) valid_until
  from public.librarian_context_evidence e
  where w.relevance and e.user_id=w.user_id and e.stance<>'withdraw'
    and (e.expires_at is null or e.expires_at>as_of)
    and not exists(select 1 from public.librarian_context_evidence s where s.user_id=w.user_id and s.supersedes_id=e.id)
    and (e.source_kind<>'reading_feedback' or exists(select 1 from public.reading_feedback f
      where f.user_id=w.user_id and f.id::text=e.source_ref and f.updated_at=e.source_revision))
    and (e.source_kind<>'next_read_intent' or exists(select 1 from public.next_read_intents i
      where i.user_id=w.user_id and i.id::text=e.source_ref and i.created_at=e.source_revision))
), context as (
  select 'context:'||e.id ref,e.recorded_at source_revision,e.source_kind,e.source_ref,e.valid_until,
    jsonb_build_object('kind',e.kind,'topic',e.topic_key,'stance',e.stance,'basis',e.basis,'summary',e.summary,
      'confidence',e.confidence,'strength',e.evidence_strength,'source_kind',e.source_kind,
      'source_ref',e.source_ref,'source_revision',e.source_revision,
      'established_at',e.established_at,'valid_until',e.valid_until,
      'opposed_explicit_refs',array(select 'context:'||x.id from usable_context x
        where x.basis='explicit' and x.kind=e.kind and x.topic_key=e.topic_key and x.stance<>e.stance
        order by x.id limit 9)) content
  from usable_context e cross join candidate c
  where (e.valid_until is null or e.valid_until>as_of)
    and (private.recommendation_topics(array[e.topic_key]) && c.labels or 'context:'||e.id=any(w.dependency_refs))
    and (e.basis='explicit' or not exists(select 1 from usable_context x
      where x.basis='explicit' and x.kind=e.kind and x.topic_key=e.topic_key and x.stance<>e.stance))
  order by (e.basis='explicit') desc,e.established_at desc,e.id limit 8
), intent as (
  select 'intent:'||i.id ref,i.created_at source_revision,
    jsonb_build_object('desired',c.book_id=any(i.desired_book_ids),'deferred',c.book_id=any(i.deferred_book_ids),
      'context',left(private.recommendation_words(i.context),500),'confidence',i.confidence) content
  from public.next_read_intents i cross join candidate c
  where w.relevance and i.user_id=w.user_id and i.state='active'
    and (c.book_id=any(i.desired_book_ids) or c.book_id=any(i.deferred_book_ids))
), evidence as (
  select ref,source_revision,'compatibility' scope,
    content||jsonb_build_object('links',links) content from taste
  union all select ref,source_revision,'compatibility',content from feedback
  union all select ref,source_revision,'compatibility',content from sessions
  union all select ref,source_revision,'relevance',content from context
  union all select ref,source_revision,'relevance',content from intent
), gathered as (
  select coalesce(jsonb_agg(jsonb_build_object('ref',ref,'revision',private.recommendation_hash(content),
    'source_revision',source_revision,'scope',scope,'content',content) order by ref),'[]') evidence,
    coalesce(jsonb_agg(jsonb_build_array(ref,private.recommendation_hash(content)) order by ref)
      filter(where scope='compatibility'),'[]') compatibility,
    coalesce(jsonb_agg(jsonb_build_array(ref,private.recommendation_hash(content)) order by ref)
      filter(where scope='relevance'),'[]') relevance
  from evidence
)
select jsonb_build_object('book',book_facts,'availability',availability,'previous',previous,
  'evidence',evidence,'review_at',(select min(valid_until) from context),
  'compatibility_fingerprint',case when w.compatibility then private.recommendation_hash(jsonb_build_array(book_facts-'title',compatibility)) end,
  'relevance_fingerprint',case when w.relevance then private.recommendation_hash(jsonb_build_array(book_facts-'title',availability,relevance)) end)
from candidate cross join gathered;
$$;

create function private.recommendation_connector_check(p_owner uuid) returns void
language plpgsql stable set search_path='' as $$
begin
  if p_owner is distinct from private.up_next_connector_owner() then
    raise exception 'Reading Room owner mismatch' using errcode='42501';
  end if;
end $$;

create function private.recommendation_work_status(p_owner uuid) returns jsonb
language plpgsql stable set search_path='' as $$
begin
  perform private.recommendation_connector_check(p_owner);
  return (select jsonb_build_object(
    'ready',count(*) filter(where (w.pending_since is not null and w.available_at<=statement_timestamp()
      and coalesce(w.lease_until,'-infinity')<=statement_timestamp())
      or (w.pending_since is null and w.review_at<=statement_timestamp())),
    'pending',count(*) filter(where w.pending_since is not null),
    'leased',count(*) filter(where w.lease_until>statement_timestamp()),
    'oldest_pending_at',min(w.pending_since),'retries',coalesce(sum(w.retries),0),
    'stale_publications',coalesce(sum(w.stale_publications),0))
  from private.recommendation_work w join public.recommendations r on r.id=w.recommendation_id
  where w.user_id=p_owner and r.recommendation_status is distinct from 'Dismissed');
end $$;

create function private.claim_recommendation_work(p_owner uuid,p_limit integer default 8) returns jsonb
language plpgsql set search_path='' as $$
declare
  w private.recommendation_work;
  current_assessment public.recommendation_assessments;
  inputs jsonb;
  material text;
  token uuid;
  cutoff timestamptz;
  moment timestamptz:=clock_timestamp();
  items jsonb:='[]';
  all_evidence jsonb:='[]';
  fit boolean;
  timely boolean;
begin
  perform private.recommendation_connector_check(p_owner);
  if p_limit is null or p_limit not between 1 and 12 then raise exception 'Claim limit must be 1–12' using errcode='22023'; end if;
  for w in
    select job.* from private.recommendation_work job
    join public.recommendations r on r.id=job.recommendation_id and r.user_id=job.user_id
    left join public.library_entries l on l.user_id=r.user_id and l.book_id=r.book_id
    where job.user_id=p_owner and r.recommendation_status is distinct from 'Dismissed'
      and ((job.pending_since is not null and job.available_at<=moment and coalesce(job.lease_until,'-infinity')<=moment)
        or (job.pending_since is null and job.review_at<=moment))
    order by case
      when exists(select 1 from public.next_read_intents i where i.user_id=p_owner and i.state='active'
        and r.book_id=any(i.desired_book_ids) and not r.book_id=any(i.deferred_book_ids)) then 0
      when r.user_interest in ('Very High','High') or r.is_active and l.id is null
        or l.overall_status in ('Owned - Unread','Paused') and l.ownership_status in ('Owned','Borrowed') then 1
      when l.ownership_status='On Order' or cardinality(job.dependency_refs)>0 then 2 else 3 end,
      coalesce(job.pending_since,job.review_at),r.display_rank,job.recommendation_id
    limit p_limit for update of job skip locked
  loop
    if w.pending_since is null then
      w.version:=w.version+1;
      w.pending_since:=moment;
      w.relevance:=true;
      w.reasons:=array['context_review_due'];
    end if;

    select * into current_assessment from public.recommendation_assessments
      where recommendation_id=w.recommendation_id order by work_version desc limit 1;
    inputs:=private.recommendation_inputs(w,clock_timestamp());
    if inputs is null then continue; end if;

    fit:=w.compatibility and (inputs->>'compatibility_fingerprint') is distinct from current_assessment.compatibility_fingerprint;
    timely:=w.relevance and (inputs->>'relevance_fingerprint') is distinct from current_assessment.relevance_fingerprint;
    if not fit and not timely then
      update private.recommendation_work set version=w.version,pending_since=null,compatibility=false,relevance=false,
        reasons='{}',topics='{}',lease_token=null,lease_until=null,claim_fingerprint=null,attempts=0,
        review_at=case when w.relevance then current_assessment.relevance_valid_until else w.review_at end
      where recommendation_id=w.recommendation_id;
      continue;
    end if;
    if (fit,timely) is distinct from (w.compatibility,w.relevance) then
      w.compatibility:=fit;
      w.relevance:=timely;
      inputs:=private.recommendation_inputs(w,clock_timestamp());
    end if;

    material:=private.recommendation_hash(jsonb_build_array(inputs->'compatibility_fingerprint',inputs->'relevance_fingerprint'));
    token:=gen_random_uuid();
    cutoff:=clock_timestamp()+interval '15 minutes';
    update private.recommendation_work set version=w.version,pending_since=w.pending_since,compatibility=fit,relevance=timely,
      reasons=w.reasons,lease_token=token,lease_until=cutoff,claim_fingerprint=material,
      attempts=w.attempts+1,retries=w.retries+case when w.lease_token is not null then 1 else 0 end
    where recommendation_id=w.recommendation_id;
    items:=items||jsonb_build_array((inputs-'evidence')||jsonb_build_object(
      'recommendation_id',w.recommendation_id,'version',w.version,'lease_token',token,'lease_until',cutoff,
      'input_fingerprint',material,'compatibility',fit,'relevance',timely,'reasons',w.reasons,
      'evidence_refs',(select coalesce(jsonb_agg(e->>'ref'),'[]') from jsonb_array_elements(inputs->'evidence') e),
      'evidence_revisions',(select coalesce(jsonb_object_agg(e->>'ref',e->>'revision'),'{}')
        from jsonb_array_elements(inputs->'evidence') e)));
    all_evidence:=all_evidence||(inputs->'evidence');
  end loop;
  return jsonb_build_object('contract','recommendation-v1','owner_id',p_owner,'items',items,
    'evidence',(select coalesce(jsonb_agg(item order by item->>'ref'),'[]')
      from (select distinct item from jsonb_array_elements(all_evidence) item) deduped));
end $$;


create function private.recommendation_output(part jsonb,scope text,inputs jsonb) returns jsonb
language plpgsql immutable set search_path='' as $$
declare score numeric; cited jsonb;
begin
  if coalesce(jsonb_typeof(part),'')<>'object'
    or part - (case when scope='compatibility' then array['score','confidence','reason','evidence_refs']
         else array['score','reason','evidence_refs'] end) <> '{}'::jsonb
    or coalesce(jsonb_typeof(part->'score'),'') not in ('number','null')
    or coalesce(jsonb_typeof(part->'reason'),'') not in ('string','null')
    or coalesce(jsonb_typeof(part->'evidence_refs'),'')<>'array'
    or (scope='compatibility' and coalesce(jsonb_typeof(part->'confidence'),'') not in ('string','null')) then
    raise exception 'Invalid % assessment fields',scope using errcode='22023';
  end if;
  score:=(part->>'score')::numeric;
  if score not between 0 and 10 or scale(score)>1
    or length(part->>'reason')>1000 or (score is not null and private.recommendation_words(part->>'reason') is null)
    or (scope='compatibility' and (part->>'confidence' not in ('Low','Medium','High')
      or score is not null and part->>'confidence' is null))
    or jsonb_array_length(part->'evidence_refs')>12 then
    raise exception 'Invalid % score, confidence, reason or evidence size',scope using errcode='22023';
  end if;
  select coalesce(jsonb_agg(e order by e->>'ref'),'[]') into cited
    from jsonb_array_elements(inputs->'evidence') e where e->>'scope'=scope
      and part->'evidence_refs' ? (e->>'ref');
  if jsonb_array_length(cited)<>jsonb_array_length(part->'evidence_refs') then
    raise exception 'Evidence must be unique and present in the claimed % inputs',scope using errcode='22023';
  end if;
  if scope='relevance' and score is not null and cited='[]'::jsonb
    and coalesce(inputs->'availability'->>'ownership','Not Owned') not in ('Owned','Borrowed','On Order') then
    raise exception 'A relevance score requires current context, named intent or availability evidence' using errcode='22023';
  end if;
  if scope='relevance' and score>5 and (
      exists(select 1 from jsonb_array_elements(inputs->'evidence') x
        where x->>'ref' like 'intent:%' and (x->'content'->>'deferred')::boolean)
      or exists(select 1 from jsonb_array_elements(cited) x
        cross join lateral jsonb_array_elements_text(x->'content'->'opposed_explicit_refs') opposite
        where not (part->'evidence_refs' ? opposite))) then
    raise exception 'Address opposing explicit context or leave current relevance uncertain' using errcode='22023';
  end if;
  return jsonb_build_object('cited',cited,'book',inputs->'book') ||
    case when scope='relevance' then jsonb_build_object('availability',inputs->'availability') else '{}'::jsonb end;
end $$;

create function private.publish_recommendation_assessment(p_owner uuid,p_recommendation_id uuid,p_request_key text,
  p_version bigint,p_lease_token uuid,p_input_fingerprint text,p_assessment jsonb) returns jsonb
language plpgsql set search_path='' set timezone='UTC' as $$
declare
  w private.recommendation_work;
  a public.recommendation_assessments;
  previous public.recommendation_assessments;
  inputs jsonb;
  fit jsonb;
  timely jsonb;
  audit_evidence jsonb;
  citations jsonb;
  themes text[];
  review_time timestamptz;
  request_hash text;
  moment timestamptz;
begin
  perform private.recommendation_connector_check(p_owner);
  if p_request_key is null or p_request_key !~ '^[A-Za-z0-9_.:-]{8,160}$'
    or p_recommendation_id is null or p_version is null or p_lease_token is null or p_input_fingerprint is null
    or coalesce(jsonb_typeof(p_assessment),'')<>'object' or pg_column_size(p_assessment)>16000 then
    raise exception 'Invalid recommendation publication envelope' using errcode='22023';
  end if;
  request_hash:=private.recommendation_hash(jsonb_build_array(p_recommendation_id,p_version,p_lease_token,p_input_fingerprint,p_assessment));
  perform pg_advisory_xact_lock(hashtextextended('recommendation-publication:'||p_owner||':'||p_request_key,0));
  select * into a from public.recommendation_assessments where user_id=p_owner and request_key=p_request_key;
  if found then
    if a.request_fingerprint<>request_hash then raise exception 'Publication request key already used' using errcode='22023'; end if;
    return jsonb_build_object('status','duplicate','assessment_id',a.id);
  end if;

  select * into w from private.recommendation_work where recommendation_id=p_recommendation_id and user_id=p_owner for update;
  if not found then return jsonb_build_object('status','stale','reason','missing_work'); end if;
  if w.version<>p_version or w.lease_token is distinct from p_lease_token
    or w.claim_fingerprint is distinct from p_input_fingerprint or w.lease_until<=clock_timestamp() then
    update private.recommendation_work set stale_publications=stale_publications+1 where recommendation_id=p_recommendation_id;
    return jsonb_build_object('status','stale','reason','lease_or_version_changed');
  end if;
  inputs:=private.recommendation_inputs(w,clock_timestamp());
  if inputs is null or p_input_fingerprint<>private.recommendation_hash(
    jsonb_build_array(inputs->'compatibility_fingerprint',inputs->'relevance_fingerprint')) then
    update private.recommendation_work set version=version+1,stale_publications=stale_publications+1,
      lease_token=null,lease_until=null,claim_fingerprint=null,attempts=0,available_at=clock_timestamp()
      where recommendation_id=p_recommendation_id;
    return jsonb_build_object('status','stale','reason','material_inputs_changed');
  end if;

  if p_assessment-array['compatibility','relevance','themes']<>'{}'::jsonb
    or w.compatibility<>(p_assessment ? 'compatibility') or w.relevance<>(p_assessment ? 'relevance')
    or coalesce(jsonb_typeof(p_assessment->'themes'),'')<>'array'
    or jsonb_array_length(p_assessment->'themes')>8
    or exists(select 1 from jsonb_array_elements(p_assessment->'themes') x
      where jsonb_typeof(x)<>'string' or length(x#>>'{}')>100 or private.recommendation_words(x#>>'{}') is null) then
    raise exception 'Assessment must match the claimed axes and include up to eight themes' using errcode='22023';
  end if;

  select * into previous from public.recommendation_assessments where recommendation_id=p_recommendation_id
    order by work_version desc limit 1;
  fit:=p_assessment->'compatibility';
  timely:=p_assessment->'relevance';
  themes:=array(select distinct private.recommendation_words(x) from jsonb_array_elements_text(p_assessment->'themes') x order by 1);
  audit_evidence:=jsonb_build_object(
    'compatibility',case when w.compatibility then private.recommendation_output(fit,'compatibility',inputs)
      else previous.evidence->'compatibility' end,
    'relevance',case when w.relevance then private.recommendation_output(timely,'relevance',inputs)
      else previous.evidence->'relevance' end);
  citations:=coalesce(nullif(audit_evidence->'compatibility'->'cited','null'),'[]') ||
    coalesce(nullif(audit_evidence->'relevance'->'cited','null'),'[]');
  select min((x->'content'->>'valid_until')::timestamptz) into review_time
    from jsonb_array_elements(citations) x where x->>'scope'='relevance';
  moment:=clock_timestamp();
  if moment>=w.lease_until or (w.relevance and moment>=least(review_time,(inputs->>'review_at')::timestamptz)) then
    update private.recommendation_work set stale_publications=stale_publications+1,
      lease_token=null,lease_until=null,claim_fingerprint=null,available_at=moment
      where recommendation_id=p_recommendation_id;
    return jsonb_build_object('status','stale','reason','publication_window_ended');
  end if;

  insert into public.recommendation_assessments (recommendation_id,user_id,work_version,request_key,request_fingerprint,
    publisher,compatibility_score,compatibility_confidence,compatibility_reason,relevance_score,relevance_reason,
    relevance_valid_until,themes,evidence,reasons,input_fingerprint,compatibility_fingerprint,relevance_fingerprint,
    assessed_at,recorded_at)
  values(p_recommendation_id,p_owner,p_version,p_request_key,request_hash,'chatgpt_supabase_connector',
    case when w.compatibility then (fit->>'score')::numeric else previous.compatibility_score end,
    case when w.compatibility then fit->>'confidence' else previous.compatibility_confidence end,
    case when w.compatibility then fit->>'reason' else previous.compatibility_reason end,
    case when w.relevance then (timely->>'score')::numeric else previous.relevance_score end,
    case when w.relevance then timely->>'reason' else previous.relevance_reason end,
    review_time,themes,audit_evidence,w.reasons,p_input_fingerprint,
    coalesce(inputs->>'compatibility_fingerprint',previous.compatibility_fingerprint),
    coalesce(inputs->>'relevance_fingerprint',previous.relevance_fingerprint),moment,moment)
  returning * into a;

  update private.recommendation_work set pending_since=null,reasons='{}',topics='{}',compatibility=false,relevance=false,
    lease_token=null,lease_until=null,claim_fingerprint=null,attempts=0,review_at=review_time,
    dependency_refs=array(
      select distinct ref from (select x->>'ref' ref from jsonb_array_elements(citations) x
        union all select 'context-source:'||(x->'content'->>'source_ref') from jsonb_array_elements(citations) x
        where x->'content'->>'source_kind'='reading_feedback') refs order by ref)
    where recommendation_id=p_recommendation_id;
  return jsonb_build_object('status','published','assessment_id',a.id);
end $$;

create function private.retry_recommendation_work(p_owner uuid,p_id uuid,p_version bigint,p_lease_token uuid)
returns boolean language plpgsql set search_path='' as $$
begin
  perform private.recommendation_connector_check(p_owner);
  update private.recommendation_work w set
    available_at=clock_timestamp()+make_interval(secs=>least(3600,30*(1 << least(w.attempts,7)))),
    retries=w.retries+1,lease_until=null,lease_token=null,claim_fingerprint=null
  where w.recommendation_id=p_id and w.user_id=p_owner and w.version=p_version
    and w.lease_token=p_lease_token and w.lease_until>clock_timestamp();
  return found;
end $$;

create table private.recommendation_connector_receipts (
  user_id uuid not null references auth.users(id) on delete cascade,
  operation text not null,
  request_key text not null,
  fingerprint text not null,
  result_id uuid not null,
  primary key(user_id,operation,request_key)
);

create function private.create_librarian_recommendation(p_owner uuid,p_request_key text,p_book_id uuid)
returns uuid language plpgsql set search_path='' as $$
declare receipt private.recommendation_connector_receipts; rid uuid; hash text;
begin
  perform private.recommendation_connector_check(p_owner);
  if p_request_key is null or p_request_key !~ '^[A-Za-z0-9_.:-]{8,160}$' or p_book_id is null then
    raise exception 'Invalid recommendation request' using errcode='22023';
  end if;
  hash:=private.recommendation_hash(to_jsonb(p_book_id));
  perform pg_advisory_xact_lock(hashtextextended('recommendation-create:'||p_owner||':'||p_request_key,0));
  select * into receipt from private.recommendation_connector_receipts where user_id=p_owner
    and operation='create' and request_key=p_request_key;
  if found then
    if receipt.fingerprint<>hash then raise exception 'Creation request key already used' using errcode='22023'; end if;
    return receipt.result_id;
  end if;
  perform pg_advisory_xact_lock(hashtextextended('recommendation-book:'||p_owner||':'||p_book_id,0));
  select id into rid from public.recommendations where user_id=p_owner and book_id=p_book_id
    order by is_active desc,created_at desc,id limit 1;
  if not found then
    insert into public.recommendations(user_id,book_id,recommended_by,date_recommended,recommendation_status,is_active)
    values(p_owner,p_book_id,'ChatGPT Phase 3C',current_date,'New',true) returning id into rid;
  end if;
  insert into private.recommendation_connector_receipts values(p_owner,'create',p_request_key,hash,rid);
  return rid;
end $$;

create function private.request_recommendation_review(p_owner uuid,p_id uuid,p_compatibility boolean,
  p_relevance boolean,p_topics text[] default '{}') returns boolean language plpgsql set search_path='' as $$
declare labels text[];
begin
  perform private.recommendation_connector_check(p_owner);
  if p_compatibility is null or p_relevance is null or not (p_compatibility or p_relevance)
    or p_topics is null or cardinality(p_topics)>8 or exists(select 1 from unnest(p_topics) x where x is null or length(x)>100) then
    raise exception 'Invalid review axes or topics' using errcode='22023';
  end if;
  if not exists(select 1 from public.recommendations where id=p_id and user_id=p_owner
      and recommendation_status is distinct from 'Dismissed') then return false; end if;
  labels:=private.recommendation_topics(p_topics);
  insert into private.recommendation_work as w(recommendation_id,user_id,compatibility,relevance,reasons,topics,pending_since)
  values(p_id,p_owner,p_compatibility,p_relevance,array['requested_review'],labels,clock_timestamp())
  on conflict(recommendation_id) do update set version=w.version+1,compatibility=w.compatibility or excluded.compatibility,
    relevance=w.relevance or excluded.relevance,topics=array(select distinct x from unnest(w.topics||labels) x order by x limit 48),
    reasons=array(select distinct x from unnest(w.reasons||excluded.reasons) x order by x),
    pending_since=coalesce(w.pending_since,excluded.pending_since),available_at=excluded.available_at,
    lease_token=null,lease_until=null,claim_fingerprint=null,attempts=0
  where w.pending_since is null or not w.topics @> labels or p_compatibility and not w.compatibility
    or p_relevance and not w.relevance;
  return found;
end $$;

-- Feedback stays in the canonical feedback table. Its receipt allows a safe
-- conversational retry even after a later correction to the same row.
create function private.save_recommendation_feedback(p_owner uuid,p_request_key text,p_book_id uuid,
  p_session_id uuid,p_feedback jsonb,p_feedback_id uuid default null,p_expected_revision timestamptz default null)
returns jsonb language plpgsql set search_path='' set timezone='UTC' as $$
declare receipt private.recommendation_connector_receipts; f public.reading_feedback; hash text;
begin
  perform private.recommendation_connector_check(p_owner);
  if p_request_key is null or p_request_key !~ '^[A-Za-z0-9_.:-]{8,160}$' or p_book_id is null or p_session_id is null
    or (p_feedback_id is null)<>(p_expected_revision is null) or coalesce(jsonb_typeof(p_feedback),'')<>'object'
    or p_feedback-array['reader_words','stage','aspect','sentiment','interpretation','strength','confidence','generalisable']<>'{}'::jsonb
    or coalesce(jsonb_typeof(p_feedback->'reader_words'),'')<>'string'
    or private.recommendation_words(p_feedback->>'reader_words') is null or length(p_feedback->>'reader_words')>4000
    or length(p_feedback->>'interpretation')>1200 or length(p_feedback->>'aspect')>100
    or exists(select 1 from jsonb_each(p_feedback) x where
      jsonb_typeof(x.value) not in ('null',case when x.key='generalisable' then 'boolean' else 'string' end)) then
    raise exception 'Invalid recommendation feedback' using errcode='22023';
  end if;
  hash:=private.recommendation_hash(jsonb_build_array(p_book_id,p_session_id,p_feedback,p_feedback_id,p_expected_revision));
  perform pg_advisory_xact_lock(hashtextextended('recommendation-feedback:'||p_owner||':'||p_request_key,0));
  select * into receipt from private.recommendation_connector_receipts where user_id=p_owner
    and operation='feedback' and request_key=p_request_key;
  if found then
    if receipt.fingerprint<>hash then raise exception 'Feedback request key already used' using errcode='22023'; end if;
    return jsonb_build_object('status','duplicate','feedback_id',receipt.result_id);
  end if;
  if not exists(select 1 from public.reading_sessions where id=p_session_id and user_id=p_owner and book_id=p_book_id
      and status in ('Reading','Paused','Completed','DNF')) then
    raise exception 'Session does not match owner and book' using errcode='22023';
  end if;
  if p_feedback_id is null then
    perform pg_advisory_xact_lock(hashtextextended('recommendation-feedback-session:'||p_session_id,0));
    select * into f from public.reading_feedback where user_id=p_owner and book_id=p_book_id and session_id=p_session_id
      and (private.recommendation_words(user_feedback),reading_stage,private.recommendation_words(aspect),sentiment,
        private.recommendation_words(preference_interpretation),evidence_strength,confidence,generalisable)
      is not distinct from
      (private.recommendation_words(p_feedback->>'reader_words'),p_feedback->>'stage',private.recommendation_words(p_feedback->>'aspect'),
        p_feedback->>'sentiment',private.recommendation_words(p_feedback->>'interpretation'),p_feedback->>'strength',
        p_feedback->>'confidence',(p_feedback->>'generalisable')::boolean)
      order by created_at,id limit 1;
    if not found then
      insert into public.reading_feedback(user_id,book_id,session_id,user_feedback,reading_stage,aspect,sentiment,
        preference_interpretation,evidence_strength,confidence,generalisable,added_by)
      values(p_owner,p_book_id,p_session_id,p_feedback->>'reader_words',p_feedback->>'stage',p_feedback->>'aspect',
        p_feedback->>'sentiment',p_feedback->>'interpretation',p_feedback->>'strength',p_feedback->>'confidence',
        (p_feedback->>'generalisable')::boolean,'chatgpt') returning * into f;
    end if;
  else
    update public.reading_feedback set user_feedback=p_feedback->>'reader_words',reading_stage=p_feedback->>'stage',
      aspect=p_feedback->>'aspect',sentiment=p_feedback->>'sentiment',preference_interpretation=p_feedback->>'interpretation',
      evidence_strength=p_feedback->>'strength',confidence=p_feedback->>'confidence',
      generalisable=(p_feedback->>'generalisable')::boolean
    where id=p_feedback_id and user_id=p_owner and book_id=p_book_id and session_id=p_session_id
      and updated_at=p_expected_revision returning * into f;
    if not found then return jsonb_build_object('status','stale','reason','feedback_revision_changed'); end if;
  end if;
  insert into private.recommendation_connector_receipts values(p_owner,'feedback',p_request_key,hash,f.id);
  return jsonb_build_object('status','saved','feedback_id',f.id,'revision',f.updated_at);
end $$;

create function private.recommendation_history(p_owner uuid,p_id uuid,p_session_id uuid default null)
returns jsonb language plpgsql stable set search_path='' set timezone='UTC' as $$
begin
  perform private.recommendation_connector_check(p_owner);
  return (select jsonb_build_object('recommendation_id',r.id,'book_id',r.book_id,'status',r.recommendation_status,
    'baseline',(select to_jsonb(a)-'request_fingerprint' from public.recommendation_assessments a
      where a.recommendation_id=r.id order by a.work_version limit 1),
    'assessments',(select coalesce(jsonb_agg(to_jsonb(a)-'request_fingerprint' order by a.work_version desc),'[]') from
      (select * from public.recommendation_assessments where recommendation_id=r.id order by work_version desc limit 8) a),
    'readings',(select coalesce(jsonb_agg(reading order by rr.started_at desc nulls last,rr.session_id),'[]')
      from (select * from public.recommendation_readings rr where rr.recommendation_id=r.id
        and (p_session_id is null or rr.session_id=p_session_id)
        order by rr.started_at desc nulls last,rr.session_id limit 8) rr
      cross join lateral (select to_jsonb(rr)||jsonb_build_object(
        'assessment',(select to_jsonb(a)-array['request_fingerprint','evidence'] from public.recommendation_assessments a
          where a.id=rr.assessment_id),
        'outcomes',(select coalesce(jsonb_agg(to_jsonb(o) order by o.revision desc),'[]') from
          (select * from public.recommendation_outcomes o where o.recommendation_id=r.id and o.session_id=rr.session_id
            order by revision desc limit case when p_session_id is null then 1 else 8 end) o)) reading) history))
    from public.recommendations r where r.id=p_id and r.user_id=p_owner);
end $$;

create or replace view public.v_ai_recommendations with (security_invoker=true) as
select r.id recommendation_id,r.user_id,r.book_id id,r.date_recommended,r.recommendation_strength,
  (case when assessment.id is null then r.match_score_10 else assessment.compatibility_score end)::numeric(3,1) match_score_10,
  case when assessment.id is null then r.match_confidence else assessment.compatibility_confidence end match_confidence,
  r.priority,r.recommendation_status,
  case when assessment.id is null then r.why_recommended else assessment.compatibility_reason end why_recommended,
  r.key_themes,r.similar_to,r.frontend_featured,r.frontend_shelf,r.user_interest,r.display_rank,
  coalesce(assessment.assessed_at,r.last_evaluated_at) last_evaluated_at,
  b.title,b.subtitle,authors.names authors,b.original_publication_year,b.fiction_nonfiction,b.primary_genre,b.themes_tags,
  b.synopsis,coalesce(e.cover_url,b.cover_url_preferred) cover_url,e.page_count,e.id display_edition_id,e.isbn10,e.isbn13,
  e.publisher,e.publication_year edition_year,
  assessment.compatibility_score,assessment.compatibility_confidence,assessment.compatibility_reason,
  case when freshness.usable then assessment.relevance_score end current_relevance_score,
  case when freshness.usable then assessment.relevance_reason end current_relevance_reason,
  assessment.assessed_at,assessment.publisher assessment_provenance,assessment.id assessment_id,
  assessment.themes assessed_themes
from public.recommendations r
join public.books b on b.id=r.book_id
left join public.editions e on e.id=b.reference_edition_id
cross join lateral (
  select coalesce(string_agg(distinct a.name,', ' order by a.name) filter(where a.name is not null),'') names
  from public.book_authors ba join public.authors a on a.id=ba.author_id where ba.book_id=b.id
) authors
left join lateral (
  select * from public.recommendation_assessments a where a.recommendation_id=r.id and a.user_id=r.user_id
  order by a.work_version desc limit 1
) assessment on true
cross join lateral (
  select (assessment.relevance_valid_until is null or assessment.relevance_valid_until>statement_timestamp())
    and not exists(select 1 from jsonb_array_elements(assessment.evidence->'relevance'->'cited') cited
      where (cited->>'ref' like 'context:%' and not exists(
        select 1 from public.v_current_librarian_context current
        where current.user_id=r.user_id and 'context:'||current.id=cited->>'ref'
          and (current.source_kind<>'reading_feedback' or exists(select 1 from public.reading_feedback f
            where f.user_id=r.user_id and f.id::text=current.source_ref and f.updated_at=current.source_revision))))
      or (cited->>'ref' like 'intent:%' and not exists(select 1 from public.next_read_intents i
        where i.user_id=r.user_id and i.state='active' and 'intent:'||i.id=cited->>'ref'))) usable
) freshness
where r.user_id=(select auth.uid()) and r.is_active=true
  and coalesce(r.recommendation_status,'New') in ('New','Shortlisted')
  and (r.recommended_by is distinct from 'ChatGPT Phase 3C' or assessment.id is not null)
  and not exists(select 1 from public.library_entries l where l.book_id=r.book_id and l.user_id=r.user_id);

grant select on public.v_ai_recommendations to authenticated;

revoke all on private.recommendation_selections,private.recommendation_work,private.recommendation_connector_receipts
  from public,anon,authenticated,service_role;
do $$
declare routine record;
begin
  for routine in
    select p.oid::regprocedure signature from pg_catalog.pg_proc p join pg_catalog.pg_namespace n on n.oid=p.pronamespace
    where n.nspname='private' and (p.proname like 'recommendation\_%' or p.proname in (
      'capture_recommendation_outcome','queue_recommendation_changes','claim_recommendation_work',
      'publish_recommendation_assessment','retry_recommendation_work','create_librarian_recommendation',
      'request_recommendation_review','save_recommendation_feedback'))
  loop
    execute format('revoke execute on function %s from public,anon,authenticated,service_role',routine.signature);
  end loop;
end $$;


