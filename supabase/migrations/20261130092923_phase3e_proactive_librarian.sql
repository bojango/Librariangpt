-- Proactive inference stays outside the database. These rows carry canonical
-- signals and exclusive leases, and discovery receipts link to existing books.
create table private.librarian_discovery_work (
  user_id uuid not null references auth.users(id) on delete cascade,
  scope text not null,
  sources jsonb not null,
  version bigint not null default 1,
  available_at timestamptz not null,
  lease_token uuid,
  lease_until timestamptz,
  attempts integer not null default 0,
  completed_version bigint not null default 0,
  limitation text,
  primary key (user_id,scope)
);
alter table private.librarian_discovery_work enable row level security;
create index librarian_discovery_due on private.librarian_discovery_work(user_id,available_at,scope)
  where version>completed_version;

create table private.librarian_discovery_receipts (
  user_id uuid not null references auth.users(id) on delete cascade,
  scope text not null,
  version bigint not null,
  lease_token uuid not null,
  payload jsonb not null,
  result jsonb not null,
  recorded_at timestamptz not null default clock_timestamp(),
  primary key (user_id,scope,version)
);
alter table private.librarian_discovery_receipts enable row level security;

create table private.librarian_discovery_identifiers (
  scheme text not null check (scheme in ('isbn13','open_library_work')),
  identifier text not null,
  book_id uuid not null references public.books(id) on delete cascade,
  primary key(scheme,identifier)
);
alter table private.librarian_discovery_identifiers enable row level security;

create function private.queue_librarian_discovery(u uuid,p_scope text,ref text,revision text) returns void
language sql set search_path='' as $$
  insert into private.librarian_discovery_work as work(user_id,scope,sources,available_at)
  values(u,p_scope,jsonb_build_object(ref,revision),clock_timestamp()+interval '15 minutes')
  on conflict(user_id,scope) do update set
    sources=(select jsonb_object_agg(key,value) from (
      select key,value from jsonb_each(work.sources||excluded.sources)
      order by value desc,key limit 12
    ) recent),
    version=work.version+1,
    available_at=case when work.version=work.completed_version
      then greatest(excluded.available_at,work.available_at) else least(work.available_at,excluded.available_at) end,
    lease_token=null,lease_until=null,attempts=0,limitation=null
  where work.sources->ref is distinct from excluded.sources->ref;
$$;

create function private.discovery_feedback_qualifies(f public.reading_feedback) returns boolean
language sql immutable set search_path='' as $$
  select nullif(btrim(f.user_feedback),'') is not null and coalesce(
    (f.sentiment='Positive' and f.evidence_strength='Strong' and f.confidence in ('Medium','High'))
    or (f.generalisable and f.evidence_strength in ('Moderate','Strong') and f.confidence in ('Medium','High')),false);
$$;

-- Admit only explicitly selected, revision-matched feedback into previously
-- untouched book scopes. Migration and browser startup never call this.
create function private.seed_librarian_discovery(p_owner uuid,p_feedback jsonb) returns jsonb
language plpgsql set search_path='' set timezone='UTC' as $$
declare selected public.reading_feedback[]; inserted integer;
begin
  perform private.recommendation_connector_check(p_owner);
  if jsonb_typeof(p_feedback) is distinct from 'array' or octet_length(p_feedback::text)>1800
    or jsonb_array_length(p_feedback) not between 1 and 6 or exists(
      select 1 from jsonb_array_elements(p_feedback) x
      where jsonb_typeof(x) is distinct from 'object' or x-array['feedback_id','revision']<>'{}'
        or coalesce(x->>'feedback_id','') !~* '^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$'
        or coalesce(x->>'revision','') !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}[T ][0-9:.]+(Z|[+-][0-9]{2}(:?[0-9]{2})?)$'
    ) then raise exception 'Select one to six feedback UUIDs and exact revisions' using errcode='22023'; end if;
  if (select count(distinct (x->>'feedback_id')::uuid) from jsonb_array_elements(p_feedback) x)
      <>jsonb_array_length(p_feedback) then
    raise exception 'Duplicate feedback in activation selection' using errcode='22023';
  end if;
  -- The normal feedback trigger locks the source before it touches work too.
  select array_agg(src.feedback) into selected from (
    select f as feedback from jsonb_array_elements(p_feedback) x
    join public.reading_feedback f on f.id=(x->>'feedback_id')::uuid and f.user_id=p_owner
      and f.updated_at=(x->>'revision')::timestamptz
    where private.discovery_feedback_qualifies(f) order by f.id for share of f
  ) src;
  if coalesce(cardinality(selected),0)<>jsonb_array_length(p_feedback) then
    return jsonb_build_object('status','stale_or_ineligible','queued',0);
  end if;
  if (select count(distinct book_id) from unnest(selected))>3 then
    raise exception 'Select feedback about at most three books' using errcode='22023';
  end if;
  insert into private.librarian_discovery_work(user_id,scope,sources,available_at)
    select p_owner,'book:'||f.book_id,jsonb_object_agg('feedback:'||f.id,f.updated_at::text),
      clock_timestamp()+interval '15 minutes'
    from unnest(selected) f group by f.book_id order by f.book_id
    on conflict(user_id,scope) do nothing;
  get diagnostics inserted=row_count;
  return jsonb_build_object('status','ready','queued',inserted);
end $$;

create function private.signal_librarian_discovery() returns trigger
language plpgsql security definer set search_path='' as $$
declare f public.reading_feedback; changed jsonb; topic text;
begin
  if tg_table_name='reading_feedback' then
    if tg_op='DELETE' then
      update private.librarian_discovery_work set version=version+1,lease_token=null,lease_until=null,
        sources=sources-('feedback:'||old.id)
        where user_id=old.user_id and scope='book:'||old.book_id and sources ? ('feedback:'||old.id);
      return null;
    end if;
    f:=new;
    if f.user_id is null then return null; end if;
    changed:=private.recommendation_feedback_content(f);
    if tg_op='UPDATE' and changed=private.recommendation_feedback_content(old) then return null; end if;
    if not private.discovery_feedback_qualifies(f) then
      if tg_op='UPDATE' then
        update private.librarian_discovery_work set version=version+1,lease_token=null,lease_until=null,
          sources=sources||jsonb_build_object('feedback:'||f.id,f.updated_at::text)
          where user_id=f.user_id and scope='book:'||f.book_id and sources ? ('feedback:'||f.id);
      end if;
      return null;
    end if;
    if exists(select 1 from public.reading_feedback x where x.user_id=f.user_id and x.book_id=f.book_id
      and x.id<>f.id and private.recommendation_feedback_content(x)=changed) then return null; end if;
    perform private.queue_librarian_discovery(f.user_id,'book:'||f.book_id,'feedback:'||f.id,f.updated_at::text);
  elsif tg_table_name='librarian_context_evidence' then
    if new.source_kind not in ('reading_feedback','conversation','next_read_intent') then return null; end if;
    topic:=case new.kind when 'thematic_interest' then 'topic:'||new.topic_key else 'appetite' end;
    if new.stance<>'seek' and new.supersedes_id is null then return null; end if;
    if new.kind='thematic_interest' and new.stance='seek' and new.evidence_strength='Weak' then return null; end if;
    -- A feedback-derived theme gets its own topic pass only when another
    -- workflow captures it. Mirroring a reaction must not request two searches.
    if new.source_kind='reading_feedback' and new.supersedes_id is null and exists(
      select 1 from private.librarian_discovery_work w where w.user_id=new.user_id
      and w.sources ? ('feedback:'||new.source_ref) and w.version>w.completed_version
    ) then return null; end if;
    perform private.queue_librarian_discovery(new.user_id,topic,'context:'||new.id,new.recorded_at::text);
  elsif tg_table_name='next_read_intents' then
    if new.state='active' then
      perform private.queue_librarian_discovery(new.user_id,'appetite','intent:'||new.id,new.created_at::text);
    end if;
  elsif new.user_id is not null and new.overall_status='Read'
    and nullif(btrim(coalesce(new.review_notes,new.user_review)),'') is not null
    and (tg_op='INSERT' or coalesce(new.review_notes,new.user_review) is distinct from coalesce(old.review_notes,old.user_review)
      or old.overall_status<>'Read') then
    perform private.queue_librarian_discovery(new.user_id,'book:'||new.book_id,'review:'||new.id,
      md5(coalesce(new.review_notes,new.user_review)));
  end if;
  return null;
end $$;

create trigger librarian_discovery_feedback after insert or update or delete on public.reading_feedback
  for each row execute function private.signal_librarian_discovery();
create trigger librarian_discovery_context after insert on public.librarian_context_evidence
  for each row execute function private.signal_librarian_discovery();
create trigger librarian_discovery_intent after insert on public.next_read_intents
  for each row execute function private.signal_librarian_discovery();
create trigger librarian_discovery_review after insert or update of review_notes,user_review,overall_status on public.library_entries
  for each row execute function private.signal_librarian_discovery();

create function private.librarian_discovery_inputs(w private.librarian_discovery_work) returns jsonb
language sql stable set search_path='' set timezone='UTC' as $$
with refs as (select key ref from jsonb_each(w.sources)),
signals as (
  select r.ref,jsonb_build_object('book_id',f.book_id,'revision',f.updated_at,'content',private.recommendation_feedback_content(f)) data
  from refs r join public.reading_feedback f on f.id=case when r.ref like 'feedback:%' then split_part(r.ref,':',2)::uuid end and f.user_id=w.user_id
  union all
  select r.ref,jsonb_build_object('book_id',l.book_id,'review',left(coalesce(l.review_notes,l.user_review),1600),'rating',l.user_rating_5)
  from refs r join public.library_entries l on l.id=case when r.ref like 'review:%' then split_part(r.ref,':',2)::uuid end and l.user_id=w.user_id
    and l.overall_status='Read' and nullif(btrim(coalesce(l.review_notes,l.user_review)),'') is not null
  union all
  select r.ref,jsonb_build_object('kind',e.kind,'topic_key',e.topic_key,'summary',e.summary,'stance',e.stance,
    'basis',e.basis,'strength',e.evidence_strength,'confidence',e.confidence,'source_ref',e.source_ref,'expires_at',e.expires_at)
  from refs r join public.librarian_context_evidence e on e.id=case when r.ref like 'context:%' then split_part(r.ref,':',2)::uuid end and e.user_id=w.user_id
  where (e.expires_at is null or e.expires_at>statement_timestamp())
    and not exists(select 1 from public.librarian_context_evidence x where x.supersedes_id=e.id and x.user_id=w.user_id)
    and (e.source_kind<>'reading_feedback' or exists(select 1 from public.reading_feedback f
      where f.user_id=w.user_id and f.id::text=e.source_ref and f.updated_at=e.source_revision))
  union all
  select r.ref,to_jsonb(i)-array['user_id','request_key','request_payload'] from refs r join public.next_read_intents i
    on i.id=case when r.ref like 'intent:%' then split_part(r.ref,':',2)::uuid end and i.user_id=w.user_id and i.state='active'
  union all
  select r.ref,jsonb_build_object('topic_key',p.topic_key,'title',p.title,'description',p.description)
  from refs r join public.reading_paths p on p.id=case when r.ref like 'journey:%' then split_part(r.ref,':',2)::uuid end and p.user_id=w.user_id and p.state='accepted'
  where not exists(select 1 from private.thematic_path_revisions h where h.path_id=p.id and h.status='pending')
)
select jsonb_build_object('scope',w.scope,'signals',coalesce(jsonb_object_agg(ref,data),'{}')) from signals;
$$;

create function private.librarian_journey_horizons(u uuid) returns table(path_id uuid, revision text)
language sql stable set search_path='' as $$
  select p.id,private.recommendation_hash(coalesce(jsonb_agg(v.id order by v.id) filter(where v.unread),'[]'))
  from public.reading_paths p
  cross join lateral (
    select e.id,e.selection<>'skipped' and not (b->>'completed')::boolean
      and b->>'reading_state'='upcoming' unread
    from public.reading_path_entries e
    cross join lateral (select private.thematic_entry(u,case when e.book_id is not null
      then jsonb_build_object('book_id',e.book_id) else private.thematic_book_facts(null,e.work_key) end) b) book
    where e.path_id=p.id and e.user_id=u
  ) v
  where p.user_id=u and p.kind='thematic' and p.state='accepted'
    and not exists(select 1 from private.thematic_path_revisions h where h.path_id=p.id and h.status='pending')
  group by p.id having count(*) filter(where v.unread)<=2;
$$;

create function private.claim_librarian_discovery(p_owner uuid,p_limit integer default 2,p_due_only boolean default true) returns jsonb
language plpgsql set search_path='' as $$
declare item record; claimed jsonb; snapshot jsonb; now_at timestamptz:=clock_timestamp();
begin
  perform private.recommendation_connector_check(p_owner);
  if p_limit is null or p_limit not between 1 and 3 or p_due_only is null then
    raise exception 'Choose one to three work items' using errcode='22023';
  end if;
  for item in select * from private.librarian_journey_horizons(p_owner) order by path_id loop
    perform private.queue_librarian_discovery(p_owner,'journey:'||item.path_id,'journey:'||item.path_id,item.revision);
  end loop;
  with horizons as materialized (select * from private.librarian_journey_horizons(p_owner)), due as (
    select w.user_id,w.scope
    from private.librarian_discovery_work w where w.user_id=p_owner and w.version>w.completed_version
      and (w.available_at<=now_at or (not p_due_only and w.attempts=0 and w.limitation is null))
      and (w.lease_until is null or w.lease_until<=now_at)
      and (w.scope not like 'journey:%' or exists(select 1 from horizons h
        where w.scope='journey:'||h.path_id and w.sources->>w.scope=h.revision))
    order by w.available_at,w.scope limit p_limit for update of w skip locked
  ), claims as (
    update private.librarian_discovery_work w set lease_token=gen_random_uuid(),
      lease_until=now_at+interval '20 minutes',attempts=w.attempts+1
    from due where w.user_id=due.user_id and w.scope=due.scope returning w.*
  )
  select coalesce(jsonb_agg(to_jsonb(c)-array['user_id','sources']||jsonb_build_object(
    'inputs',i.data,'fingerprint',private.recommendation_hash(i.data)) order by c.available_at,c.scope),'[]') into claimed
  from claims c cross join lateral (select private.librarian_discovery_inputs(c) data) i;
  snapshot:=jsonb_build_object('owner_id',p_owner,'items',claimed);
  return snapshot;
end $$;

create function private.retry_librarian_discovery(p_owner uuid,p_scope text,p_version bigint,p_token uuid,p_limitation text) returns boolean
language plpgsql set search_path='' as $$
begin
  perform private.recommendation_connector_check(p_owner);
  if coalesce(p_limitation,'') not in ('research_unavailable','temporary_failure','fresh_inputs_required') then
    raise exception 'Unknown research limitation' using errcode='22023';
  end if;
  update private.librarian_discovery_work w set limitation=p_limitation,lease_token=null,lease_until=null,
    available_at=clock_timestamp()+case when p_limitation='research_unavailable' then interval '1 day'
      else make_interval(mins=>least(360,15*(2^least(w.attempts,5))::integer)) end
  where w.user_id=p_owner and w.scope=p_scope and w.version=p_version and w.lease_token=p_token
    and w.lease_until>clock_timestamp();
  return found;
end $$;

create function private.librarian_discovery_status() returns jsonb
language sql stable set search_path='' as $$
  with owner as materialized (select private.up_next_connector_owner() u),
  horizons as materialized (select h.* from owner cross join lateral private.librarian_journey_horizons(u) h)
  select jsonb_build_object('owner_id',u,'pending',count(w.scope),'due',count(w.scope) filter(where
    w.available_at<=statement_timestamp() and (w.lease_until is null or w.lease_until<=statement_timestamp())
    and (w.scope not like 'journey:%' or exists(select 1 from horizons h where w.scope='journey:'||h.path_id))),
    'research_unavailable',count(w.scope) filter(where w.limitation='research_unavailable'),
    'short_journeys',(select count(*) from horizons h
      where not exists(select 1 from private.librarian_discovery_work x where x.user_id=u and x.scope='journey:'||h.path_id
        and x.sources->>x.scope=h.revision)))
  from owner left join private.librarian_discovery_work w
    on w.user_id=u and w.version>w.completed_version group by u;
$$;

create function private.resolve_librarian_discovery(p_candidate jsonb) returns jsonb
language plpgsql set search_path='' as $$
declare candidate_title text:=btrim(p_candidate->>'title'); names text[]; ids jsonb;
  found_books uuid[]; catalogue_keys text[]; matched_book uuid; work_key text;
begin
  names:=private.thematic_identity_authors(array_to_string(
    array(select btrim(x) from jsonb_array_elements_text(p_candidate->'authors') x),','));
  ids:=coalesce(p_candidate->'identifiers','{}');
  select array_agg(id) into found_books from (
    select b.id from public.books b
    where private.thematic_identity_text(b.title)=private.thematic_identity_text(candidate_title)
      and names=array(select distinct private.thematic_identity_text(a.name) name from public.book_authors ba
        join public.authors a on a.id=ba.author_id where ba.book_id=b.id order by name)
    union
    select e.book_id from public.editions e where e.isbn13=ids->>'isbn13' or
      replace(e.isbn13,'-','')=ids->>'isbn13'
    union
    select i.book_id from private.librarian_discovery_identifiers i where ids->>i.scheme=i.identifier
    limit 2
  ) matches(id);
  select array_agg(key) into catalogue_keys from (
    select c.key from public.collection_catalogue_books c
    where private.thematic_identity_text(c.title)=private.thematic_identity_text(candidate_title)
      and private.thematic_identity_authors(c.authors)=names limit 2
  ) matches;
  if coalesce(cardinality(found_books),0)>1 or coalesce(cardinality(catalogue_keys),0)>1 then
    return jsonb_build_object('status','ambiguous');
  end if;
  matched_book:=found_books[1];
  work_key:=catalogue_keys[1];
  if work_key is not null and exists(select 1 from public.collection_catalogue_books c
      where c.key=work_key and c.book_id is not null and matched_book is not null and c.book_id<>matched_book) then
    return jsonb_build_object('status','ambiguous');
  end if;
  if matched_book is null then
    select c.book_id into matched_book from public.collection_catalogue_books c where c.key=work_key;
  end if;
  return jsonb_build_object('status','resolved','book_id',matched_book,'work_key',work_key);
end $$;

create function private.librarian_research_sources_valid(p_sources jsonb) returns boolean
language sql immutable set search_path='' as $$
  select case when jsonb_typeof(p_sources) is distinct from 'array' then false else
    jsonb_array_length(p_sources) between 1 and 5 and not exists(
      select 1 from jsonb_array_elements(p_sources) x
      where jsonb_typeof(x) is distinct from 'object' or x-array['url','fact']<>'{}'
        or coalesce(x->>'url','') !~ '^https://[^[:space:]@/?#]+(/[^[:space:]]*)?$'
        or length(x->>'url')>600 or coalesce(length(btrim(x->>'fact')),0) not between 1 and 600
    ) end;
$$;

create function private.publish_librarian_discovery(p_owner uuid,p_scope text,p_version bigint,p_token uuid,
  p_fingerprint text,p_result jsonb) returns jsonb
language plpgsql set search_path='' as $$
declare w private.librarian_discovery_work; previous private.librarian_discovery_receipts; candidate jsonb;
  resolved jsonb; book uuid; work_key text; author record; recommendation uuid; id_count integer; review_topics text[];
  candidates jsonb:='[]'; registered jsonb; inputs jsonb; decision text:=p_result->>'decision';
begin
  perform private.recommendation_connector_check(p_owner);
  if p_scope is null or length(p_scope)>100 or p_version is null or p_token is null
    or coalesce(p_fingerprint,'') !~ '^[a-f0-9]{64}$'
    or jsonb_typeof(p_result) is distinct from 'object' or octet_length(p_result::text)>26000
    or p_result-array['decision','reason','candidates','research_sources']<>'{}'
    or coalesce(decision,'') not in ('researched','no_research_needed')
    or coalesce(length(btrim(p_result->>'reason')),0) not between 1 and 800
    or jsonb_typeof(p_result->'candidates') is distinct from 'array'
    or jsonb_array_length(p_result->'candidates')>4
    or (decision='researched' and not private.librarian_research_sources_valid(p_result->'research_sources'))
    or (decision='no_research_needed' and (p_result->'candidates'<>'[]' or p_result ? 'research_sources')) then
    raise exception 'Invalid discovery result' using errcode='22023';
  end if;

  -- Serialize other discovery publishers so title and identifier matching
  -- and catalogue insertion stay in the same transaction.
  perform pg_advisory_xact_lock(hashtextextended('librarian-discovery-publish:'||p_owner,0));
  select * into previous from private.librarian_discovery_receipts r
    where r.user_id=p_owner and r.scope=p_scope and r.version=p_version;
  if found then
    if previous.lease_token<>p_token or previous.payload is distinct from jsonb_build_array(p_fingerprint,p_result) then
      raise exception 'Discovery receipt key already used' using errcode='22023';
    end if;
    return previous.result||jsonb_build_object('status','duplicate');
  end if;
  select * into w from private.librarian_discovery_work q where q.user_id=p_owner and q.scope=p_scope for update;
  if not found or w.version<>p_version or w.completed_version>=p_version or w.lease_token is distinct from p_token
    or w.lease_until<=clock_timestamp() then return jsonb_build_object('status','stale'); end if;
  inputs:=private.librarian_discovery_inputs(w);
  if private.recommendation_hash(inputs)<>p_fingerprint or (p_scope like 'journey:%' and not exists(
    select 1 from private.librarian_journey_horizons(p_owner) h
    where 'journey:'||h.path_id=p_scope and h.revision=w.sources->>p_scope
  )) then return jsonb_build_object('status','stale'); end if;
  if decision='researched' and inputs->'signals'='{}' then return jsonb_build_object('status','stale'); end if;
  if jsonb_array_length(p_result->'candidates')>0 then
    -- Hold the dependency view stable while choosing whether to recommend.
    begin
      lock table private.reading_order_dependencies,private.reading_order_overrides in share mode nowait;
    exception when lock_not_available then return jsonb_build_object('status','busy'); end;
  end if;

  for candidate in select value from jsonb_array_elements(p_result->'candidates') loop
    if jsonb_typeof(candidate) is distinct from 'object'
      or candidate-array['title','authors','fiction_nonfiction','publication_year','identifiers','sources','narrative',
        'compatibility','appetite','journey_fit','potential_frustrations','reading_order','evidence_quality','evidence_refs',
        'defer_recommendation']<>'{}'
      or coalesce(length(btrim(candidate->>'title')),0) not between 1 and 300
      or jsonb_typeof(candidate->'authors') is distinct from 'array'
      or jsonb_array_length(candidate->'authors') not between 1 and 6
      or exists(select 1 from jsonb_array_elements(candidate->'authors') x
        where jsonb_typeof(x)<>'string' or coalesce(length(btrim(x#>>'{}')),0) not between 1 and 120 or x#>>'{}' like '%,%')
      or coalesce(candidate->>'fiction_nonfiction','') not in ('Fiction','Nonfiction')
      or (candidate ? 'publication_year' and (coalesce(candidate->>'publication_year','') !~ '^[0-9]{1,4}$'
        or (candidate->>'publication_year')::int not between 1 and 2200))
      or (candidate ? 'identifiers' and (jsonb_typeof(candidate->'identifiers')<>'object'
        or (candidate->'identifiers')-array['isbn13','open_library_work']<>'{}'
        or (candidate#>>'{identifiers,isbn13}') !~ '^[0-9]{13}$'
        or (candidate#>>'{identifiers,open_library_work}') !~ '^OL[0-9]+W$'))
      or not private.librarian_research_sources_valid(candidate->'sources')
      or (candidate ? 'defer_recommendation' and jsonb_typeof(candidate->'defer_recommendation')<>'boolean')
      or jsonb_typeof(candidate->'evidence_refs') is distinct from 'array'
      or jsonb_array_length(candidate->'evidence_refs') not between 1 and 6
      or exists(select 1 from jsonb_array_elements_text(candidate->'evidence_refs') ref
        where ref is null or not (inputs->'signals' ? ref))
      or exists(select 1 from unnest(array['narrative','compatibility','appetite','journey_fit','potential_frustrations',
        'reading_order','evidence_quality']) k where jsonb_typeof(candidate->k) is distinct from 'string'
        or coalesce(length(btrim(candidate->>k)),0) not between 1 and 650) then
      raise exception 'Invalid sourced discovery or assessment' using errcode='22023';
    end if;

    resolved:=private.resolve_librarian_discovery(candidate);
    if resolved->>'status'='ambiguous' then
      candidates:=candidates||jsonb_build_array(jsonb_build_object('status','ambiguous','title',candidate->>'title'));
      continue;
    end if;
    book:=(resolved->>'book_id')::uuid;
    work_key:=resolved->>'work_key';
    if book is not null and (exists(select 1 from public.recommendations r where r.user_id=p_owner and r.book_id=book
        and r.recommendation_status='Dismissed') or exists(select 1 from public.up_next_exclusions x
        where x.user_id=p_owner and x.book_id=book)) then
      candidates:=candidates||jsonb_build_array(jsonb_build_object('status','excluded','title',candidate->>'title'));
      continue;
    end if;
    if book is null then
      insert into public.books(title,original_publication_year,fiction_nonfiction,metadata_source)
        values(btrim(candidate->>'title'),(candidate->>'publication_year')::int,candidate->>'fiction_nonfiction','Librarian discovery')
        returning id into book;
      for author in select btrim(name) name,ord from jsonb_array_elements_text(candidate->'authors') with ordinality a(name,ord) loop
        insert into public.authors(name) values(author.name) on conflict(name) do nothing;
        insert into public.book_authors(book_id,author_id,author_order)
          select book,a.id,author.ord from public.authors a where a.name=author.name on conflict do nothing;
      end loop;
      if work_key is not null then
        update public.collection_catalogue_books c set book_id=book where c.key=work_key and c.book_id is null;
      end if;
    end if;
    if candidates @> jsonb_build_array(jsonb_build_object('book_id',book)) then
      raise exception 'Duplicate discovery in this result' using errcode='22023';
    end if;
    insert into private.librarian_discovery_identifiers(scheme,identifier,book_id)
      select i.key,i.value,book from jsonb_each_text(coalesce(candidate->'identifiers','{}')) i
      on conflict(scheme,identifier) do update set book_id=excluded.book_id
        where private.librarian_discovery_identifiers.book_id=excluded.book_id;
    get diagnostics id_count=row_count;
    if id_count<>(select count(*) from jsonb_object_keys(coalesce(candidate->'identifiers','{}'))) then
      raise exception 'Conflicting work identifier' using errcode='22023';
    end if;
    recommendation:=null;
    if not coalesce((candidate->>'defer_recommendation')::boolean,false)
      and private.up_next_prerequisites_met(p_owner,book) then
      recommendation:=private.create_librarian_recommendation(p_owner,'discovery:'||book,book);
      select array_agg(distinct topic) into review_topics from (
        select coalesce(signal->>'topic_key',signal#>>'{content,aspect}') topic
        from jsonb_array_elements_text(candidate->'evidence_refs') ref
        cross join lateral (select inputs->'signals'->ref signal) source
      ) themes where topic is not null;
      if cardinality(review_topics)>0 then
        perform private.request_recommendation_review(p_owner,recommendation,true,true,review_topics);
      end if;
    end if;
    registered:=jsonb_build_object('status','registered','book_id',book,'work_key',work_key,
      'recommendation_id',recommendation,'title',candidate->>'title');
    candidates:=candidates||jsonb_build_array(registered);
  end loop;
  registered:=jsonb_build_object('status','completed','scope',p_scope,'version',p_version,'candidates',candidates);
  insert into private.librarian_discovery_receipts(user_id,scope,version,lease_token,payload,result)
    values(p_owner,p_scope,p_version,p_token,jsonb_build_array(p_fingerprint,p_result),registered);
  update private.librarian_discovery_work set completed_version=p_version,lease_token=null,lease_until=null,
    limitation=null,available_at=clock_timestamp()+interval '1 day' where user_id=p_owner and scope=p_scope;
  return registered;
end $$;

revoke all on private.librarian_discovery_work,private.librarian_discovery_receipts,private.librarian_discovery_identifiers
  from public,anon,authenticated,service_role;
revoke all on function private.queue_librarian_discovery(uuid,text,text,text),private.signal_librarian_discovery(),
  private.discovery_feedback_qualifies(public.reading_feedback),private.seed_librarian_discovery(uuid,jsonb),
  private.librarian_discovery_inputs(private.librarian_discovery_work),private.librarian_journey_horizons(uuid),
  private.claim_librarian_discovery(uuid,integer,boolean),private.retry_librarian_discovery(uuid,text,bigint,uuid,text),
  private.librarian_discovery_status(),private.resolve_librarian_discovery(jsonb),
  private.librarian_research_sources_valid(jsonb),
  private.publish_librarian_discovery(uuid,text,bigint,uuid,text,jsonb) from public,anon,authenticated,service_role;

-- A focus is separate from the journey lifecycle; an owner can leave it empty.
alter table public.reading_paths add column current_focus boolean not null default false,
  add constraint thematic_focus_open check (not current_focus or (kind='thematic' and state='accepted'));
create unique index reading_paths_current_focus on public.reading_paths(user_id) where current_focus;
alter table public.reading_path_entries add column reader_pinned boolean not null default false;
-- Restore only the explicitly moved choice from historical edits.
update public.reading_path_entries e set reader_pinned=true
where exists(select 1 from private.thematic_path_revisions h where h.path_id=e.path_id and h.action='edit'
  and h.payload#>>'{changes,entry_id}'=e.id::text and h.payload->'changes' ? 'direction');

alter table private.thematic_path_revisions drop constraint thematic_path_revisions_action_check,
  add constraint thematic_path_revisions_action_check
  check(action in ('propose','accept','decline','edit','pause','resume','archive','focus','reorder'));

create table private.reading_order_dependencies (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  prerequisite_id uuid not null references public.books(id) on delete cascade,
  dependent_id uuid not null references public.books(id) on delete cascade,
  version integer not null check (version>0),
  level text not null check (level in ('essential','strongly_advised','beneficial','flexible')),
  reason text not null check (length(reason) between 1 and 600),
  sources jsonb not null,
  recorded_at timestamptz not null default clock_timestamp(),
  check(prerequisite_id<>dependent_id),
  unique(user_id,dependent_id,prerequisite_id,version)
);
alter table private.reading_order_dependencies enable row level security;

create table private.reading_order_overrides (
  user_id uuid not null references auth.users(id) on delete cascade,
  dependency_id uuid not null references private.reading_order_dependencies(id) on delete cascade,
  recorded_at timestamptz not null default clock_timestamp(),
  primary key(user_id,dependency_id)
);
alter table private.reading_order_overrides enable row level security;

create function private.publish_reading_order_dependency(p_owner uuid,p_prerequisite uuid,p_dependent uuid,
  p_expected_version integer,p_level text,p_reason text,p_sources jsonb) returns jsonb
language plpgsql set search_path='' as $$
declare prior private.reading_order_dependencies; result private.reading_order_dependencies;
begin
  perform private.recommendation_connector_check(p_owner);
  if p_prerequisite is null or p_dependent is null or p_prerequisite=p_dependent
    or p_expected_version is null or p_expected_version<0
    or coalesce(p_level,'') not in ('essential','strongly_advised','beneficial','flexible')
    or coalesce(length(btrim(p_reason)),0) not between 1 and 600
    or jsonb_typeof(p_sources) is distinct from 'array'
    or jsonb_array_length(p_sources) not between 1 and 5
    or exists(select 1 from jsonb_array_elements(p_sources) x where jsonb_typeof(x) is distinct from 'object'
      or x-array['url','fact']<>'{}' or coalesce(x->>'url','') !~ '^https://[^[:space:]@/?#]+(/[^[:space:]]*)?$'
      or length(x->>'url')>600 or coalesce(length(btrim(x->>'fact')),0) not between 1 and 500) then
    raise exception 'Invalid sourced reading-order assessment' using errcode='22023';
  end if;
  perform pg_advisory_xact_lock(hashtextextended('thematic-path:'||p_owner,0));
  -- Use a separate no-wait lock so an in-flight Up Next decision sees a stable
  -- dependency set and routine browser composition can keep its existing locks.
  begin
    lock table private.reading_order_dependencies in share row exclusive mode nowait;
  exception when lock_not_available then return jsonb_build_object('status','busy');
  end;
  select * into prior from private.reading_order_dependencies d where d.user_id=p_owner
    and d.prerequisite_id=p_prerequisite and d.dependent_id=p_dependent order by d.version desc limit 1;
  if prior.id is not null and prior.level=p_level and
      (select array_agg(distinct value order by value) from (
        select jsonb_build_array(x->>'url',private.recommendation_words(x->>'fact')) value
        from jsonb_array_elements(prior.sources) x
      ) original)=(select array_agg(distinct value order by value) from (
        select jsonb_build_array(x->>'url',private.recommendation_words(x->>'fact')) value
        from jsonb_array_elements(p_sources) x
      ) submitted) then
    return jsonb_build_object('status','duplicate','dependency_id',prior.id,'version',prior.version);
  end if;
  if coalesce(prior.version,0)<>p_expected_version then return jsonb_build_object('status','stale'); end if;
  -- Edges point from dependent work to prerequisite. A cycle cannot form a
  -- valid essential sequence, even when the reader has an override.
  if p_level='essential' and exists (
    with recursive latest as (
      select distinct on (d.dependent_id,d.prerequisite_id) d.dependent_id,d.prerequisite_id,d.level
      from private.reading_order_dependencies d where d.user_id=p_owner
      order by d.dependent_id,d.prerequisite_id,d.version desc
    ), prerequisites(book_id) as (
      select p_prerequisite union select l.prerequisite_id from latest l
        join prerequisites p on p.book_id=l.dependent_id where l.level='essential'
    ) select 1 from prerequisites where book_id=p_dependent
  ) then return jsonb_build_object('status','cyclic'); end if;
  insert into private.reading_order_dependencies(user_id,prerequisite_id,dependent_id,version,level,reason,sources)
    values(p_owner,p_prerequisite,p_dependent,p_expected_version+1,p_level,btrim(p_reason),p_sources) returning * into result;
  return jsonb_build_object('status','published','dependency_id',result.id,'version',result.version);
end $$;

-- Work only with the latest evidence revision. An override belongs to that
-- revision and survives edits, reorders and repeated planning runs.
create function private.reading_order_for_books(u uuid,books uuid[]) returns jsonb
language sql stable security definer set search_path='' as $$
with latest as (
  select distinct on (d.dependent_id,d.prerequisite_id) d.* from private.reading_order_dependencies d
  where d.user_id=u and u=(select owner_user_id from private.app_state where singleton)
    and (books is null or d.dependent_id=any(books))
  order by d.dependent_id,d.prerequisite_id,d.version desc
)
select coalesce(jsonb_agg(jsonb_build_object('id',d.id,'dependent_id',d.dependent_id,'prerequisite_id',d.prerequisite_id,
  'prerequisite_title',b.title,'level',d.level,'reason',d.reason,'sources',d.sources,'version',d.version,
  'overridden',o.dependency_id is not null,'completed',exists(select 1 from public.reading_sessions s
    where s.user_id=u and s.book_id=d.prerequisite_id and s.status='Completed') or exists(
    select 1 from public.library_entries l where l.user_id=u and l.book_id=d.prerequisite_id and l.overall_status='Read'))
  order by d.dependent_id,d.prerequisite_id),'[]')
from latest d join public.books b on b.id=d.prerequisite_id
left join private.reading_order_overrides o on o.user_id=u and o.dependency_id=d.id;
$$;

create function private.thematic_order_issues(u uuid,entries jsonb,p_include_advisory boolean default false) returns jsonb
language sql stable set search_path='' as $$
with members as (
  select (x#>>'{book,book_id}')::uuid book,ord
  from jsonb_array_elements(entries) with ordinality e(x,ord)
  where x->>'selection' is distinct from 'skipped'
), dependencies as (
  select d from jsonb_array_elements(private.reading_order_for_books(u,(select array_agg(book) from members))) d
)
select coalesce(jsonb_agg(d order by d->>'id'),'[]')
from dependencies join members target on target.book=(d->>'dependent_id')::uuid
where (d->>'level'='essential' or (p_include_advisory and d->>'level'<>'flexible'))
  and not (d->>'completed')::boolean and not (d->>'overridden')::boolean
  and not exists(select 1 from members prereq where prereq.book=(d->>'prerequisite_id')::uuid and prereq.ord<target.ord)
  and not (entries->(target.ord::int-1)#>>'{book,reading_state}' in ('completed','current'));
$$;

create function private.thematic_journey_plan(u uuid,p public.reading_paths) returns jsonb
language sql stable set search_path='' as $$
with live as (
  select private.thematic_path_card(u,p,true) path,private.up_next_context(u,statement_timestamp()) context
)
select jsonb_build_object('path',path,'context',context,
  'reading_order',private.reading_order_for_books(u,array(select (e#>>'{book,book_id}')::uuid from jsonb_array_elements(path->'entries') e)),
  'locks',coalesce((select jsonb_agg(jsonb_build_object('entry_id',e.id,'position',e.position,'pinned',e.reader_pinned)
    order by e.position) from public.reading_path_entries e where e.path_id=p.id and e.user_id=u),'[]'))
from live;
$$;

create function private.librarian_journey_plan(p_path uuid) returns jsonb
language sql stable set search_path='' as $$
  select plan||jsonb_build_object('revision',private.recommendation_hash(plan))
  from private.up_next_connector_owner() u join public.reading_paths p on p.id=p_path and p.user_id=u
  cross join lateral (select private.thematic_journey_plan(u,p) plan) snapshot
  where p.kind='thematic' and p.state='accepted';
$$;

create type private.thematic_position_slot as (id uuid, position integer);

create function private.reorder_librarian_journey(p_owner uuid,p_path uuid,p_request_key text,p_expected_revision integer,
  p_fingerprint text,p_order uuid[],p_reason text,p_evidence_refs text[]) returns jsonb
language plpgsql set search_path='' as $$
declare p public.reading_paths; prior private.thematic_path_revisions; plan jsonb; envelope jsonb; entries jsonb;
  eligible private.thematic_position_slot[]; before_issues jsonb; after_issues jsonb; revision_id uuid;
begin
  perform private.recommendation_connector_check(p_owner);
  if coalesce(p_request_key,'') !~ '^[a-zA-Z0-9][a-zA-Z0-9:._/-]{0,159}$' or p_path is null
    or coalesce(p_fingerprint,'') !~ '^[a-f0-9]{64}$' or p_expected_revision is null
    or coalesce(cardinality(p_order),0) not between 2 and 40 or array_position(p_order,null::uuid) is not null
    or coalesce(length(btrim(p_reason)),0) not between 1 and 800
    or coalesce(cardinality(p_evidence_refs),0) not between 1 and 8 then
    raise exception 'Invalid automatic reorder' using errcode='22023';
  end if;
  if not pg_try_advisory_xact_lock(hashtextextended('thematic-path:'||p_owner,0)) then return jsonb_build_object('status','busy'); end if;
  envelope:=jsonb_build_array(p_path,p_expected_revision,p_fingerprint,p_order,p_reason,p_evidence_refs);
  select h.* into prior from private.thematic_path_revisions h join public.reading_paths existing on existing.id=h.path_id
    where existing.user_id=p_owner and h.request_key=p_request_key;
  if found then
    if prior.payload->'request' is distinct from envelope then raise exception 'Request key already used' using errcode='22023'; end if;
    return jsonb_build_object('status','duplicate','path_id',prior.path_id,'revision_id',prior.id);
  end if;
  begin
    lock table public.librarian_context_evidence,public.reading_feedback,public.next_read_intents,
      public.reading_sessions,public.library_entries,public.books,public.collection_catalogue_books in share mode nowait;
  exception when lock_not_available then return jsonb_build_object('status','busy');
  end;
  select * into p from public.reading_paths x where x.id=p_path and x.user_id=p_owner and x.kind='thematic';
  if p.id is null or p.state<>'accepted' or p.revision<>p_expected_revision then return jsonb_build_object('status','stale'); end if;
  if exists(select 1 from private.thematic_path_revisions h where h.path_id=p_path and h.status='pending') then
    return jsonb_build_object('status','pending_review');
  end if;
  plan:=private.thematic_journey_plan(p_owner,p);
  if private.recommendation_hash(plan)<>p_fingerprint then return jsonb_build_object('status','stale'); end if;
  if exists(select 1 from unnest(p_evidence_refs) ref where ref is null or not exists(
    select 1 from jsonb_array_elements(coalesce(plan#>'{context,observations}','[]')
      ||coalesce(plan#>'{context,reading_feedback}','[]')||coalesce(plan#>'{context,recent_completed}','[]')
      ||coalesce(plan#>'{context,taste_profile}','[]')||coalesce(plan#>'{context,active_intent}','null')) x where x->>'ref'=ref
  )) then raise exception 'Cite evidence from the journey plan' using errcode='22023'; end if;

  with slots as (
    select (x->>'id')::uuid id,(x->>'position')::int position
    from jsonb_array_elements(plan#>'{path,entries}') x
    where x->>'selection'<>'skipped' and x#>>'{book,reading_state}'='upcoming'
      and not coalesce((x->>'reader_pinned')::boolean,false)
  ) select array_agg(row(id,position)::private.thematic_position_slot order by position) into eligible from slots;
  if coalesce(cardinality(eligible),0)<>cardinality(p_order) or exists(select 1 from unnest(eligible) s
    where not (s.id=any(p_order))) or cardinality(p_order)<>(select count(distinct id) from unnest(p_order) id) then
    raise exception 'Supply the complete order of eligible upcoming entries' using errcode='22023';
  end if;
  if p_order=array(select s.id from unnest(eligible) with ordinality s(id,position,ord) order by ord) then
    return jsonb_build_object('status','unchanged');
  end if;
  select jsonb_agg(x order by coalesce(m.position,(x->>'position')::int)) into entries
    from jsonb_array_elements(plan#>'{path,entries}') x left join (
      select desired.id,slot.position from unnest(eligible) with ordinality slot(id,position,ord)
      join unnest(p_order) with ordinality desired(id,ord) using(ord)
    ) m on m.id=(x->>'id')::uuid;
  before_issues:=private.thematic_order_issues(p_owner,plan#>'{path,entries}');
  after_issues:=private.thematic_order_issues(p_owner,entries);
  if not before_issues @> after_issues then
    return jsonb_build_object('status','dependency_blocked','warnings',after_issues);
  end if;
  update public.reading_path_entries e set position=slot.position
    from unnest(eligible) with ordinality slot(id,position,ord)
    join unnest(p_order) with ordinality desired(id,ord) using(ord)
    where e.path_id=p_path and e.id=desired.id and e.position<>slot.position;
  insert into private.thematic_path_revisions(path_id,request_key,base_revision,action,status,payload,evidence)
    values(p_path,p_request_key,p.revision,'reorder','applied',
      jsonb_build_object('request',envelope,'reason',btrim(p_reason),'before',plan#>'{path,entries}',
        'ordered_entries',p_order),'{"kind":"contextual_order"}'::jsonb||jsonb_build_object('revision',p_fingerprint,'refs',p_evidence_refs))
    returning id into revision_id;
  update public.reading_paths set revision=revision+1,updated_at=clock_timestamp() where id=p_path;
  return jsonb_build_object('status','applied','path_id',p_path,'revision_id',revision_id,'revision',p.revision+1);
end $$;

revoke all on private.reading_order_dependencies,private.reading_order_overrides from public,anon,authenticated,service_role;
revoke all on function private.publish_reading_order_dependency(uuid,uuid,uuid,integer,text,text,jsonb),
  private.thematic_order_issues(uuid,jsonb,boolean),private.thematic_journey_plan(uuid,public.reading_paths),
  private.librarian_journey_plan(uuid),private.reorder_librarian_journey(uuid,uuid,text,integer,text,uuid[],text,text[]),
  private.reading_order_for_books(uuid,uuid[]) from public,anon,authenticated,service_role;

create index librarian_discovery_receipt_candidates on private.librarian_discovery_receipts using gin(result jsonb_path_ops);

create function private.thematic_display_book(u uuid,book jsonb,p_include_research boolean default true) returns jsonb
language sql stable set search_path='' as $$
  select book||jsonb_strip_nulls(jsonb_build_object(
    'cover_url',coalesce(e.cover_url,book->>'cover_url'),
    'current_page',coalesce(s.current_page,l.current_page),'total_pages',coalesce(s.total_pages,l.total_pages,e.page_count),
    'personal_rating',coalesce(s.user_rating_5,l.user_rating_5),
    'goodreads_rating',(select rating_5 from public.public_ratings p where p.book_id=b.id and p.provider='Goodreads'
      and p.rating_5 between 1 and 5 order by p.is_primary desc,p.fetched_at desc nulls last limit 1),
    'compatibility',fit.score,'compatibility_confidence',fit.confidence,
    'discovered',case when b.metadata_source='Librarian discovery' then true end,
    'discovery',d.data
  ))
  from (select (book->>'book_id')::uuid id) work
  left join public.books b on b.id=work.id
  left join public.library_entries l on l.user_id=u and l.book_id=work.id
  left join public.editions e on e.id=l.current_edition_id
  left join lateral (select r.current_page,r.total_pages,r.user_rating_5 from public.reading_sessions r
    where r.user_id=u and r.book_id=work.id and r.status in ('Reading','Completed','Paused')
    order by coalesce(r.started_at,r.created_at) desc,r.id desc limit 1) s on true
  left join lateral (select r.* from public.recommendations r where r.user_id=u and r.book_id=work.id
    order by r.date_recommended desc nulls last,r.created_at desc,r.id limit 1) rec on true
  cross join lateral private.up_next_compatibility(rec,u) fit
  left join lateral (
    select a.value-array['identifiers','evidence_refs','title','authors','publication_year','fiction_nonfiction'] data
    from private.librarian_discovery_receipts r
    cross join lateral jsonb_array_elements(r.result->'candidates') with ordinality result(value,ord)
    join lateral jsonb_array_elements(r.payload#>'{1,candidates}') with ordinality a(value,ord) on a.ord=result.ord
    where p_include_research and r.user_id=u
      and r.result @> jsonb_build_object('candidates',jsonb_build_array(jsonb_build_object('book_id',work.id)))
      and result.value->>'book_id'=work.id::text
    order by r.recorded_at desc,r.scope limit 1
  ) d on true;
$$;

create function private.thematic_work_excluded(u uuid,book jsonb) returns boolean
language sql stable set search_path='' as $$
  select exists(select 1 from public.recommendations r where r.user_id=u and r.book_id=(book->>'book_id')::uuid
      and r.recommendation_status='Dismissed')
    or exists(select 1 from public.up_next_exclusions x where x.user_id=u and x.book_id=(book->>'book_id')::uuid);
$$;

create function private.lookup_librarian_discoveries(p_owner uuid,p_titles jsonb) returns jsonb
language plpgsql stable set search_path='' as $$
begin
  perform private.recommendation_connector_check(p_owner);
  if jsonb_typeof(p_titles) is distinct from 'array' or octet_length(p_titles::text)>10000
    or jsonb_array_length(p_titles) not between 1 and 8 or exists(
      select 1 from jsonb_array_elements(p_titles) x
      where jsonb_typeof(x) is distinct from 'object' or x-array['title','authors','identifiers']<>'{}'
        or coalesce(length(btrim(x->>'title')),0) not between 1 and 300
        or jsonb_typeof(x->'authors') is distinct from 'array'
        or jsonb_array_length(x->'authors') not between 1 and 6
        or (x ? 'identifiers' and jsonb_typeof(x->'identifiers')<>'object')
    ) then raise exception 'Provide one to eight title and author lookups' using errcode='22023'; end if;
  return (select jsonb_agg(resolved||jsonb_build_object('title',x->>'title','ownership',l.ownership_status,
    'library_status',l.overall_status,'available_on',l.expected_available_on,'excluded',private.thematic_work_excluded(p_owner,resolved),
    'recommendation_id',(select id from public.recommendations r where r.user_id=p_owner and r.book_id=(resolved->>'book_id')::uuid
      order by r.is_active desc,r.created_at desc,r.id limit 1)) order by ord)
    from jsonb_array_elements(p_titles) with ordinality a(x,ord)
    cross join lateral (select private.resolve_librarian_discovery(x) resolved) identity
    left join public.library_entries l on l.user_id=p_owner and l.book_id=(resolved->>'book_id')::uuid);
end $$;

create function private.thematic_order_members(u uuid,p_path uuid) returns jsonb
language sql stable set search_path='' as $$
  select coalesce(jsonb_agg(jsonb_build_object('id',e.id,'position',e.position,'selection',e.selection,'reader_pinned',e.reader_pinned,
    'book',private.thematic_entry(u,private.thematic_book_facts(e.book_id,e.work_key))) order by e.position),'[]')
  from public.reading_path_entries e where e.user_id=u and e.path_id=p_path;
$$;

create function private.thematic_insert_sequence(u uuid,baseline jsonb,additions jsonb,anchor uuid) returns jsonb
language sql stable set search_path='' as $$
with members as (
  select x entry,(x->>'position')::int position,
    (x->>'reader_pinned')::boolean or x->>'selection'='skipped'
      or coalesce(x#>>'{book,reading_state}','upcoming')<>'upcoming' or coalesce((x#>>'{book,completed}')::boolean,false) fixed
  from jsonb_array_elements(baseline) x
), anchor_position as (
  select (select position from members where not fixed and entry->>'id'=anchor::text) position,
    coalesce((select max(position) from members),0) tail
), additions as (
  select x||jsonb_build_object('selection','recommended','book',private.thematic_entry(u,x->'book')) entry,ord
  from jsonb_array_elements(additions) with ordinality a(x,ord)
), free_slots as (
  select position,row_number() over(order by position) slot
  from (select position from members where not fixed union all
    select (a.tail+n.ord)::int from anchor_position a cross join additions n) positions
), movable as (
  select entry,row_number() over(order by location,inserted desc,ord) slot from (
    select entry,position location,false inserted,0::bigint ord from members where not fixed
    union all select n.entry,coalesce(a.position,a.tail+1),true,n.ord from anchor_position a cross join additions n
  ) candidates
), reshuffled as (
  select entry,position from members where fixed union all
  select m.entry,s.position from movable m join free_slots s using(slot)
)
select case when anchor is null or (select position from anchor_position) is not null
  then coalesce(jsonb_agg(entry||jsonb_build_object('position',position) order by position),'[]') end
from reshuffled;
$$;

create function private.thematic_sequence_after_review(baseline jsonb,updates jsonb) returns jsonb
language sql stable set search_path='' as $$
  with members as materialized (select x,ord from jsonb_array_elements(baseline) with ordinality a(x,ord)),
  skips as materialized (select r->>'entry_id' id from jsonb_array_elements(updates) r where r->'skip'='true')
  select case when exists(select 1 from skips s where not exists(
    select 1 from members where x->>'id'=s.id and x->>'selection'<>'skipped'
      and not (x->>'reader_pinned')::boolean and x#>>'{book,reading_state}'='upcoming'
      and not (x#>>'{book,completed}')::boolean)) then null else
    (select coalesce(jsonb_agg(case when exists(select 1 from skips s where s.id=x->>'id')
      then x||'{"selection":"skipped"}'::jsonb else x end order by ord),'[]') from members) end;
$$;

revoke all on function private.thematic_display_book(uuid,jsonb,boolean),private.thematic_work_excluded(uuid,jsonb),
  private.thematic_order_members(uuid,uuid),private.thematic_insert_sequence(uuid,jsonb,jsonb,uuid),
  private.thematic_sequence_after_review(jsonb,jsonb),private.lookup_librarian_discoveries(uuid,jsonb)
  from public,anon,authenticated,service_role;

create or replace function private.thematic_reason_updates(path uuid,items jsonb,evidence jsonb) returns jsonb
language plpgsql stable set search_path='' as $$
declare item jsonb; e public.reading_path_entries; facts jsonb; result jsonb:='[]'; seen uuid[]:='{}';
begin
  for item in select x from jsonb_array_elements(items) x loop
    if jsonb_typeof(item) is distinct from 'object' or item-array['entry_id','reasoning','evidence_refs','skip']<>'{}'
      or coalesce(item->>'entry_id','') !~* '^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$'
      or jsonb_typeof(item->'reasoning') is distinct from 'string' or length(btrim(item->>'reasoning')) not between 1 and 500
      or (item ? 'skip' and item->'skip'<>'true')
      or not private.thematic_citations(evidence,item->'evidence_refs',1,6) then
      raise exception 'Invalid proposed journey change' using errcode='22023';
    end if;
    select * into e from public.reading_path_entries where id=(item->>'entry_id')::uuid and path_id=path and selection<>'skipped';
    if e.id is null or e.id=any(seen) or (not (item ? 'skip') and btrim(item->>'reasoning') is not distinct from e.reasoning)
      or (item ? 'skip' and exists(select 1 from private.thematic_path_revisions h
        cross join lateral jsonb_array_elements(h.payload->'updates') x
        where h.path_id=path and h.status='declined' and x->>'entry_id'=e.id::text and x->'skip'='true')) then
      raise exception 'Unknown, excluded, declined, duplicate or unchanged entry' using errcode='22023';
    end if;
    facts:=private.thematic_book_facts(e.book_id,e.work_key);
    seen:=array_append(seen,e.id);
    result:=result||jsonb_build_array(item||jsonb_build_object('book',facts,'previous_reasoning',e.reasoning,'reasoning',btrim(item->>'reasoning')));
  end loop;
  return result;
end $$;


create or replace function private.thematic_path_card(u uuid,p public.reading_paths,p_detail boolean) returns jsonb
language sql stable set search_path='' as $$
with members as (
  select distinct on (f.facts->'identity') e.id,e.position,e.selection,e.reasoning,e.reader_pinned, f.facts
  from public.reading_path_entries e
  cross join lateral (select private.thematic_book_facts(e.book_id,e.work_key) facts) f
  where e.path_id=p.id and e.user_id=u and f.facts is not null
  order by f.facts->'identity',(e.selection='skipped') desc,e.position
), entries as (
  select id,position,selection,reasoning,reader_pinned,private.thematic_entry(u,facts) book from members
), pending as (
  select h.id,h.payload,h.recorded_at from private.thematic_path_revisions h where h.path_id=p.id and h.status='pending'
)
select to_jsonb(p)-array['user_id','collection_key','kind'] || jsonb_build_object(
  'progress',jsonb_build_object('read',(select count(*) from entries where (book->>'completed')::boolean),
    'total',(select count(*) from entries where selection<>'skipped' or (book->>'completed')::boolean)),
  'pending_id',(select id from pending)) || case when p_detail then jsonb_build_object(
  'entries',(select coalesce(jsonb_agg(to_jsonb(e)||jsonb_build_object('book',private.thematic_display_book(u,e.book)) order by position),'[]') from entries e),
  'order_warnings',private.thematic_order_issues(u,(select coalesce(jsonb_agg(to_jsonb(e) order by position),'[]') from entries e),true),
  'reading_order',private.reading_order_for_books(u,array(select (book->>'book_id')::uuid from entries
    where selection<>'skipped' and book->>'reading_state'='upcoming')),
  'history',(select coalesce(jsonb_agg(to_jsonb(h) order by h.recorded_at desc,h.id),'[]') from (
    select id,action,recorded_at,payload->>'reason' reason from private.thematic_path_revisions
    where path_id=p.id and status='applied' order by recorded_at desc,id limit 12) h),
  'proposal',(select jsonb_build_object('id',id,'reason',payload->'reason','recorded_at',recorded_at,
    'insert_before',payload->'insert_before','before_title',(select e.book->>'title' from entries e
      where e.id=nullif(payload->>'insert_before','')::uuid),
    'entries',(select coalesce(jsonb_agg((x-'book') || jsonb_build_object('book',private.thematic_display_book(u,private.thematic_entry(u,
      private.thematic_book_facts((x#>>'{book,book_id}')::uuid,x#>>'{book,work_key}')))) order by ord),'[]')
      from jsonb_array_elements(payload->'entries') with ordinality a(x,ord)),
    'updates',payload->'updates') from pending))
  else '{}'::jsonb end;
$$;


create or replace function private.publish_thematic_path(p_owner uuid,p_request_key text,p_topic text,p_path uuid,
  p_expected_revision integer,p_evidence_revision text,p_proposal jsonb) returns jsonb
language plpgsql set search_path='' as $$
declare p public.reading_paths; prior private.thematic_path_revisions; evidence jsonb; items jsonb; rationale_updates jsonb;
  envelope jsonb; added uuid; evidence_hash text; anchor uuid; ordered jsonb; baseline jsonb; reviewed jsonb; new_issues jsonb;
begin
  if p_owner is distinct from private.up_next_connector_owner() then raise exception 'Owner mismatch' using errcode='42501'; end if;
  if coalesce(p_request_key,'') !~ '^[A-Za-z0-9][A-Za-z0-9:._/-]{0,159}$'
    or coalesce(p_topic,'') !~ '^[a-z0-9]+(-[a-z0-9]+)*$' or length(p_topic)>80
    or coalesce(p_evidence_revision,'') !~ '^[0-9a-f]{64}$'
    or p_expected_revision is null or p_expected_revision<0
    or jsonb_typeof(p_proposal) is distinct from 'object' or octet_length(p_proposal::text)>24000
    or p_proposal-array['title','description','reason','evidence_refs','entries','updates','insert_before']<>'{}'
    or jsonb_typeof(p_proposal->'reason') is distinct from 'string'
    or coalesce(length(btrim(p_proposal->>'reason')),0) not between 1 and 800
    or jsonb_typeof(p_proposal->'entries') is distinct from 'array'
    or (p_proposal ? 'insert_before' and (p_path is null or jsonb_array_length(p_proposal->'entries')=0 or
      coalesce(p_proposal->>'insert_before','') !~ '^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$'))
    or (p_proposal ? 'updates' and jsonb_typeof(p_proposal->'updates') is distinct from 'array') then
    raise exception 'Invalid thematic proposal' using errcode='22023';
  end if;
  if (p_path is null and (p_expected_revision<>0 or p_proposal ? 'updates'
      or jsonb_typeof(p_proposal->'title') is distinct from 'string' or coalesce(length(btrim(p_proposal->>'title')),0) not between 1 and 100
      or jsonb_typeof(p_proposal->'description') is distinct from 'string' or coalesce(length(btrim(p_proposal->>'description')),0) not between 1 and 800
      or jsonb_array_length(p_proposal->'entries') not between 2 and 12))
    or (p_path is not null and (p_proposal ?| array['title','description']
      or jsonb_array_length(p_proposal->'entries')+coalesce(jsonb_array_length(p_proposal->'updates'),0) not between 1 and 6)) then
    raise exception 'Invalid new journey or revision fields' using errcode='22023';
  end if;
  if not pg_try_advisory_xact_lock(hashtextextended('thematic-path:'||p_owner,0)) then
    return jsonb_build_object('status','busy');
  end if;
  envelope:=jsonb_build_array(p_topic,p_path,p_expected_revision,p_evidence_revision,p_proposal);
  select h.* into prior from private.thematic_path_revisions h join public.reading_paths existing on existing.id=h.path_id
    where existing.user_id=p_owner and h.request_key=p_request_key;
  if found then
    if prior.payload->'request' is distinct from envelope then raise exception 'Request key already used' using errcode='22023'; end if;
    return jsonb_build_object('status','duplicate','path_id',prior.path_id,'proposal_id',prior.id,'proposal_status',prior.status);
  end if;
  begin
    lock table private.app_state,public.librarian_context_evidence,public.reading_feedback,public.reading_sessions,
      public.books,public.authors,public.book_authors,public.collection_catalogue_books,public.recommendations,
      public.recommendation_assessments,public.recommendation_readings,public.recommendation_outcomes,public.library_entries in share mode nowait;
  exception when lock_not_available then return jsonb_build_object('status','busy'); end;
  if p_owner is distinct from private.up_next_connector_owner() then raise exception 'Owner mismatch' using errcode='42501'; end if;
  evidence:=private.thematic_path_evidence(p_owner,p_topic,clock_timestamp());
  evidence_hash:=private.recommendation_hash(evidence);
  if evidence_hash<>p_evidence_revision then return jsonb_build_object('status','stale'); end if;
  if not private.thematic_citations(evidence,p_proposal->'evidence_refs',2,12) then
    raise exception 'Cite two to twelve distinct snapshot references' using errcode='22023';
  end if;
  if not private.thematic_supported(evidence,p_proposal->'evidence_refs') then
    return jsonb_build_object('status','insufficient_evidence');
  end if;
  if p_path is null then
    select * into p from public.reading_paths where user_id=p_owner and kind='thematic'
      and topic_key=p_topic order by updated_at desc,id limit 1;
    if found and (p.state<>'proposed' or exists(select 1 from private.thematic_path_revisions h
      where h.path_id=p.id and h.status='pending' and h.evidence->>'revision'=evidence_hash
        and h.recorded_at>clock_timestamp()-interval '30 days')) then
      return jsonb_build_object('status','existing_path','path_id',p.id);
    end if;
    if p.id is null and (select count(*) from public.reading_paths where user_id=p_owner and kind='thematic' and state<>'archived')>=12 then
      return jsonb_build_object('status','path_limit');
    end if;
  else
    select * into p from public.reading_paths where id=p_path and user_id=p_owner and kind='thematic' and topic_key=p_topic;
    if p.id is null or p.state<>'accepted' or p.revision<>p_expected_revision then return jsonb_build_object('status','stale'); end if;
    if exists(select 1 from private.thematic_path_revisions h where h.path_id=p.id and h.status='pending'
      and h.evidence->>'revision'=evidence_hash and h.recorded_at>clock_timestamp()-interval '30 days') then
      return jsonb_build_object('status','pending_review','path_id',p.id);
    end if;
    if (select count(*) from jsonb_array_elements(private.thematic_order_members(p_owner,p.id)) m
      where m->>'selection'<>'skipped' and m#>>'{book,reading_state}'='upcoming')+jsonb_array_length(p_proposal->'entries')>40 then
      return jsonb_build_object('status','entry_limit');
    end if;
  end if;
  items:=private.thematic_entries(p_owner,p.id,p_proposal->'entries',evidence);
  if exists(select 1 from jsonb_array_elements(items) x where private.thematic_work_excluded(p_owner,x->'book')) then
    return jsonb_build_object('status','excluded');
  end if;
  anchor:=(p_proposal->>'insert_before')::uuid;
  baseline:=private.thematic_order_members(p_owner,p.id);
  rationale_updates:=private.thematic_reason_updates(p.id,coalesce(p_proposal->'updates','[]'),evidence);
  reviewed:=private.thematic_sequence_after_review(baseline,rationale_updates);
  if reviewed is null then return jsonb_build_object('status','position_protected'); end if;
  ordered:=private.thematic_insert_sequence(p_owner,reviewed,items,anchor);
  if ordered is null then return jsonb_build_object('status','stale','reason','insertion_anchor_changed'); end if;
  new_issues:=private.thematic_order_issues(p_owner,ordered);
  if not private.thematic_order_issues(p_owner,baseline) @> new_issues then
    return jsonb_build_object('status','dependency_blocked','warnings',new_issues);
  end if;
  if p.id is null then
    insert into public.reading_paths(user_id,kind,topic_key,title,description,origin_reason,state)
    values(p_owner,'thematic',p_topic,btrim(p_proposal->>'title'),btrim(p_proposal->>'description'),btrim(p_proposal->>'reason'),'proposed')
    returning * into p;
  elsif p.state='proposed' then
    update public.reading_paths set title=btrim(p_proposal->>'title'),description=btrim(p_proposal->>'description'),
      origin_reason=btrim(p_proposal->>'reason'),updated_at=clock_timestamp() where id=p.id;
  end if;
  update private.thematic_path_revisions set status='superseded' where path_id=p.id and status='pending';
  insert into private.thematic_path_revisions(path_id,request_key,base_revision,action,status,payload,evidence)
  values(p.id,p_request_key,p.revision,'propose','pending',jsonb_build_object('request',envelope,'entries',items,'updates',rationale_updates,
    'reason',btrim(p_proposal->>'reason'),'insert_before',anchor,'evidence_refs',p_proposal->'evidence_refs'),
    jsonb_build_object('revision',evidence_hash,'sources',evidence)) returning id into added;
  return jsonb_build_object('status','proposed','path_id',p.id,'proposal_id',added,'revision',p.revision);
end $$;


create or replace function private.change_thematic_path(p_path uuid,p_expected_revision integer,p_action text,
  p_proposal uuid,p_changes jsonb) returns jsonb
language plpgsql security definer set search_path='' as $$
declare u uuid:=auth.uid(); p public.reading_paths; pending private.thematic_path_revisions;
  items jsonb; e public.reading_path_entries; neighbour integer; direction integer;
  next_state text; next_status text:='superseded'; audit jsonb:='{}'; prior_focus uuid;
  baseline jsonb; reviewed jsonb; ordered jsonb; warnings jsonb; changed_warnings jsonb; dependency uuid;
begin
  if u is null or not private.is_owner() then raise exception 'Not authorized' using errcode='42501'; end if;
  if coalesce(p_action,'') not in ('accept','decline','edit','pause','resume','archive','focus','acknowledge')
    or p_expected_revision is null or p_expected_revision<0
    or (p_action in ('accept','decline'))<>(p_proposal is not null)
    or jsonb_typeof(p_changes) is distinct from 'object' or octet_length(p_changes::text)>5000
    or (p_action not in ('edit','acknowledge') and p_changes<>'{}') then
    raise exception 'Invalid thematic path decision' using errcode='22023';
  end if;
  perform pg_advisory_xact_lock(hashtextextended('thematic-path:'||u,0));
  select * into p from public.reading_paths where id=p_path and user_id=u and kind='thematic' for update;
  if p.id is null or p.revision<>p_expected_revision or p.state='archived' then return jsonb_build_object('status','stale'); end if;
  select * into pending from private.thematic_path_revisions where path_id=p.id and status='pending';
  if p_action in ('accept','decline') and (pending.id is distinct from p_proposal or pending.base_revision<>p.revision) then
    return jsonb_build_object('status','stale');
  end if;

  next_state:=p.state;
  if p_action in ('accept','edit','acknowledge') then
    begin
      lock table public.reading_sessions,public.library_entries in share mode nowait;
    exception when lock_not_available then return jsonb_build_object('status','busy'); end;
  end if;
  case p_action
    when 'focus' then
      if p.state<>'accepted' then return jsonb_build_object('status','stale'); end if;
      if p.current_focus then return jsonb_build_object('status','unchanged'); end if;
      select id into prior_focus from public.reading_paths where user_id=u and current_focus;
      update public.reading_paths set current_focus=false,revision=revision+1 where id=prior_focus;
      -- Focus is a presentation choice. Keep an existing review actionable.
      update private.thematic_path_revisions set base_revision=base_revision+1
        where path_id in (prior_focus,p.id) and status='pending';
      p.current_focus:=true;
    when 'acknowledge' then
      if p.state not in ('accepted','paused') then return jsonb_build_object('status','stale'); end if;
      if p_changes-array['dependency_id']<>'{}' or coalesce(p_changes->>'dependency_id','') !~ '^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$' then
        raise exception 'Choose a reading order warning' using errcode='22023';
      end if;
      dependency:=(p_changes->>'dependency_id')::uuid;
      baseline:=private.thematic_order_members(u,p.id);
      warnings:=private.reading_order_for_books(u,array(select (x#>>'{book,book_id}')::uuid
        from jsonb_array_elements(baseline) x where x->>'selection'<>'skipped' and x#>>'{book,reading_state}'='upcoming'));
      if not exists(select 1 from jsonb_array_elements(warnings) d where d->>'id'=dependency::text
        and d->>'level'<>'flexible' and not (d->>'completed')::boolean) then return jsonb_build_object('status','stale'); end if;
      insert into private.reading_order_overrides(user_id,dependency_id) values(u,dependency) on conflict do nothing;
      if not found then return jsonb_build_object('status','unchanged'); end if;
    when 'accept' then
      begin
        lock table private.app_state,public.librarian_context_evidence,public.reading_feedback,public.reading_sessions,
          public.books,public.authors,public.book_authors,public.collection_catalogue_books,public.recommendations,
          public.recommendation_assessments,public.recommendation_readings,public.recommendation_outcomes in share mode nowait;
      exception when lock_not_available then return jsonb_build_object('status','busy'); end;
      if not private.is_owner() then raise exception 'Not authorized' using errcode='42501'; end if;
      if pending.recorded_at<=clock_timestamp()-interval '30 days'
        or pending.evidence->>'revision'<>private.recommendation_hash(private.thematic_path_evidence(u,p.topic_key,clock_timestamp())) then
        return jsonb_build_object('status','stale','reason','evidence_changed');
      end if;
      items:=private.thematic_entries(u,p.id,pending.payload->'entries');
      if items is null or exists(select 1 from jsonb_array_elements(pending.payload->'updates') x
        left join public.reading_path_entries member on member.id=(x->>'entry_id')::uuid and member.path_id=p.id
        where member.id is null
          or private.thematic_book_facts(member.book_id,member.work_key)->'identity' is distinct from x#>'{book,identity}') then
        return jsonb_build_object('status','stale','reason','identity_changed');
      end if;
      if exists(select 1 from jsonb_array_elements(items) x where private.thematic_work_excluded(u,x->'book')) then
        return jsonb_build_object('status','stale','reason','book_excluded');
      end if;
      baseline:=private.thematic_order_members(u,p.id);
      reviewed:=private.thematic_sequence_after_review(baseline,pending.payload->'updates');
      if reviewed is null then return jsonb_build_object('status','stale','reason','position_protected'); end if;
      ordered:=private.thematic_insert_sequence(u,reviewed,items,(pending.payload->>'insert_before')::uuid);
      if ordered is null then return jsonb_build_object('status','stale','reason','insertion_anchor_changed'); end if;
      warnings:=private.thematic_order_issues(u,ordered);
      if not private.thematic_order_issues(u,baseline) @> warnings then
        return jsonb_build_object('status','dependency_blocked','warnings',warnings);
      end if;
      update public.reading_path_entries member set position=(x->>'position')::int
        from jsonb_array_elements(ordered) x where member.id=(x->>'id')::uuid and member.path_id=p.id
          and member.position<>(x->>'position')::int;
      insert into public.reading_path_entries(path_id,user_id,book_id,work_key,position,selection,reasoning)
        select p.id,u,(x#>>'{book,book_id}')::uuid,x#>>'{book,work_key}',(x->>'position')::int,'recommended',x->>'reasoning'
        from jsonb_array_elements(ordered) x where x->>'id' is null;
      update public.reading_path_entries member set reasoning=case when x->'skip'='true' then member.reasoning else x->>'reasoning' end,
        selection=case when x->'skip'='true' then 'skipped' else member.selection end
        from jsonb_array_elements(pending.payload->'updates') x where member.id=(x->>'entry_id')::uuid and member.path_id=p.id;
      next_state:='accepted'; next_status:='applied';
    when 'decline' then
      next_status:='declined';
      if p.state='proposed' then next_state:='archived'; end if;
    when 'pause' then
      if p.state<>'accepted' then return jsonb_build_object('status','stale'); end if;
      next_state:='paused';
    when 'resume' then
      if p.state<>'paused' then return jsonb_build_object('status','stale'); end if;
      next_state:='accepted';
    when 'archive' then next_state:='archived';
    when 'edit' then
      if p.state not in ('accepted','paused') then return jsonb_build_object('status','stale'); end if;
      if p_changes ? 'entry_id' then
        if p_changes-array['entry_id','direction','skipped','pinned','acknowledge']<>'{}'
          or num_nonnulls(p_changes->'direction',p_changes->'skipped',p_changes->'pinned')<>1
          or (p_changes ? 'acknowledge' and (not (p_changes ?| array['direction','skipped'])
            or jsonb_typeof(p_changes->'acknowledge') is distinct from 'array'
            or jsonb_array_length(p_changes->'acknowledge') not between 1 and 40))
          or coalesce(p_changes->>'entry_id','') !~* '^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$' then
          raise exception 'Choose an entry and one edit' using errcode='22023';
        end if;
        select * into e from public.reading_path_entries where id=(p_changes->>'entry_id')::uuid and path_id=p.id and user_id=u;
        if e.id is null then raise exception 'Unknown path entry' using errcode='22023'; end if;
        audit:=to_jsonb(e)-'user_id';
        baseline:=private.thematic_order_members(u,p.id);
        if p_changes ? 'pinned' then
          if jsonb_typeof(p_changes->'pinned') is distinct from 'boolean' then
            raise exception 'Invalid pin' using errcode='22023';
          end if;
          if e.reader_pinned=(p_changes->>'pinned')::boolean then return jsonb_build_object('status','unchanged'); end if;
          update public.reading_path_entries set reader_pinned=(p_changes->>'pinned')::boolean where id=e.id;
        else
          if not exists(select 1 from jsonb_array_elements(baseline) x where x->>'id'=e.id::text
            and x#>>'{book,reading_state}' not in ('completed','current') and not (x#>>'{book,completed}')::boolean) then
            raise exception 'Completed and current books stay in place' using errcode='22023';
          end if;
          if p_changes ? 'skipped' then
            if jsonb_typeof(p_changes->'skipped') is distinct from 'boolean' then raise exception 'Invalid skip' using errcode='22023'; end if;
            select jsonb_agg(case when x->>'id'=e.id::text then x||jsonb_build_object(
              'selection',case when (p_changes->>'skipped')::boolean then 'skipped' else 'recommended' end) else x end order by ord)
              into ordered from jsonb_array_elements(baseline) with ordinality j(x,ord);
          else
            if coalesce(p_changes->>'direction','') not in ('-1','1') then raise exception 'Invalid move' using errcode='22023'; end if;
            direction:=(p_changes->>'direction')::integer;
            select (x->>'position')::int into neighbour from jsonb_array_elements(baseline) x
              where ((x->>'position')::int-e.position)*direction>0
              order by ((x->>'position')::int-e.position)*direction limit 1;
            if neighbour is null then return jsonb_build_object('status','unchanged'); end if;
            if not exists(select 1 from jsonb_array_elements(baseline) x where (x->>'position')::int=neighbour
              and x#>>'{book,reading_state}'='upcoming' and not (x#>>'{book,completed}')::boolean
              and x->>'selection'<>'skipped' and not (x->>'reader_pinned')::boolean) then
              return jsonb_build_object('status','position_protected');
            end if;
            select jsonb_agg(x order by case (x->>'position')::int when e.position then neighbour when neighbour then e.position
              else (x->>'position')::int end) into ordered from jsonb_array_elements(baseline) x;
          end if;
          warnings:=private.thematic_order_issues(u,baseline,true);
          select coalesce(jsonb_agg(d),'[]') into changed_warnings from jsonb_array_elements(private.thematic_order_issues(u,ordered,true)) d
            where not warnings @> jsonb_build_array(d);
          if changed_warnings<>'[]' then
            if not coalesce(p_changes->'acknowledge','[]') @> (select jsonb_agg(x->'id') from jsonb_array_elements(changed_warnings) x) then
              return jsonb_build_object('status','confirm_reading_order','warnings',changed_warnings);
            end if;
            insert into private.reading_order_overrides(user_id,dependency_id)
              select u,(x->>'id')::uuid from jsonb_array_elements(changed_warnings) x on conflict do nothing;
          end if;
          if p_changes ? 'skipped' then
            update public.reading_path_entries set selection=case when (p_changes->>'skipped')::boolean then 'skipped' else 'recommended' end where id=e.id;
          else
            update public.reading_path_entries set position=case when id=e.id then neighbour else e.position end,
              reader_pinned=reader_pinned or id=e.id where path_id=p.id and position in (e.position,neighbour);
          end if;
        end if;
      else
        if p_changes-array['title','description']<>'{}' or p_changes='{}'
          or (p_changes ? 'title' and (jsonb_typeof(p_changes->'title') is distinct from 'string' or length(btrim(p_changes->>'title')) not between 1 and 100))
          or (p_changes ? 'description' and (jsonb_typeof(p_changes->'description') is distinct from 'string' or length(btrim(p_changes->>'description')) not between 1 and 800)) then
          raise exception 'Invalid title or description' using errcode='22023';
        end if;
        audit:=jsonb_build_object('title',p.title,'description',p.description);
        p.title:=coalesce(btrim(p_changes->>'title'),p.title);
        p.description:=coalesce(btrim(p_changes->>'description'),p.description);
      end if;
  end case;
  if p_action='acknowledge' then
    return jsonb_build_object('status','applied','path',private.thematic_path_card(u,p,true));
  end if;
  if p_action<>'focus' and pending.id is not null then update private.thematic_path_revisions set status=next_status where id=pending.id; end if;
  insert into private.thematic_path_revisions(path_id,base_revision,action,status,proposal_id,payload)
  values(p.id,p.revision,p_action,'applied',pending.id,jsonb_build_object('before_state',p.state,
    'state',next_state,'before',audit,'changes',p_changes));
  update public.reading_paths set title=p.title,description=p.description,state=next_state,
    current_focus=p.current_focus and next_state='accepted',
    revision=p.revision+1,
    updated_at=clock_timestamp() where id=p.id returning * into p;
  return jsonb_build_object('status','applied','path',private.thematic_path_card(u,p,true));
end $$;

create function private.thematic_timeline(u uuid,p_path uuid) returns jsonb
language sql stable set search_path='' as $$
with members as materialized (
  select distinct on (x#>'{book,identity}') x
  from jsonb_array_elements(private.thematic_order_members(u,p_path)) x
  where x->'book'<>'null'
  order by x#>'{book,identity}',(x->>'selection'='skipped') desc,(x->>'position')::int
), included as materialized (
  select x from members where x->>'selection'<>'skipped' or coalesce((x#>>'{book,completed}')::boolean,false)
), shown as (
  (select x,0 segment from included where (x#>>'{book,completed}')::boolean and x#>>'{book,reading_state}'<>'current'
    order by (x->>'position')::int desc limit 12)
  union all
  (select x,case when x#>>'{book,reading_state}'='current' then 1 else 2 end segment from included
    where x#>>'{book,reading_state}'='current' or
      (not (x#>>'{book,completed}')::boolean and x#>>'{book,reading_state}' in ('upcoming','paused'))
    order by (x#>>'{book,reading_state}'='current') desc,(x->>'position')::int limit 13)
)
select jsonb_build_object('outside_current',exists(select 1 from public.reading_sessions s
    where s.user_id=u and s.status='Reading') and not exists(select 1 from shown where segment=1),
  'progress',(select jsonb_build_object('read',count(*) filter(where (x#>>'{book,completed}')::boolean),'total',count(*)) from included),
  'entries',coalesce((select jsonb_agg((x-'book')||jsonb_build_object('book',
    private.thematic_display_book(u,x->'book',false))
    order by segment,(x->>'position')::int) from shown
    ),'[]'),
  'order_warnings',(select coalesce(jsonb_agg(d-'sources'),'[]')
    from jsonb_array_elements(private.reading_order_for_books(u,array(
      select (x#>>'{book,book_id}')::uuid from shown where segment=2))) d
    where d->>'level'<>'flexible' and not (d->>'completed')::boolean and not (d->>'overridden')::boolean));
$$;

create or replace function private.read_thematic_paths(p_path uuid) returns jsonb
language plpgsql stable security definer set search_path='' as $$
declare u uuid:=auth.uid(); featured uuid;
begin
  if u is null or not private.is_owner() then raise exception 'Not authorized' using errcode='42501'; end if;
  if p_path is not null then
    return (select private.thematic_path_card(u,p,true) from public.reading_paths p
      where p.user_id=u and p.kind='thematic' and p.id=p_path);
  end if;
  select p.id into featured from public.reading_paths p where p.user_id=u and p.kind='thematic' and p.state='accepted'
    order by p.current_focus desc,p.updated_at desc,p.id limit 1;
  return (with summary as materialized (
    select p,case when p.id=featured then private.thematic_timeline(u,p.id) end timeline
    from public.reading_paths p where p.user_id=u and p.kind='thematic'
  ) select coalesce(jsonb_agg(case when timeline is null then private.thematic_path_card(u,p,false)
    else to_jsonb(p)-array['user_id','collection_key','kind']||jsonb_build_object('timeline',timeline-'progress','progress',timeline->'progress',
      'pending_id',(select id from private.thematic_path_revisions h where h.path_id=(p).id and h.status='pending')) end
    order by ((p).state='archived'),(p).current_focus desc,(p).updated_at desc,(p).id),'[]') from summary);
end $$;

create function private.up_next_prerequisites_met(u uuid,book uuid) returns boolean
language sql stable security definer set search_path='' as $$
  select case when u is distinct from (select owner_user_id from private.app_state where singleton) then false
    when session_user<>'postgres' and auth.uid() is distinct from u and coalesce(auth.jwt()->>'role','')<>'service_role' then false
    else not exists(select 1 from jsonb_array_elements(private.reading_order_for_books(u,array[book])) d
      where d->>'level'='essential' and not (d->>'overridden')::boolean and not (d->>'completed')::boolean) end;
$$;

create function private.up_next_blocked_books(u uuid) returns uuid[]
language sql stable security definer set search_path='' as $$
  select case when u is distinct from (select owner_user_id from private.app_state where singleton)
    or (session_user<>'postgres' and auth.uid() is distinct from u and coalesce(auth.jwt()->>'role','')<>'service_role')
    then '{}'::uuid[]
    else array(select distinct (d->>'dependent_id')::uuid
      from jsonb_array_elements(private.reading_order_for_books(u,null)) d
      where d->>'level'='essential' and not (d->>'overridden')::boolean and not (d->>'completed')::boolean) end;
$$;

create function private.up_next_journey_candidates(u uuid) returns uuid[]
language sql stable set search_path='' as $$
with hints as (
  select coalesce(e.book_id,(private.thematic_book_facts(null,e.work_key)->>'book_id')::uuid) book_id,p.current_focus focused,
    p.created_at hinted_at
  from public.reading_paths p join public.reading_path_entries e on e.path_id=p.id and e.user_id=u
  where p.user_id=u and p.kind='thematic' and p.state='accepted' and e.selection<>'skipped'
  union all
  select (x->>'book_id')::uuid,false,r.recorded_at
  from (
    select result,recorded_at from private.librarian_discovery_receipts
    where user_id=u and recorded_at>statement_timestamp()-interval '30 days'
    order by recorded_at desc,scope limit 12
  ) r cross join lateral jsonb_array_elements(r.result->'candidates') x
  where x->>'status'='registered'
), active as (
  select h.book_id,bool_or(h.focused) focused,max(h.hinted_at) hinted_at
  from hints h join public.library_entries l on l.user_id=u and l.book_id=h.book_id
  where l.overall_status in ('Owned - Unread','Paused','Wishlist','Recommended')
    and l.ownership_status in ('Owned','Borrowed')
  group by h.book_id
)
select array(select book_id from active order by focused desc,hinted_at desc,book_id limit 8);
$$;

revoke all on function private.thematic_timeline(uuid,uuid),private.up_next_prerequisites_met(uuid,uuid),
  private.up_next_journey_candidates(uuid),private.up_next_blocked_books(uuid) from public,anon,authenticated,service_role;
grant execute on function private.up_next_blocked_books(uuid) to authenticated,service_role;


create or replace function private.next_read_candidates(u uuid) returns jsonb
language sql stable set search_path='' as $$
with intent as (
  select * from public.next_read_intents where user_id=u and state='active'
), recent as (
  select b.title as current_title,b.primary_genre, rs.total_pages, rs.current_page, rs.id, rs.started_at, rs.last_progress_at
  from public.reading_sessions rs join public.books b on b.id=rs.book_id
  where rs.user_id=u and rs.status in ('Reading','Completed','DNF','Paused')
  order by (rs.id=(select source_session_id from intent)) desc nulls last,
    coalesce(rs.completed_at,rs.started_at,rs.created_at) desc,rs.id limit 3
), progress as (
  -- Conservative estimate from at least two recent progress samples in the source session.
  select case when max(pl.page)>min(pl.page) and max(pl.logged_at)>min(pl.logged_at)
    then current_date + ceil(greatest(0,max(r.total_pages)-max(pl.page)) /
      ((max(pl.page)-min(pl.page)) / greatest(1,extract(epoch from max(pl.logged_at)-min(pl.logged_at))/86400)))::integer
    end as estimated_finish_on
  from recent r join public.progress_logs pl on pl.session_id=r.id and pl.user_id=u
  where r.id=(select id from recent limit 1) and pl.logged_at>=now()-interval '21 days'
), taste_labels as materialized (
  select private.planner_labels(regexp_split_to_array(dimension,' / ')) labels,
    case direction when 'Positive' then 1 when 'Negative' then -1 else 0 end weight
  from public.taste_profile where user_id=u and confidence in ('High','Medium')
), feedback_labels as materialized (
  select private.planner_labels(regexp_split_to_array(aspect,' / ')) labels,
    case sentiment when 'Positive' then 1 when 'Negative' then -1 else 0 end weight
  from public.reading_feedback where user_id=u and generalisable=true and evidence_strength='Strong'
), base as (
  select le.book_id,b.title,b.fiction_nonfiction,b.primary_genre,b.themes_tags,
    private.planner_labels(b.themes_tags || array[b.primary_genre,b.fiction_nonfiction]) labels,
    coalesce(le.total_pages,ed.page_count) pages,le.ownership_status,le.expected_available_on,
    le.reading_priority,q.source,q.locked,q.position old_position,
    fit.score match_score_10,fit.confidence match_confidence,fit.source compatibility_source,
    r.recommendation_strength,r.user_interest,
    (select max(ev.occurred_at) from public.library_events ev where ev.user_id=u and ev.book_id=le.book_id
      and (ev.event_type in ('book_received','book_acquired','purchase_received') or
        (ev.event_type='ownership_changed' and ev.payload->>'ownership_status'='Owned'
          and coalesce(ev.payload->>'previous_ownership_status','')<>'Owned'))) acquired_at,
    (select max(ev.occurred_at) from public.library_events ev where ev.user_id=u and ev.book_id=le.book_id and ev.event_type='purchase_ordered') ordered_at
  from public.library_entries le join public.books b on b.id=le.book_id
  left join public.editions ed on ed.id=coalesce(le.current_edition_id,b.reference_edition_id)
  left join public.up_next_queue q on q.user_id=u and q.book_id=le.book_id
  left join lateral (select rec.* from public.recommendations rec where rec.user_id=u and rec.book_id=le.book_id
    order by rec.date_recommended desc nulls last,rec.created_at desc,rec.id limit 1) r on true
  cross join lateral private.up_next_compatibility(r,u) fit
  where le.user_id=u and le.overall_status in ('Owned - Unread','Wishlist','Recommended','Paused')
    and not exists(select 1 from public.reading_sessions rs where rs.user_id=u and rs.book_id=le.book_id and rs.status='Reading')
    and coalesce(r.user_interest,'') not in ('Not Interested','Dismissed')
    and coalesce(r.recommendation_status,'') not in ('Not Interested','Dismissed','Rejected')
    and not exists(select 1 from public.up_next_exclusions x where x.user_id=u and x.book_id=le.book_id)
), signals as (
  select base.*, i.id intent_id,
    coalesce(book_id=any(i.deferred_book_ids),false) deferred,
    coalesce(book_id=any(i.desired_book_ids),false) desired,
    -- Conflicts form a rule tier. Purchase and recommendation scores cannot erase them.
    (case when i.fiction_nonfiction is not null and base.fiction_nonfiction is not null and i.fiction_nonfiction<>base.fiction_nonfiction then 1 else 0 end
      + case when labels && private.planner_labels(i.avoided_genres || i.avoided_styles) then 1 else 0 end
      + case when pages>i.preferred_max_pages then 1 else 0 end
      + case when i.prefer_shorter and pages>=(select total_pages from recent limit 1) then 1 else 0 end) conflicts,
    (case when i.fiction_nonfiction=base.fiction_nonfiction then 1 else 0 end
      + case when labels && private.planner_labels(i.preferred_genres) then 1 else 0 end
      + case when labels && private.planner_labels(i.desired_styles) then 1 else 0 end
      + case when pages<=i.preferred_max_pages then 1 else 0 end
      + case when i.prefer_shorter and pages<(select total_pages from recent limit 1) then 1 else 0 end) appetite_matches,
    coalesce(base.source='Manual' or reading_priority='High' or user_interest in ('Very High','High','Want to Read','Read Soon'),false) soon,
    coalesce((select sum(tp.weight) from taste_labels tp where base.labels && tp.labels),0) taste_signal,
    coalesce((select sum(rf.weight) from feedback_labels rf where base.labels && rf.labels),0) feedback_signal,
    case when primary_genre is not null and exists(select 1 from recent)
      and not exists(select 1 from recent where private.planner_labels(array[recent.primary_genre]) && private.planner_labels(array[base.primary_genre]))
      then case when i.change_of_pace then 2 else 1 end else 0 end contrast,
    case when ownership_status in ('Owned','Borrowed') then 2
      when ownership_status='On Order' and expected_available_on<=(select estimated_finish_on from progress) then 1 else 0 end availability,
    case when ownership_status='Owned' then greatest(0,1-extract(epoch from now()-acquired_at)/3888000.0) else 0 end acquisition_signal
  from base left join intent i on true
), ranked as (
 select signals.*,
   case when deferred then 3 when conflicts>0 then 2 when desired or appetite_matches>0 then 0 else 1 end appetite_tier,
   greatest(0,least(5,floor(coalesce(match_score_10,5)/2)+greatest(-1,least(1,taste_signal+feedback_signal)))) compatibility_band,
   case when ownership_status='On Order' then 1 else 0 end order_signal,
   case when recommendation_strength='Wildcard' then 1 else 0 end wildcard,
   -- Availability exceptions depend on the reader's intent, not a compatibility score.
   (not deferred and conflicts=0 and desired and (soon or appetite_matches>=3)) exceptional_unowned,
   round(greatest(1,least(10,
     6.0 + appetite_matches * 0.48 - conflicts * 1.25
     - case when deferred then 2 else 0 end
     + case when desired then 0.45 else 0 end + case when soon then 0.3 else 0 end
     + greatest(-0.4,least(0.4,(taste_signal+feedback_signal)*0.12))
     + contrast*0.22 + case availability when 2 then 0.4 when 1 then 0.15 else -0.25 end
     + acquisition_signal*0.12 + (coalesce(match_score_10,5)-5)*0.1
   ))::numeric,1) next_fit,
   (case when deferred then
       'You have set '||title||' aside for this reading transition, so its '
       ||coalesce(lower(primary_genre),'subject')||' direction can wait until you are ready to reconsider it. '
       ||'Keeping it in the wider plan preserves that interest without letting it displace a book you want immediately.'
     when conflicts>0 then
       'You still have a reason to keep '||title||' in mind'
       ||case when desired then ' because you explicitly want to read it' else '' end
       ||', but it cuts against your current appetite after '
       ||coalesce((select current_title from recent limit 1),'your current book')||'. '
       ||case when pages>(select total_pages from recent limit 1) then 'Its longer commitment would work better once you want another substantial read.'
         when fiction_nonfiction='Fiction' and (select fiction_nonfiction from intent limit 1)='Nonfiction'
           then 'It can wait until you feel ready to return to fiction.'
         else 'It may fit better once this temporary change of pace has passed.' end
       ||case when themes_tags[1] is not null then ' Its focus on '||lower(themes_tags[1])||' still makes it worth revisiting.' else '' end
     when intent_id is not null then
       'After '||coalesce((select current_title from recent limit 1),'your current book')||', '
       ||title||' moves into '||coalesce(lower(primary_genre),lower(fiction_nonfiction),'a different subject')
       ||case when themes_tags[1] is not null then ', with a focus on '||lower(themes_tags[1]) else '' end
       ||'. '
       ||case when desired then 'You named it as a book you want to read next.'
         when labels && private.planner_labels((select preferred_genres || desired_styles from intent))
           then 'Its recorded genres or themes match part of your current request.'
         when fiction_nonfiction=(select fiction_nonfiction from intent)
           then 'It matches your current preference for '||lower(fiction_nonfiction)||'.'
         when appetite_matches>0 then 'Its length fits your current request.'
         else 'It is an option from your library alongside the closer matches.' end
       ||case when contrast>0 and (select change_of_pace from intent) then ' It also offers the change of pace you asked for.' else '' end
       ||case when feedback_signal>0 then ' Your previous reading feedback supports this subject.'
         when taste_signal>0 then ' Your established taste supports this subject.' else '' end
     else
       title||' explores '||coalesce(lower(primary_genre),lower(fiction_nonfiction),'a fresh direction')
       ||case when themes_tags[1] is not null then ' through '||lower(themes_tags[1]) else '' end||'. '
       ||case when contrast>0 then 'That offers a clear change from your recent reading, which makes it timely in the current sequence.'
         else 'It fits the current reading sequence and remains a practical option for an upcoming slot.' end
       ||case when soon then ' You have also marked this book as a priority, making it more than a general recommendation.'
         when taste_signal+feedback_signal>0 then ' Your established taste and reading feedback support the choice without deciding the immediate order alone.'
         else ' Its place here reflects the wider reading context rather than recommendation strength by itself.' end
       ||case when ownership_status='On Order' and availability=0 then ' Arrival is still uncertain, so it remains a later possibility.' else '' end
   end) reason
 from signals
)
select coalesce(jsonb_agg(to_jsonb(ranked) order by appetite_tier,
  (appetite_tier=0 and desired) desc,appetite_matches desc,
  (desired or soon) desc,compatibility_band desc,contrast desc,availability desc,
  order_signal desc,acquisition_signal desc nulls last,match_score_10 desc nulls last,
  wildcard desc,old_position nulls last,book_id),'[]') from ranked
where desired or coalesce(locked,false) or book_id<>all((select private.up_next_blocked_books(u))::uuid[]);
$$;

create or replace function private.up_next_snapshot(u uuid,as_of timestamptz,deadline timestamptz default null) returns jsonb
language sql stable set search_path='' set timezone='UTC' as $$
with context as materialized (select private.up_next_context(u,as_of) data),
journey_hints as materialized (select private.up_next_journey_candidates(u) ids),
candidates as (
  select x,ord,b.synopsis,private.up_next_book_revision(b) metadata_revision,
    exists(select 1 from jsonb_array_elements(context.data->'observations') o
      where not (o->>'review_due')::boolean and o->>'stance'='seek'
      and (x->'labels') ? replace(o->>'topic_key','-',' ')) thematic_label
  from context, journey_hints, jsonb_array_elements(private.next_read_candidates(u)) with ordinality a(x,ord)
  join public.books b on b.id=(x->>'book_id')::uuid
  where not (x->>'deferred')::boolean or coalesce((x->>'locked')::boolean,false)
  order by ((x->>'desired')::boolean or (x->>'old_position') is not null) desc,((x->>'book_id')::uuid=any(journey_hints.ids)) desc,thematic_label desc,ord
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
      'compatibility_source',x->'compatibility_source','match_confidence',x->'match_confidence','desired',x->'desired','deferred',x->'deferred','locked',x->'locked')
      order by x->>'book_id') from candidates),'[]')) payload,
    coalesce(deadline,to_timestamp((floor(extract(epoch from as_of)/300)+6)*300)) expires_at
  from context
)
select payload || jsonb_build_object('expires_at',expires_at,
  'revision',encode(sha256(convert_to(jsonb_build_array(payload,expires_at)::text,'UTF8')),'hex'))
from snapshot;
$$;

create or replace function private.publish_librarian_up_next(p_owner uuid,p_request_key text,p_snapshot_revision text,
  p_snapshot_expires_at timestamptz,p_choices jsonb) returns jsonb
language plpgsql set search_path='' as $$
begin
  if p_owner is distinct from private.up_next_connector_owner() then
    raise exception 'Reading Room owner mismatch' using errcode='42501';
  end if;
  begin
    lock table public.recommendation_assessments,private.reading_order_dependencies,private.reading_order_overrides in share mode nowait;
  exception when lock_not_available then return jsonb_build_object('status','busy'); end;
  return private.publish_librarian_up_next_with_queue_locks(p_owner,p_request_key,p_snapshot_revision,p_snapshot_expires_at,p_choices);
end $$;
