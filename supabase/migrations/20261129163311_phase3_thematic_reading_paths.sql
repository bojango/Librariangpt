-- Keep collection-backed paths on their existing API and isolate thematic writes.
alter table public.reading_paths
  alter column collection_key drop not null,
  add column kind text not null default 'collection',
  add column topic_key text,
  add column title text,
  add column description text,
  add column origin_reason text,
  add column state text,
  add column revision integer not null default 0,
  add constraint reading_path_kind check (
    (kind='collection' and collection_key is not null and topic_key is null and title is null
      and description is null and origin_reason is null and state is null and revision=0)
    or (kind='thematic' and collection_key is null and topic_key is not null and title is not null
      and description is not null and origin_reason is not null and state is not null
      and state in ('proposed','accepted','paused','archived') and revision>=0));
create unique index reading_paths_open_topic_idx on public.reading_paths(user_id,topic_key)
  where kind='thematic' and state<>'archived';

alter table public.reading_path_entries
  drop constraint reading_path_entries_pkey,
  alter column work_key drop not null,
  add column id uuid not null default gen_random_uuid() primary key,
  add column book_id uuid references public.books(id) on delete cascade,
  add constraint reading_path_entry_identity check (num_nonnulls(work_key,book_id)=1),
  add unique(path_id,work_key),
  add unique(path_id,book_id);
create index reading_path_entries_book_idx on public.reading_path_entries(book_id) where book_id is not null;
alter table public.reading_path_entries drop constraint reading_path_entries_path_id_position_key,
  add constraint reading_path_entries_path_id_position_key unique(path_id,position) deferrable initially immediate;

drop policy owner_reading_paths on public.reading_paths;
drop policy owner_reading_path_entries on public.reading_path_entries;
create policy collection_path_access on public.reading_paths for all to authenticated
  using (kind='collection' and (select private.is_owner()) and user_id=(select auth.uid()))
  with check (kind='collection' and (select private.is_owner()) and user_id=(select auth.uid()));
create policy collection_path_entry_access on public.reading_path_entries for all to authenticated
  using ((select private.is_owner()) and user_id=(select auth.uid()) and exists (
    select 1 from public.reading_paths p where p.id=path_id and p.kind='collection'))
  with check ((select private.is_owner()) and user_id=(select auth.uid()) and book_id is null and exists (
    select 1 from public.reading_paths p where p.id=path_id and p.kind='collection'));

create table private.thematic_path_revisions (
  id uuid primary key default gen_random_uuid(),
  path_id uuid not null references public.reading_paths(id) on delete cascade,
  request_key text,
  base_revision integer not null,
  action text not null check (action in ('propose','accept','decline','edit','pause','resume','archive')),
  status text not null check (status in ('pending','applied','declined','superseded')),
  proposal_id uuid references private.thematic_path_revisions(id),
  payload jsonb not null,
  evidence jsonb,
  recorded_at timestamptz not null default clock_timestamp(),
  unique(request_key)
);
alter table private.thematic_path_revisions enable row level security;
revoke all on private.thematic_path_revisions from public,anon,authenticated,service_role;
create unique index thematic_path_pending_idx on private.thematic_path_revisions(path_id) where status='pending';
create index thematic_path_history_idx on private.thematic_path_revisions(path_id,recorded_at desc,id);

-- Resolve verified links first. Before a catalogue link exists, exact title and
-- authors also detect aliases. Never infer identity from title alone.
create function private.thematic_identity_text(value text) returns text
language sql immutable set search_path='' as $$
  select nullif(regexp_replace(lower(value),'[^[:alnum:]]+','','g'),'');
$$;

create function private.thematic_identity_authors(value text) returns text[]
language sql immutable set search_path='' as $$
  select array(select distinct name from (
    select private.thematic_identity_text(author) name from unnest(string_to_array(value,',')) author
  ) names where name is not null order by name);
$$;

create function private.thematic_book_facts(p_book uuid,p_work text) returns jsonb
language sql stable set search_path='' as $$
with work as (select * from public.collection_catalogue_books where key=p_work),
matches as (
  select b.id from work w join public.books b on private.thematic_identity_text(b.title)=private.thematic_identity_text(w.title)
  where p_book is null and w.book_id is null and cardinality(private.thematic_identity_authors(w.authors))>0
    and private.thematic_identity_authors(w.authors)=array(select distinct private.thematic_identity_text(a.name) name
      from public.book_authors ba join public.authors a on a.id=ba.author_id where ba.book_id=b.id order by name)
  limit 2
),
canonical as (
  select b.*,coalesce((select string_agg(a.name,', ' order by ba.author_order,a.id)
    from public.book_authors ba join public.authors a on a.id=ba.author_id where ba.book_id=b.id),'') authors
  from public.books b where b.id=coalesce(p_book,(select book_id from work),
    (select (array_agg(id))[1] from matches having count(*)=1))
)
select jsonb_build_object('book_id',b.id,'work_key',case when b.id is null then w.key end,
  'title',coalesce(b.title,w.title),'authors',coalesce(b.authors,w.authors),
  'fiction_nonfiction',b.fiction_nonfiction,'primary_genre',b.primary_genre,'themes',b.themes_tags,
  'cover_url',coalesce(b.cover_url_preferred,w.cover_url),'source_url',w.source_url,'publication_state',w.publication_state,
  'identity',case when cardinality(private.thematic_identity_authors(coalesce(b.authors,w.authors)))>0 then
    jsonb_build_array(private.thematic_identity_text(coalesce(b.title,w.title)),
      private.thematic_identity_authors(coalesce(b.authors,w.authors)))
    else jsonb_build_array(b.id,w.key) end)
from (select 1) seed left join canonical b on true left join work w on true
where b.id is not null or w.key is not null;
$$;

create function private.thematic_entry(u uuid,facts jsonb) returns jsonb
language sql stable set search_path='' as $$
with book as (select (facts->>'book_id')::uuid id),
life as (
  select (array_agg(s.status order by coalesce(s.started_at,s.created_at) desc,s.id desc))[1] latest_status,
    coalesce(bool_or(s.status='Completed'),false) completed
  from book join public.reading_sessions s on s.book_id=book.id and s.user_id=u
  where s.status in ('Reading','Paused','Completed','DNF')
)
select facts || jsonb_build_object('overall_status',l.overall_status,'ownership_status',l.ownership_status,
  'available_on',l.expected_available_on,'completed',life.completed or coalesce(l.overall_status='Read',false),
  'reading_state',case when coalesce(life.latest_status,case when l.overall_status='Currently Reading' then 'Reading' end)='Reading' then 'current'
    when coalesce(life.latest_status,l.overall_status)='Paused' then 'paused'
    when life.completed or l.overall_status='Read' then 'completed'
    when coalesce(life.latest_status,l.overall_status)='DNF' then 'stopped' else 'upcoming' end)
from book cross join life left join public.library_entries l on l.book_id=book.id and l.user_id=u;
$$;

create function private.thematic_path_evidence(u uuid,topic text,as_of timestamptz) returns jsonb
language sql stable set search_path='' set timezone='UTC' as $$
with context as (
  select 'context:'||e.id ref,
    case when e.source_kind='reading_feedback' then 'book:'||f.book_id else e.source_kind||':'||e.source_ref end source,
    e.stance='seek' and e.confidence in ('High','Medium') and e.evidence_strength in ('Moderate','Strong')
      and (e.basis='explicit' or e.established_at>as_of-interval '90 days') supports,
    e.stance='seek' and e.basis='explicit' and e.confidence='High' and e.evidence_strength='Strong' strong,
    e.stance='avoid' and e.basis='explicit' conflicts,
    jsonb_build_object('summary',e.summary,'basis',e.basis,'stance',e.stance,'strength',e.evidence_strength,
      'confidence',e.confidence,'established_at',e.established_at,'source_kind',e.source_kind,
      'source_ref',e.source_ref,'source_revision',e.source_revision) content
  from public.librarian_context_evidence e
  left join public.reading_feedback f on e.source_kind='reading_feedback' and f.id::text=e.source_ref and f.user_id=u
  where e.user_id=u and e.kind='thematic_interest' and private.recommendation_topics(array[e.topic_key]) @> array[topic]
    and e.stance<>'withdraw' and e.source_kind in ('conversation','reading_feedback')
    and (e.expires_at is null or e.expires_at>as_of)
    and (e.source_kind<>'reading_feedback' or f.updated_at=e.source_revision)
    and not exists(select 1 from public.librarian_context_evidence n where n.user_id=u and n.supersedes_id=e.id)
  order by (e.stance='avoid' and e.basis='explicit') desc,e.established_at desc,e.id limit 16
), feedback as (
  select 'feedback:'||f.id ref,'book:'||f.book_id source,
    f.generalisable and f.sentiment='Positive' and f.confidence in ('High','Medium')
      and f.evidence_strength in ('Moderate','Strong') supports,
    f.generalisable and f.sentiment='Positive' and f.confidence='High' and f.evidence_strength='Strong' strong,
    f.generalisable and f.sentiment in ('Mixed','Negative') and f.confidence in ('High','Medium')
      and f.evidence_strength in ('Strong','Moderate') conflicts,
    jsonb_build_object('book_id',f.book_id,'session_id',f.session_id,'revision',f.updated_at,
      'aspect',f.aspect,'sentiment',f.sentiment,'reader_words',left(f.user_feedback,500),
      'interpretation',left(f.preference_interpretation,400),'generalisable',f.generalisable,
      'strength',f.evidence_strength,'confidence',f.confidence) content
  from public.reading_feedback f where f.user_id=u
    and topic=any(private.recommendation_topics(regexp_split_to_array(f.aspect,' / ')))
  order by (f.generalisable and f.sentiment in ('Mixed','Negative')) desc nulls last,f.updated_at desc,f.id limit 16
), sessions as (
  select 'session:'||s.id ref,'book:'||s.book_id source,false supports,false strong,false conflicts,
    jsonb_build_object('book_id',s.book_id,'title',b.title,'status',s.status,'started_at',s.started_at,
      'completed_at',s.completed_at,'rating',s.user_rating_5,'prediction_id',rr.assessment_id,
      'outcome_id',o.id,'outcome_revision',o.revision,'actual',o.actual) content
  from public.reading_sessions s join public.books b on b.id=s.book_id
  left join lateral (select r.* from public.recommendation_readings r where r.user_id=u and r.session_id=s.id
    order by r.started_at desc nulls last,r.recommendation_id limit 1) rr on true
  left join lateral (select ro.id,ro.revision,ro.actual from public.recommendation_outcomes ro
    where ro.recommendation_id=rr.recommendation_id and ro.session_id=s.id and ro.user_id=u
    order by revision desc limit 1) o on true
  where s.user_id=u and s.status in ('Reading','Paused','Completed','DNF')
    and topic=any(private.recommendation_topics(b.themes_tags||array[b.primary_genre]))
  order by coalesce(s.completed_at,s.started_at,s.created_at) desc,s.id limit 12
), assessments as (
  select 'assessment:'||a.id ref,'book:'||r.book_id source,false supports,false strong,false conflicts,
    jsonb_build_object('recommendation_id',r.id,'book_id',r.book_id,'title',b.title,'themes',a.themes,
      'score',a.compatibility_score,'confidence',a.compatibility_confidence,
      'reason',left(a.compatibility_reason,400),'assessed_at',a.assessed_at) content
  from public.recommendations r join public.books b on b.id=r.book_id
  join lateral (select assessment.* from public.recommendation_assessments assessment
    where assessment.user_id=u and assessment.recommendation_id=r.id
    order by assessment.work_version desc limit 1) a on true
  where r.user_id=u and a.publisher='chatgpt_supabase_connector' and topic=any(private.recommendation_topics(a.themes))
    and coalesce(r.recommendation_status,'') not in ('Not Interested','Dismissed','Rejected')
    and coalesce(r.user_interest,'') not in ('Not Interested','Dismissed')
  order by a.assessed_at desc nulls last,a.id limit 12
), evidence as (
  select * from context union all select * from feedback union all select * from sessions union all select * from assessments
)
select coalesce(jsonb_agg(to_jsonb(evidence) order by ref),'[]') from evidence;
$$;

create function private.thematic_supported(evidence jsonb,refs jsonb) returns boolean
language sql immutable set search_path='' as $$
  select not exists(select 1 from jsonb_array_elements(evidence) e where (e->>'conflicts')::boolean)
    and count(distinct e->>'source') filter(where (e->>'supports')::boolean)>=2
    and coalesce(bool_or((e->>'strong')::boolean and (e->>'supports')::boolean),false)
  from jsonb_array_elements(evidence) e where refs ? (e->>'ref');
$$;

create function private.thematic_path_card(u uuid,p public.reading_paths,p_detail boolean) returns jsonb
language sql stable set search_path='' as $$
with members as (
  select distinct on (f.facts->'identity') e.id,e.position,e.selection,e.reasoning, f.facts
  from public.reading_path_entries e
  cross join lateral (select private.thematic_book_facts(e.book_id,e.work_key) facts) f
  where e.path_id=p.id and e.user_id=u and f.facts is not null
  order by f.facts->'identity',(e.selection='skipped') desc,e.position
), entries as (
  select id,position,selection,reasoning,private.thematic_entry(u,facts) book from members
), pending as (
  select h.id,h.payload,h.recorded_at from private.thematic_path_revisions h where h.path_id=p.id and h.status='pending'
)
select to_jsonb(p)-array['user_id','collection_key','kind'] || jsonb_build_object(
  'progress',jsonb_build_object('read',(select count(*) from entries where (book->>'completed')::boolean),
    'total',(select count(*) from entries where selection<>'skipped' or (book->>'completed')::boolean)),
  'pending_id',(select id from pending)) || case when p_detail then jsonb_build_object(
  'entries',(select coalesce(jsonb_agg(to_jsonb(e) order by position),'[]') from entries e),
  'proposal',(select jsonb_build_object('id',id,'reason',payload->'reason','recorded_at',recorded_at,
    'entries',(select coalesce(jsonb_agg((x-'book') || jsonb_build_object('book',private.thematic_entry(u,
      private.thematic_book_facts((x#>>'{book,book_id}')::uuid,x#>>'{book,work_key}'))) order by ord),'[]')
      from jsonb_array_elements(payload->'entries') with ordinality a(x,ord)),
    'updates',payload->'updates') from pending))
  else '{}'::jsonb end;
$$;

create function private.read_thematic_paths(p_path uuid) returns jsonb
language plpgsql stable security definer set search_path='' as $$
declare u uuid:=auth.uid();
begin
  if u is null or not private.is_owner() then raise exception 'Not authorized' using errcode='42501'; end if;
  if p_path is not null then
    return (select private.thematic_path_card(u,p,true) from public.reading_paths p
      where p.user_id=u and p.kind='thematic' and p.id=p_path);
  end if;
  return (select coalesce(jsonb_agg(private.thematic_path_card(u,p,false) order by (p.state='archived'),p.updated_at desc,p.id),'[]')
    from public.reading_paths p where p.user_id=u and p.kind='thematic');
end $$;

create function private.thematic_citations(evidence jsonb,refs jsonb,minimum integer,maximum integer) returns boolean
language sql immutable set search_path='' as $$
  select case when jsonb_typeof(refs) is distinct from 'array' then false else
    jsonb_array_length(refs) between minimum and maximum and
    (select count(distinct e->>'ref') from jsonb_array_elements(evidence) e where refs ? (e->>'ref'))=jsonb_array_length(refs) end;
$$;

create function private.thematic_entries(u uuid,path uuid,items jsonb,evidence jsonb default null) returns jsonb
language plpgsql stable set search_path='' as $$
declare entry jsonb; facts jsonb; stored jsonb; seen jsonb:='[]'; ordered jsonb:='[]';
begin
  select coalesce(jsonb_agg(identity),'[]') into seen from (
    select private.thematic_book_facts(e.book_id,e.work_key)->'identity' identity
      from public.reading_path_entries e where e.user_id=u and e.path_id=path
    union
    select private.thematic_book_facts((x#>>'{book,book_id}')::uuid,x#>>'{book,work_key}')->'identity'
      from private.thematic_path_revisions h cross join lateral jsonb_array_elements(h.payload->'entries') x
      where h.path_id=path and h.action='propose' and h.status='declined'
    union
    select x#>'{book,identity}' from private.thematic_path_revisions h
      cross join lateral jsonb_array_elements(h.payload->'entries') x
      where h.path_id=path and h.action='propose' and h.status='declined'
  ) identities where identity is not null;
  for entry in select x from jsonb_array_elements(items) x loop
    if evidence is not null then
      if jsonb_typeof(entry) is distinct from 'object'
        or entry-array['book_id','work_key','reasoning','evidence_refs']<>'{}'
        or num_nonnulls(entry->>'book_id',entry->>'work_key')<>1
        or (entry->>'book_id') !~* '^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$'
        or length(entry->>'work_key')>180
        or jsonb_typeof(entry->'reasoning') is distinct from 'string'
        or coalesce(length(btrim(entry->>'reasoning')),0) not between 1 and 500
        or not private.thematic_citations(evidence,entry->'evidence_refs',1,6) then
        raise exception 'Invalid thematic book or citations' using errcode='22023';
      end if;
      facts:=private.thematic_book_facts((entry->>'book_id')::uuid,entry->>'work_key');
    else
      stored:=entry->'book';
      facts:=private.thematic_book_facts((stored->>'book_id')::uuid,stored->>'work_key');
      if facts->'identity' is distinct from stored->'identity' then return null; end if;
    end if;
    if facts is null or seen @> jsonb_build_array(facts->'identity') then
      if evidence is null then return null; end if;
      raise exception 'Unknown, duplicate or excluded work' using errcode='22023';
    end if;
    seen:=seen||jsonb_build_array(facts->'identity');
    ordered:=ordered||jsonb_build_array(jsonb_build_object('book',facts,'reasoning',btrim(entry->>'reasoning'),
      'evidence_refs',entry->'evidence_refs'));
  end loop;
  return ordered;
end $$;

create function private.thematic_reason_updates(path uuid,items jsonb,evidence jsonb) returns jsonb
language plpgsql stable set search_path='' as $$
declare item jsonb; e public.reading_path_entries; facts jsonb; result jsonb:='[]'; seen uuid[]:='{}';
begin
  for item in select x from jsonb_array_elements(items) x loop
    if jsonb_typeof(item) is distinct from 'object' or item-array['entry_id','reasoning','evidence_refs']<>'{}'
      or coalesce(item->>'entry_id','') !~* '^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$'
      or jsonb_typeof(item->'reasoning') is distinct from 'string' or length(btrim(item->>'reasoning')) not between 1 and 500
      or not private.thematic_citations(evidence,item->'evidence_refs',1,6) then
      raise exception 'Invalid proposed reasoning change' using errcode='22023';
    end if;
    select * into e from public.reading_path_entries where id=(item->>'entry_id')::uuid and path_id=path and selection<>'skipped';
    if e.id is null or e.id=any(seen) or btrim(item->>'reasoning') is not distinct from e.reasoning then
      raise exception 'Unknown, excluded, duplicate or unchanged entry' using errcode='22023';
    end if;
    facts:=private.thematic_book_facts(e.book_id,e.work_key);
    seen:=array_append(seen,e.id);
    result:=result||jsonb_build_array(item||jsonb_build_object('book',facts,'previous_reasoning',e.reasoning,'reasoning',btrim(item->>'reasoning')));
  end loop;
  return result;
end $$;

create function private.publish_thematic_path(p_owner uuid,p_request_key text,p_topic text,p_path uuid,
  p_expected_revision integer,p_evidence_revision text,p_proposal jsonb) returns jsonb
language plpgsql set search_path='' as $$
declare p public.reading_paths; prior private.thematic_path_revisions; evidence jsonb; items jsonb; rationale_updates jsonb;
  envelope jsonb; added uuid; evidence_hash text;
begin
  if p_owner is distinct from private.up_next_connector_owner() then raise exception 'Owner mismatch' using errcode='42501'; end if;
  if coalesce(p_request_key,'') !~ '^[A-Za-z0-9][A-Za-z0-9:._/-]{0,159}$'
    or coalesce(p_topic,'') !~ '^[a-z0-9]+(-[a-z0-9]+)*$' or length(p_topic)>80
    or coalesce(p_evidence_revision,'') !~ '^[0-9a-f]{64}$'
    or p_expected_revision is null or p_expected_revision<0
    or jsonb_typeof(p_proposal) is distinct from 'object' or octet_length(p_proposal::text)>24000
    or p_proposal-array['title','description','reason','evidence_refs','entries','updates']<>'{}'
    or jsonb_typeof(p_proposal->'reason') is distinct from 'string'
    or coalesce(length(btrim(p_proposal->>'reason')),0) not between 1 and 800
    or jsonb_typeof(p_proposal->'entries') is distinct from 'array'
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
      public.recommendation_assessments,public.recommendation_readings,public.recommendation_outcomes in share mode nowait;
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
    if (select count(*) from public.reading_path_entries where path_id=p.id)+jsonb_array_length(p_proposal->'entries')>40 then
      return jsonb_build_object('status','entry_limit');
    end if;
  end if;
  items:=private.thematic_entries(p_owner,p.id,p_proposal->'entries',evidence);
  rationale_updates:=private.thematic_reason_updates(p.id,coalesce(p_proposal->'updates','[]'),evidence);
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
    'reason',btrim(p_proposal->>'reason'),'evidence_refs',p_proposal->'evidence_refs'),
    jsonb_build_object('revision',evidence_hash,'sources',evidence)) returning id into added;
  return jsonb_build_object('status','proposed','path_id',p.id,'proposal_id',added,'revision',p.revision);
end $$;

create function private.thematic_path_snapshot(p_topic text default null,p_path uuid default null) returns jsonb
language plpgsql stable set search_path='' as $$
declare u uuid:=private.up_next_connector_owner(); evidence jsonb;
begin
  if p_topic is not null and (length(p_topic)>80 or p_topic !~ '^[a-z0-9]+(-[a-z0-9]+)*$') then
    raise exception 'Invalid topic key' using errcode='22023';
  end if;
  if p_path is not null and not exists(select 1 from public.reading_paths p where p.id=p_path and p.user_id=u and p.kind='thematic') then
    raise exception 'Unknown thematic path' using errcode='22023';
  end if;
  evidence:=private.thematic_path_evidence(u,p_topic,statement_timestamp());
  return jsonb_build_object('version','thematic-path-v1','owner_id',u,'topic_key',p_topic,
    'evidence',evidence,'evidence_revision',private.recommendation_hash(evidence),
    'candidate_topics',(select coalesce(jsonb_agg(topic_key order by sources desc,last_seen desc,topic_key),'[]') from (
      select topic_key,count(distinct source) sources,max(seen_at) last_seen from (
        select unnest(private.recommendation_topics(array[e.topic_key])) topic_key,e.source_kind||':'||e.source_ref source,e.established_at seen_at
        from public.librarian_context_evidence e where e.user_id=u and e.kind='thematic_interest' and e.stance='seek'
          and e.source_kind in ('conversation','reading_feedback') and (e.expires_at is null or e.expires_at>statement_timestamp())
          and not exists(select 1 from public.librarian_context_evidence n where n.user_id=u and n.supersedes_id=e.id)
        union all
        select unnest(private.recommendation_topics(regexp_split_to_array(f.aspect,' / '))),'book:'||f.book_id,f.updated_at
        from public.reading_feedback f where f.user_id=u and f.generalisable and f.sentiment='Positive'
          and f.evidence_strength in ('Moderate','Strong') and f.confidence in ('High','Medium')
      ) source_topics group by topic_key order by sources desc,last_seen desc,topic_key limit 24) topics),
    'paths',(select coalesce(jsonb_agg(private.thematic_path_card(u,p,false) order by p.updated_at desc,p.id),'[]')
      from (select * from public.reading_paths where user_id=u and kind='thematic'
        order by (topic_key=p_topic) desc nulls last,(state='archived'),updated_at desc,id limit 36) p),
    'path',(select private.thematic_path_card(u,p,true) from public.reading_paths p where p.id=p_path),
    'history',(select coalesce(jsonb_agg(to_jsonb(h) order by h.recorded_at desc,h.id),'[]') from (
      select * from private.thematic_path_revisions where path_id=p_path order by recorded_at desc,id limit 12) h),
    'candidates',(select coalesce(jsonb_agg(private.thematic_entry(u,private.thematic_book_facts(b.id,null)) order by b.title,b.id),'[]')
      from (select b.* from public.books b where p_topic=any(private.recommendation_topics(b.themes_tags||array[b.primary_genre]))
        order by b.title,b.id limit 36) b));
end $$;

create function private.change_thematic_path(p_path uuid,p_expected_revision integer,p_action text,
  p_proposal uuid,p_changes jsonb) returns jsonb
language plpgsql security definer set search_path='' as $$
declare u uuid:=auth.uid(); p public.reading_paths; pending private.thematic_path_revisions;
  items jsonb; e public.reading_path_entries; neighbour integer; direction integer;
  next_state text; next_status text:='superseded'; audit jsonb:='{}';
begin
  if u is null or not private.is_owner() then raise exception 'Not authorized' using errcode='42501'; end if;
  if coalesce(p_action,'') not in ('accept','decline','edit','pause','resume','archive')
    or p_expected_revision is null or p_expected_revision<0
    or (p_action in ('accept','decline'))<>(p_proposal is not null)
    or jsonb_typeof(p_changes) is distinct from 'object' or octet_length(p_changes::text)>5000
    or (p_action<>'edit' and p_changes<>'{}') then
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
  case p_action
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
      insert into public.reading_path_entries(path_id,user_id,book_id,work_key,position,selection,reasoning)
        select p.id,u,(x#>>'{book,book_id}')::uuid,x#>>'{book,work_key}',n+tail.position,'recommended',x->>'reasoning'
        from jsonb_array_elements(items) with ordinality j(x,n)
        cross join (select coalesce(max(position),0) position from public.reading_path_entries where path_id=p.id) tail;
      update public.reading_path_entries member set reasoning=x->>'reasoning'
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
        if p_changes-array['entry_id','direction','skipped']<>'{}'
          or (p_changes ? 'direction')=(p_changes ? 'skipped')
          or coalesce(p_changes->>'entry_id','') !~* '^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$' then
          raise exception 'Choose an entry and one edit' using errcode='22023';
        end if;
        select * into e from public.reading_path_entries where id=(p_changes->>'entry_id')::uuid and path_id=p.id and user_id=u;
        if e.id is null then raise exception 'Unknown path entry' using errcode='22023'; end if;
        audit:=to_jsonb(e)-'user_id';
        if p_changes ? 'skipped' then
          if jsonb_typeof(p_changes->'skipped') is distinct from 'boolean' then raise exception 'Invalid skip' using errcode='22023'; end if;
          if (p_changes->>'skipped')::boolean and (private.thematic_entry(u,private.thematic_book_facts(e.book_id,e.work_key))->>'completed')::boolean then
            raise exception 'Completed books stay in the reading path' using errcode='22023';
          end if;
          update public.reading_path_entries set selection=case when (p_changes->>'skipped')::boolean then 'skipped' else 'recommended' end where id=e.id;
        else
          if coalesce(p_changes->>'direction','') not in ('-1','1') then raise exception 'Invalid move' using errcode='22023'; end if;
          direction:=(p_changes->>'direction')::integer;
          select position into neighbour from public.reading_path_entries where path_id=p.id and (position-e.position)*direction>0
            order by (position-e.position)*direction limit 1;
          if neighbour is null then return jsonb_build_object('status','unchanged'); end if;
          update public.reading_path_entries set position=case when id=e.id then neighbour else e.position end
            where path_id=p.id and position in (e.position,neighbour);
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
  if pending.id is not null then update private.thematic_path_revisions set status=next_status where id=pending.id; end if;
  insert into private.thematic_path_revisions(path_id,base_revision,action,status,proposal_id,payload)
  values(p.id,p.revision,p_action,'applied',pending.id,jsonb_build_object('before_state',p.state,
    'state',next_state,'before',audit,'changes',p_changes));
  update public.reading_paths set title=p.title,description=p.description,state=next_state,revision=p.revision+1,
    updated_at=clock_timestamp() where id=p.id returning * into p;
  return jsonb_build_object('status','applied','path',private.thematic_path_card(u,p,true));
end $$;

revoke all on function private.thematic_identity_text(text),private.thematic_identity_authors(text),
  private.thematic_book_facts(uuid,text),private.thematic_entry(uuid,jsonb),
  private.thematic_path_evidence(uuid,text,timestamptz),private.thematic_supported(jsonb,jsonb),
  private.thematic_path_card(uuid,public.reading_paths,boolean),private.thematic_path_snapshot(text,uuid),
  private.thematic_citations(jsonb,jsonb,integer,integer),private.thematic_entries(uuid,uuid,jsonb,jsonb),
  private.thematic_reason_updates(uuid,jsonb,jsonb),
  private.publish_thematic_path(uuid,text,text,uuid,integer,text,jsonb),private.read_thematic_paths(uuid),
  private.change_thematic_path(uuid,integer,text,uuid,jsonb) from public,anon,authenticated,service_role;

create function public.read_thematic_paths(p_path uuid default null) returns jsonb
language sql stable security invoker set search_path='' as $$
  select private.read_thematic_paths(p_path);
$$;
create function public.change_thematic_path(p_path uuid,p_expected_revision integer,p_action text,
  p_proposal uuid default null,p_changes jsonb default '{}') returns jsonb
language sql security invoker set search_path='' as $$
  select private.change_thematic_path(p_path,p_expected_revision,p_action,p_proposal,p_changes);
$$;
revoke all on function public.read_thematic_paths(uuid),public.change_thematic_path(uuid,integer,text,uuid,jsonb)
  from public,anon,authenticated,service_role;
grant execute on function private.read_thematic_paths(uuid),private.change_thematic_path(uuid,integer,text,uuid,jsonb),
  public.read_thematic_paths(uuid),public.change_thematic_path(uuid,integer,text,uuid,jsonb) to authenticated;
