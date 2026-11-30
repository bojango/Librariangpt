-- Candidate research stays private. The published revision and the reader's
-- current position must independently agree before any narrative fact leaves it.
begin;

alter table public.reading_sessions add column narrative_position_revision uuid;
alter table public.library_entries add column narrative_position_revision uuid;
alter table public.editions add column narrative_identity_revision uuid;
alter table public.edition_chapters alter column start_page drop not null;
alter table public.edition_chapters drop constraint edition_chapters_entry_type_check;
alter table public.edition_chapters add constraint edition_chapters_entry_type_check
  check (entry_type in ('chapter','part','introduction','prologue','epilogue','appendix','section','other'));
alter table public.edition_chapters add constraint edition_chapters_end_requires_start
  check (end_page is null or start_page is not null);

create function private.invalidate_narrative_position() returns trigger
language plpgsql set search_path='' as $$
begin
  if tg_table_name='editions' then
    new.narrative_identity_revision:=old.narrative_identity_revision;
    if row(new.book_id,new.isbn10,new.isbn13,new.publisher,new.imprint,new.publication_year,
           new.publication_date,new.language,new.format,new.binding,new.country,new.edition_statement,
           new.printing_impression,new.number_line,new.page_count,new.open_library_edition_id,
           new.google_books_volume_id,new.exact_copy_verified,new.page_count_verified)
       is distinct from
       row(old.book_id,old.isbn10,old.isbn13,old.publisher,old.imprint,old.publication_year,
           old.publication_date,old.language,old.format,old.binding,old.country,old.edition_statement,
           old.printing_impression,old.number_line,old.page_count,old.open_library_edition_id,
           old.google_books_volume_id,old.exact_copy_verified,old.page_count_verified) then
      new.narrative_identity_revision:=gen_random_uuid();
    end if;
    return new;
  end if;

  new.narrative_position_revision:=old.narrative_position_revision;
  if new.book_id is distinct from old.book_id or new.user_id is distinct from old.user_id
     or new.total_pages is distinct from old.total_pages
     or coalesce(new.current_page,-1)<coalesce(old.current_page,-1) then
    new.narrative_position_revision:=gen_random_uuid();
  elsif tg_table_name='reading_sessions' then
    if new.edition_id is distinct from old.edition_id or new.session_type is distinct from old.session_type
       or new.started_at is distinct from old.started_at then
      new.narrative_position_revision:=gen_random_uuid();
    end if;
  elsif new.current_edition_id is distinct from old.current_edition_id then
    new.narrative_position_revision:=gen_random_uuid();
  end if;
  return new;
end $$;

create trigger narrative_position_revision before update on public.reading_sessions
  for each row execute function private.invalidate_narrative_position();
create trigger narrative_position_revision before update on public.library_entries
  for each row execute function private.invalidate_narrative_position();
create trigger narrative_identity_revision before update on public.editions
  for each row execute function private.invalidate_narrative_position();

create table private.narrative_research_work (
  edition_id uuid primary key references public.editions(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  identity_revision uuid,
  request_revision text not null check (length(request_revision) between 1 and 120),
  version bigint not null default 1,
  published_version bigint not null default 0,
  available_at timestamptz not null default clock_timestamp(),
  lease_token uuid,
  lease_until timestamptz,
  attempts integer not null default 0 check (attempts between 0 and 3),
  limitation text,
  check (published_version between 0 and version),
  check ((lease_token is null)=(lease_until is null))
);
create index narrative_research_due on private.narrative_research_work(user_id,available_at,edition_id)
  where published_version<version and attempts<3;

create table private.narrative_research_publications (
  edition_id uuid not null references private.narrative_research_work(edition_id) on delete cascade,
  version bigint not null,
  lease_token uuid not null,
  payload_hash text not null,
  sources jsonb not null,
  limitation text not null check (limitation in ('none','partial','identity_unverified','no_reliable_boundary','conflicting_sources')),
  published_at timestamptz not null default clock_timestamp(),
  primary key (edition_id,version)
);

create table private.narrative_developments (
  id uuid primary key default gen_random_uuid(),
  book_id uuid not null references public.books(id) on delete cascade,
  event_key text not null check (event_key ~ '^[a-z0-9][a-z0-9-]{0,79}$'),
  is_current boolean not null default true,
  category text not null check (category in ('discovery','clue','introduction','setting','expedition','turning_point',
    'pacing','resolution','history','science','subject','evidence','argument')),
  fact text not null check (length(btrim(fact)) between 1 and 360),
  interpretation text check (length(interpretation)<=360),
  location text not null check (length(btrim(location)) between 1 and 120),
  confidence text not null check (confidence in ('high','medium','low')),
  verification text not null check (verification in ('reviewed','candidate','conflicting')),
  sensitivity text not null check (sensitivity in ('ordinary','reveal')),
  significance text not null check (significance in ('milestone','context')),
  taste_dimensions text[] not null default '{}' check (cardinality(taste_dimensions)<=4),
  source jsonb not null
);
create unique index narrative_one_current_fact on private.narrative_developments(book_id,event_key) where is_current;

-- Section text lives in the existing canonical edition_chapters table. The
-- attestation references its exact row revision and can fail closed on legacy edits.
create table private.narrative_section_evidence (
  edition_id uuid not null,
  version bigint not null,
  sequence_no integer not null,
  chapter_id bigint references public.edition_chapters(id) on delete set null,
  chapter_updated_at timestamptz,
  chapter_fingerprint text,
  precision text not null check (precision in ('exact','estimated','unknown')),
  verification text not null check (verification in ('reviewed','candidate','conflicting')),
  confidence text not null check (confidence in ('high','medium','low')),
  source_key text not null,
  structure_reviewed boolean not null default false,
  confirmation_keys text[] not null default '{}',
  check (confirmation_keys <@ array['number','title','pair']::text[] and array_position(confirmation_keys,null) is null),
  check (case when structure_reviewed then verification='reviewed' and confidence='high' and cardinality(confirmation_keys)>0
    else cardinality(confirmation_keys)=0 end),
  primary key (edition_id,version,sequence_no),
  foreign key (edition_id,version) references private.narrative_research_publications(edition_id,version) on delete cascade
);

create table private.narrative_edition_boundaries (
  edition_id uuid not null,
  version bigint not null,
  development_id uuid not null references private.narrative_developments(id) on delete cascade,
  precision text not null check (precision in ('exact','estimated','unknown')),
  verification text not null check (verification in ('reviewed','candidate','conflicting')),
  confidence text not null check (confidence in ('high','medium','low')),
  start_page integer check (start_page>0),
  end_page integer check (end_page>=start_page),
  section_sequence integer,
  source_key text not null,
  section_completion boolean not null default false,
  check ((start_page is null)=(end_page is null)),
  check (num_nonnulls(start_page,section_sequence)<=1),
  check (precision<>'exact' or num_nonnulls(start_page,section_sequence)=1),
  check (not section_completion or (section_sequence is not null and verification='reviewed' and confidence='high')),
  primary key (edition_id,version,development_id),
  foreign key (edition_id,version) references private.narrative_research_publications(edition_id,version) on delete cascade,
  foreign key (edition_id,version,section_sequence) references private.narrative_section_evidence(edition_id,version,sequence_no)
);

create table private.narrative_reading_spans (
  session_id uuid not null references public.reading_sessions(id) on delete cascade,
  edition_id uuid not null references public.editions(id) on delete cascade,
  progress_id bigint not null references public.progress_logs(id) on delete cascade,
  session_revision uuid,
  library_revision uuid,
  identity_revision uuid,
  source_ref text not null,
  first_page integer not null check (first_page>0),
  through_page integer not null check (through_page>=first_page),
  primary key (session_id,source_ref)
);

create table private.narrative_section_completions (
  session_id uuid not null references public.reading_sessions(id) on delete cascade,
  edition_id uuid not null,
  version bigint not null,
  section_sequence integer not null,
  session_revision uuid,
  library_revision uuid,
  identity_revision uuid,
  source_ref text primary key,
  confirmed_at timestamptz not null default clock_timestamp(),
  withdrawn_at timestamptz,
  foreign key (edition_id,version,section_sequence) references private.narrative_section_evidence
    (edition_id,version,sequence_no) on delete cascade
);
create index narrative_section_completion_scope on private.narrative_section_completions(session_id,edition_id,version,section_sequence)
  where withdrawn_at is null;

create table private.narrative_feedback_links (
  feedback_id uuid not null references public.reading_feedback(id) on delete cascade,
  feedback_revision timestamptz not null,
  feedback_fingerprint text not null,
  development_id uuid references private.narrative_developments(id) on delete cascade,
  session_id uuid not null references public.reading_sessions(id) on delete cascade,
  session_revision uuid,
  library_revision uuid,
  edition_id uuid references public.editions(id) on delete cascade,
  identity_revision uuid,
  source_ref text not null,
  observed_page integer not null check (observed_page>=0),
  safe_summary text not null check (length(btrim(safe_summary)) between 1 and 360),
  kind text not null check (kind in ('expectation','reaction','open_reaction')),
  confirms_encounter boolean not null,
  check (not confirms_encounter or development_id is not null),
  unique nulls not distinct (feedback_id,feedback_revision,development_id)
);
create index narrative_feedback_session on private.narrative_feedback_links(session_id,development_id);

create table private.narrative_discussions (
  session_id uuid not null references public.reading_sessions(id) on delete cascade,
  event_key text not null,
  checkin_event_id bigint not null references public.library_events(id) on delete cascade,
  primary key (session_id,event_key)
);

do $$
declare relation regclass;
begin
  foreach relation in array array['private.narrative_research_work','private.narrative_research_publications',
    'private.narrative_developments','private.narrative_section_evidence','private.narrative_edition_boundaries',
    'private.narrative_reading_spans','private.narrative_section_completions','private.narrative_feedback_links',
    'private.narrative_discussions']::regclass[] loop
    execute format('alter table %s enable row level security',relation);
    execute format('revoke all on %s from public,anon,authenticated,service_role',relation);
  end loop;
end $$;

create function private.narrative_research_eligible(p_owner uuid,p_edition uuid) returns boolean
language sql stable set search_path='' as $$
  select exists (
    select 1 from public.editions e join public.library_entries l on l.book_id=e.book_id and l.user_id=p_owner
    join public.books b on b.id=l.book_id
    where e.id=p_edition and (
       (l.overall_status='Currently Reading' and e.id=l.current_edition_id)
       or (l.overall_status='Read' and exists(select 1 from public.reading_sessions s
         where s.user_id=p_owner and s.book_id=l.book_id and s.edition_id=e.id and s.status='Completed'))
       or (e.id=coalesce(l.current_edition_id,b.reference_edition_id) and exists (
         select 1 from (select q.book_id from public.up_next_queue q where q.user_id=p_owner order by q.position limit 3) q
         where q.book_id=l.book_id)))
  );
$$;

create function private.request_narrative_research(p_owner uuid,p_edition uuid,p_expected_version bigint,p_request_revision text)
returns jsonb language plpgsql set search_path='' as $$
declare work private.narrative_research_work; current_identity uuid;
begin
  perform private.recommendation_connector_check(p_owner);
  if p_expected_version is null or p_expected_version<0 or p_request_revision is null
     or p_request_revision !~ '^[A-Za-z0-9][A-Za-z0-9._:-]{0,119}$' then
    raise exception 'Invalid narrative research request' using errcode='22023';
  end if;
  if not private.narrative_research_eligible(p_owner,p_edition) then
    return jsonb_build_object('status','ineligible');
  end if;
  select e.narrative_identity_revision into current_identity from public.editions e where e.id=p_edition for share;
  if p_expected_version=0 then
    insert into private.narrative_research_work(edition_id,user_id,identity_revision,request_revision)
      values(p_edition,p_owner,current_identity,p_request_revision) on conflict do nothing returning * into work;
    if found then return jsonb_build_object('status','queued','version',work.version); end if;
  end if;
  select * into work from private.narrative_research_work where edition_id=p_edition and user_id=p_owner for update;
  if not found then return jsonb_build_object('status','stale'); end if;
  if work.request_revision=p_request_revision and work.identity_revision is not distinct from current_identity then
    return jsonb_build_object('status','duplicate','version',work.version);
  end if;
  if work.version<>p_expected_version then return jsonb_build_object('status','stale','version',work.version); end if;
  update private.narrative_research_work set version=version+1,request_revision=p_request_revision,
    identity_revision=current_identity,available_at=clock_timestamp(),
    lease_token=null,lease_until=null,attempts=0,limitation=null where edition_id=p_edition;
  return jsonb_build_object('status','queued','version',work.version+1);
end $$;

create function private.claim_narrative_research(p_owner uuid,p_limit integer default 1) returns jsonb
language plpgsql set search_path='' as $$
declare result jsonb; claim_at timestamptz:=clock_timestamp();
begin
  perform private.recommendation_connector_check(p_owner);
  if p_limit is null or p_limit not between 1 and 3 then raise exception 'Choose one to three editions' using errcode='22023'; end if;
  with due as (
    select w.edition_id,case l.overall_status when 'Currently Reading' then 0 when 'Read' then 2 else 1 end priority
    from private.narrative_research_work w join public.editions e on e.id=w.edition_id
    join public.library_entries l on l.user_id=w.user_id and l.book_id=e.book_id
    where w.user_id=p_owner and w.version>w.published_version and w.attempts<3
      and w.identity_revision is not distinct from e.narrative_identity_revision
      and w.available_at<=claim_at and coalesce(w.lease_until,'-infinity')<=claim_at
      and private.narrative_research_eligible(p_owner,w.edition_id)
    order by priority,w.available_at,w.edition_id limit p_limit for update of w skip locked
  ), claimed as (
    update private.narrative_research_work w set lease_token=gen_random_uuid(),
      lease_until=clock_timestamp()+interval '20 minutes',attempts=w.attempts+1
    from due where w.edition_id=due.edition_id returning w.*,due.priority
  )
  select coalesce(jsonb_agg(jsonb_build_object('edition_id',c.edition_id,'version',c.version,
    'request_revision',c.request_revision,'lease_token',c.lease_token,'lease_until',c.lease_until,'attempt',c.attempts,
    'book_id',b.id,'title',b.title,'authors',(select string_agg(a.name,', ' order by ba.author_order)
      from public.book_authors ba join public.authors a on a.id=ba.author_id where ba.book_id=b.id),
    'edition',jsonb_build_object('isbn13',e.isbn13,'isbn10',e.isbn10,'format',e.format,'language',e.language,
      'publisher',e.publisher,'publication_year',e.publication_year,'printing_impression',e.printing_impression,
      'edition_statement',e.edition_statement,'page_count',e.page_count,'exact_copy_verified',e.exact_copy_verified,
      'page_count_verified',e.page_count_verified)) order by c.priority,c.available_at,c.edition_id),'[]') into result
  from claimed c join public.editions e on e.id=c.edition_id join public.books b on b.id=e.book_id;
  return jsonb_build_object('items',result);
end $$;

create function private.retry_narrative_research(p_owner uuid,p_edition uuid,p_version bigint,p_token uuid,p_limitation text)
returns boolean language plpgsql set search_path='' as $$
begin
  perform private.recommendation_connector_check(p_owner);
  if coalesce(p_limitation,'') not in ('temporary_failure','research_unavailable') then
    raise exception 'Invalid retry limitation' using errcode='22023';
  end if;
  update private.narrative_research_work w set lease_token=null,lease_until=null,limitation=p_limitation,
    available_at=clock_timestamp()+case when p_limitation='research_unavailable' then interval '1 day'
      else make_interval(mins=>15*(2^w.attempts)::integer) end
  where w.edition_id=p_edition and w.user_id=p_owner and w.version=p_version and w.lease_token=p_token
    and w.lease_until>clock_timestamp();
  return found;
end $$;

create function private.narrative_edition_source(p_source jsonb,p_edition public.editions) returns boolean
language sql immutable set search_path='' as $$
  select coalesce(case
    when p_source->>'kind'='reader_copy' then p_source->>'edition_id'=p_edition.id::text
    when p_source->>'kind' in ('publisher','preview','catalogue') then (p_source->>'isbn13' is not null or p_source->>'isbn10' is not null)
      and (p_source->>'isbn13' is null or p_source->>'isbn13'=p_edition.isbn13)
      and (p_source->>'isbn10' is null or p_source->>'isbn10'=p_edition.isbn10)
    else false end,false);
$$;

create function private.narrative_chapter_fingerprint(c public.edition_chapters) returns text
language sql immutable set search_path='' as $$
  select private.recommendation_hash(jsonb_build_array(c.id,c.edition_id,c.sequence_no,c.level,c.entry_type,
    c.chapter_number,c.chapter_title,c.start_page,c.end_page,c.source,c.source_url,c.verified));
$$;

create function private.publish_narrative_research(p_owner uuid,p_edition uuid,p_version bigint,p_token uuid,p_payload jsonb)
returns jsonb language plpgsql set search_path='' as $$
declare
  work private.narrative_research_work;
  edition public.editions;
  receipt private.narrative_research_publications;
  chapter public.edition_chapters;
  item record;
  sources jsonb;
  source_data jsonb;
  limitation_code text;
  payload_hash text;
  new_fact private.narrative_developments;
  old_fact private.narrative_developments;
begin
  perform private.recommendation_connector_check(p_owner);
  if jsonb_typeof(p_payload) is distinct from 'object' or octet_length(p_payload::text)>70000
     or p_payload-array['sources','sections','developments','limitation']<>'{}' then
    raise exception 'Invalid narrative publication' using errcode='22023';
  end if;
  sources:=p_payload->'sources';
  limitation_code:=p_payload->>'limitation';
  if jsonb_typeof(sources) is distinct from 'object'
     or jsonb_typeof(p_payload->'sections') is distinct from 'array'
     or jsonb_typeof(p_payload->'developments') is distinct from 'array'
     or coalesce(limitation_code,'') not in ('none','partial','identity_unverified','no_reliable_boundary','conflicting_sources') then
    raise exception 'Invalid narrative publication shape' using errcode='22023';
  end if;
  if (select count(*) from jsonb_object_keys(sources))>12 or jsonb_array_length(p_payload->'sections')>100
     or jsonb_array_length(p_payload->'developments')>24 or exists (
       select 1 from jsonb_each(sources) s(k,v) where k !~ '^[a-z0-9][a-z0-9_-]{0,39}$'
         or jsonb_typeof(v) is distinct from 'object'
         or v-array['kind','url','reference','revision','locator','isbn13','isbn10','edition_id']<>'{}'
         or coalesce(v->>'kind','') not in ('publisher','author','preview','catalogue','study','reader_copy','reader_feedback')
         or coalesce(length(btrim(v->>'revision')),0) not between 1 and 120
         or coalesce(length(btrim(v->>'locator')),0) not between 1 and 160
         or case when v->>'kind' in ('reader_copy','reader_feedback')
           then coalesce(v->>'reference','') !~ '^[a-z][a-z0-9_-]*:[A-Za-z0-9._:-]{1,120}$' or v ? 'url'
           else coalesce(v->>'url','') !~ '^https://[^[:space:]]+$' or length(v->>'url')>408 end
     ) then raise exception 'Invalid or oversized narrative sources' using errcode='22023'; end if;

  payload_hash:=private.recommendation_hash(p_payload);
  select * into edition from public.editions where id=p_edition for share;
  select * into work from private.narrative_research_work where edition_id=p_edition and user_id=p_owner for update;
  if not found then return jsonb_build_object('status','stale'); end if;
  select * into receipt from private.narrative_research_publications p where p.edition_id=p_edition and p.version=p_version;
  if found then
    return jsonb_build_object('status',case when receipt.lease_token=p_token and receipt.payload_hash=payload_hash
      then 'duplicate' else 'conflict' end,'version',p_version);
  end if;
  if work.version is distinct from p_version or work.lease_token is null or work.lease_token is distinct from p_token
     or work.lease_until<=clock_timestamp() or work.identity_revision is distinct from edition.narrative_identity_revision
     or not private.narrative_research_eligible(p_owner,p_edition) then
    return jsonb_build_object('status','stale','version',work.version);
  end if;

  -- Different editions can supply the same book fact. Serialize their revisions
  -- and require the previous fact ID for a material change.
  perform 1 from public.books b where b.id=edition.book_id for no key update;
  insert into private.narrative_research_publications(edition_id,version,lease_token,payload_hash,sources,limitation)
    values(p_edition,p_version,p_token,payload_hash,sources,limitation_code);

  for item in select * from jsonb_to_recordset(p_payload->'sections') as s(
    sequence_no integer,level smallint,entry_type text,chapter_number text,chapter_title text,
    start_page integer,end_page integer,precision text,verification text,confidence text,source_key text,structure_reviewed boolean,
    confirmation_keys text[])
  loop
    source_data:=sources->item.source_key;
    if source_data is null or coalesce(item.sequence_no,0)<=0 or coalesce(item.level,1)<0
       or coalesce(item.entry_type,'') not in ('chapter','part','introduction','prologue','epilogue','appendix','section','other')
       or coalesce(length(btrim(item.chapter_title)),0) not between 1 and 300
       or length(item.chapter_number)>30 or (item.end_page is not null and item.start_page is null)
       or item.start_page<1 or item.end_page<item.start_page
       or (item.structure_reviewed and (not private.narrative_edition_source(source_data,edition)
         or (item.confirmation_keys && array['number','pair']::text[] and nullif(btrim(item.chapter_number),'') is null)))
       or (item.precision='exact' and item.verification='reviewed' and (
         item.start_page is null or not private.narrative_edition_source(source_data,edition)
         or (edition.page_count_verified and greatest(item.end_page,item.start_page)>edition.page_count))) then
      raise exception 'Invalid chapter or section evidence' using errcode='22023';
    end if;
    chapter:=null;
    insert into public.edition_chapters(edition_id,sequence_no,level,entry_type,chapter_number,chapter_title,
        start_page,end_page,source,source_url,verified)
      values(p_edition,item.sequence_no,coalesce(item.level,1),item.entry_type,item.chapter_number,item.chapter_title,
        item.start_page,item.end_page,'narrative_research',source_data->>'url',
        item.precision='exact' and item.verification='reviewed' and item.confidence='high')
      on conflict(edition_id,sequence_no) do update set level=excluded.level,entry_type=excluded.entry_type,
        chapter_number=excluded.chapter_number,chapter_title=excluded.chapter_title,start_page=excluded.start_page,
        end_page=excluded.end_page,source=excluded.source,source_url=excluded.source_url,verified=excluded.verified,notes=null
      where not edition_chapters.verified or excluded.verified
      returning * into chapter;
    if chapter.id is null and item.structure_reviewed then
      select * into chapter from public.edition_chapters c where c.edition_id=p_edition and c.sequence_no=item.sequence_no
        and row(c.level,c.entry_type,c.chapter_number,c.chapter_title) is not distinct from
          row(coalesce(item.level,1),item.entry_type,item.chapter_number,item.chapter_title)
        and (item.start_page is null or item.start_page=c.start_page)
        and (item.end_page is null or item.end_page=c.end_page);
      if not found then raise exception 'Structure conflicts with a preserved chapter row' using errcode='22023'; end if;
    end if;
    insert into private.narrative_section_evidence values(p_edition,p_version,item.sequence_no,chapter.id,
      chapter.updated_at,case when chapter.id is not null then private.narrative_chapter_fingerprint(chapter) end,
      item.precision,item.verification,item.confidence,item.source_key,coalesce(item.structure_reviewed,false),
      coalesce(item.confirmation_keys,'{}'));
  end loop;

  for item in select * from jsonb_to_recordset(p_payload->'developments') as d(
    event_key text, previous_fact_id uuid,category text,fact text,interpretation text,location text,confidence text,
    verification text,sensitivity text,significance text,taste_dimensions text[],fact_source_key text,
    boundary_precision text,boundary_verification text,boundary_confidence text,
    start_page integer,end_page integer,section_sequence integer,boundary_source_key text,section_completion boolean)
  loop
    source_data:=sources->item.fact_source_key;
    if source_data is null or exists(select 1 from unnest(item.taste_dimensions) k where k is null or length(btrim(k)) not between 1 and 60) then
      raise exception 'Invalid development provenance or taste dimension' using errcode='22023';
    end if;
    select * into old_fact from private.narrative_developments d
      where d.book_id=edition.book_id and d.event_key=item.event_key and d.is_current;
    if found and row(old_fact.category,old_fact.fact,old_fact.interpretation,old_fact.location,old_fact.confidence,
       old_fact.verification,old_fact.sensitivity,old_fact.significance,old_fact.taste_dimensions,old_fact.source)
       is not distinct from row(item.category,item.fact,item.interpretation,item.location,item.confidence,
       item.verification,item.sensitivity,item.significance,coalesce(item.taste_dimensions,'{}'),source_data) then
      new_fact:=old_fact;
    else
      if old_fact.id is distinct from item.previous_fact_id then
        raise exception 'Narrative fact revision changed' using errcode='40001';
      end if;
      if old_fact.id is null and (select count(*) from private.narrative_developments d where d.book_id=edition.book_id and d.is_current)>=96 then
        raise exception 'Narrative work exceeds 96 developments' using errcode='22023';
      end if;
      update private.narrative_developments set is_current=false where id=old_fact.id;
      insert into private.narrative_developments(book_id,event_key,category,fact,interpretation,location,confidence,
        verification,sensitivity,significance,taste_dimensions,source)
      values(edition.book_id,item.event_key,item.category,item.fact,item.interpretation,item.location,item.confidence,
        item.verification,item.sensitivity,item.significance,coalesce(item.taste_dimensions,'{}'),source_data) returning * into new_fact;
    end if;
    source_data:=sources->item.boundary_source_key;
    if source_data is null or (item.boundary_precision='exact' and item.boundary_verification='reviewed' and (
      not private.narrative_edition_source(source_data,edition) or (edition.page_count_verified and item.end_page>edition.page_count)
    )) then raise exception 'Invalid edition boundary provenance' using errcode='22023'; end if;
    if item.section_completion and (new_fact.verification<>'reviewed' or new_fact.confidence<>'high'
      or not private.narrative_edition_source(source_data,edition)
      or not exists(select 1 from private.narrative_section_evidence s where s.edition_id=p_edition
        and s.version=p_version and s.sequence_no=item.section_sequence and s.structure_reviewed)) then
      raise exception 'Unreviewed development or section completion association' using errcode='22023';
    end if;
    insert into private.narrative_edition_boundaries(edition_id,version,development_id,precision,verification,
      confidence,start_page,end_page,section_sequence,source_key,section_completion)
    values(p_edition,p_version,new_fact.id,item.boundary_precision,item.boundary_verification,
      item.boundary_confidence,item.start_page,item.end_page,item.section_sequence,item.boundary_source_key,coalesce(item.section_completion,false));
  end loop;

  -- Overlapping top-level or sibling exact intervals require editorial resolution.
  if exists (
    select 1 from private.narrative_section_evidence a join private.narrative_section_evidence b
      on b.edition_id=a.edition_id and b.version=a.version and b.sequence_no>a.sequence_no
    join public.edition_chapters x on x.id=a.chapter_id
    join public.edition_chapters y on y.id=b.chapter_id and y.level=x.level
    where a.edition_id=p_edition and a.version=p_version and a.precision='exact' and b.precision='exact'
      and a.verification='reviewed' and b.verification='reviewed' and x.end_page is not null and y.end_page is not null
      and x.start_page<=y.end_page and y.start_page<=x.end_page
  ) then raise exception 'Overlapping exact chapter intervals' using errcode='22023'; end if;
  update private.narrative_research_work set published_version=p_version,limitation=limitation_code,lease_token=null,lease_until=null
    where edition_id=p_edition;
  return jsonb_build_object('status','published','version',p_version,'limitation',limitation_code);
end $$;

create function private.narrative_research_status(p_owner uuid,p_edition uuid) returns jsonb
language plpgsql stable set search_path='' as $$
begin
  perform private.recommendation_connector_check(p_owner);
  return (select jsonb_build_object('edition_id',e.id,'version',coalesce(w.version,0),
    'published_version',coalesce(w.published_version,0),'attempts',coalesce(w.attempts,0),'available_at',w.available_at,
    'lease_until',w.lease_until,'request_revision',w.request_revision,'limitation',w.limitation,
    'stale_identity',w.edition_id is not null and w.identity_revision is distinct from e.narrative_identity_revision,
    'facts',coalesce((select jsonb_agg(to_jsonb(f) order by f.event_key) from (
      select d.id,d.event_key,d.verification from private.narrative_developments d
      where d.book_id=e.book_id and d.is_current order by d.event_key limit 100) f),'[]'))
    from public.editions e left join private.narrative_research_work w on w.edition_id=e.id and w.user_id=p_owner
    where e.id=p_edition and private.narrative_research_eligible(p_owner,e.id));
end $$;

create function private.narrative_position(p_owner uuid,p_session uuid)
returns table(session_id uuid,book_id uuid,edition_id uuid,current_page integer,total_pages integer,
  session_revision uuid,library_revision uuid,identity_revision uuid,consistent_position boolean,exact_edition boolean,consistent_edition boolean)
language sql stable set search_path='' as $$
  select s.id,s.book_id,s.edition_id,s.current_page,s.total_pages,s.narrative_position_revision,
    l.narrative_position_revision,e.narrative_identity_revision,
    coalesce(s.current_page=l.current_page and s.edition_id=l.current_edition_id and e.book_id=s.book_id,false),
    coalesce(e.exact_copy_verified and e.page_count_verified and e.page_count=s.total_pages and s.total_pages=l.total_pages,false),
    coalesce(s.edition_id=l.current_edition_id and e.book_id=s.book_id,false)
  from public.reading_sessions s join public.library_entries l on l.user_id=s.user_id and l.book_id=s.book_id
  left join public.editions e on e.id=s.edition_id
  where s.id=p_session and s.user_id=p_owner and (
     (s.status='Reading' and l.overall_status='Currently Reading') or (s.status='Completed' and l.overall_status='Read'));
$$;

create function private.record_narrative_reading_span(p_owner uuid,p_session uuid,p_edition uuid,p_progress bigint,
  p_first_page integer,p_through_page integer,p_source_ref text) returns text
language plpgsql set search_path='' as $$
declare pos record; anchor public.progress_logs; prior private.narrative_reading_spans;
begin
  perform private.recommendation_connector_check(p_owner);
  if coalesce(p_source_ref,'') !~ '^(reader|message|reading_record):[A-Za-z0-9._:-]{1,120}$'
    or p_first_page is null or p_first_page<1 or p_through_page is null or p_through_page<p_first_page then
    raise exception 'Invalid reading span attestation' using errcode='22023';
  end if;
  select * into pos from private.narrative_position(p_owner,p_session);
  if not found or not (pos.consistent_position and pos.exact_edition) or p_edition is distinct from pos.edition_id then return 'unverified_position'; end if;
  select * into prior from private.narrative_reading_spans where session_id=p_session and source_ref=p_source_ref;
  if found then
    return case when row(prior.edition_id,prior.progress_id,prior.first_page,prior.through_page,
      prior.session_revision,prior.library_revision,prior.identity_revision) is not distinct from
      row(p_edition,p_progress,p_first_page,p_through_page,pos.session_revision,pos.library_revision,pos.identity_revision)
      then 'duplicate' else 'conflict' end;
  end if;
  select * into anchor from public.progress_logs pl where pl.session_id=p_session and pl.user_id=p_owner
    and pl.book_id=pos.book_id order by pl.logged_at desc,pl.id desc limit 1;
  if not found or anchor.id is distinct from p_progress or anchor.page<>pos.current_page or p_through_page>anchor.page
     or anchor.total_pages_snapshot is distinct from pos.total_pages then return 'stale_progress'; end if;
  insert into private.narrative_reading_spans values(p_session,p_edition,p_progress,pos.session_revision,
    pos.library_revision,pos.identity_revision,p_source_ref,p_first_page,p_through_page)
    on conflict do nothing;
  if found then return 'recorded'; end if;
  -- A racing retry may have won the unique key after the initial read.
  select * into prior from private.narrative_reading_spans where session_id=p_session and source_ref=p_source_ref;
  return case when row(prior.edition_id,prior.progress_id,prior.first_page,prior.through_page,
    prior.session_revision,prior.library_revision,prior.identity_revision) is not distinct from
    row(p_edition,p_progress,p_first_page,p_through_page,pos.session_revision,pos.library_revision,pos.identity_revision)
    then 'duplicate' else 'conflict' end;
end $$;

create function private.narrative_read_spans(p_owner uuid,p_session uuid)
returns table(first_page integer,through_page integer,encountered_at timestamptz)
language sql stable set search_path='' as $$
  select r.first_page,r.through_page,pl.logged_at
  from private.narrative_position(p_owner,p_session) p
  join private.narrative_reading_spans r on r.session_id=p.session_id and r.edition_id=p.edition_id
  join public.progress_logs pl on pl.id=r.progress_id and pl.session_id=p.session_id and pl.user_id=p_owner
    and pl.book_id=p.book_id and pl.page>=r.through_page and pl.total_pages_snapshot=p.total_pages
  where p.consistent_position and p.exact_edition and r.through_page<=p.current_page
    and r.session_revision is not distinct from p.session_revision and r.library_revision is not distinct from p.library_revision
    and r.identity_revision is not distinct from p.identity_revision
  order by pl.logged_at desc,pl.id desc,r.source_ref limit 64;
$$;

create function private.current_narrative_publication(p_edition uuid)
returns setof private.narrative_research_publications language sql stable set search_path='' as $$
  select p.* from private.narrative_research_work w join public.editions e on e.id=w.edition_id
  join private.narrative_research_publications p on p.edition_id=w.edition_id and p.version=w.version
  where w.edition_id=p_edition and w.version=w.published_version
    and w.identity_revision is not distinct from e.narrative_identity_revision;
$$;

create function private.exact_narrative_sections(p_edition uuid)
returns setof public.edition_chapters language sql stable set search_path='' as $$
  select c.* from private.current_narrative_publication(p_edition) p
  join private.narrative_section_evidence s on s.edition_id=p.edition_id and s.version=p.version
  join public.edition_chapters c on c.id=s.chapter_id and c.edition_id=s.edition_id and c.sequence_no=s.sequence_no
    and c.updated_at=s.chapter_updated_at and private.narrative_chapter_fingerprint(c)=s.chapter_fingerprint
  where p.limitation in ('none','partial') and s.precision='exact' and s.verification='reviewed' and s.confidence='high'
    and c.verified and c.end_page is not null;
$$;

create function private.reviewed_narrative_sections(p_edition uuid)
returns table(version bigint,chapter_id bigint,sequence_no integer,confirmation_keys text[])
language sql stable set search_path='' as $$
  select p.version,c.id,c.sequence_no,s.confirmation_keys
  from private.current_narrative_publication(p_edition) p
  join public.editions e on e.id=p.edition_id
  join private.narrative_section_evidence s on s.edition_id=p.edition_id and s.version=p.version
  join public.edition_chapters c on c.id=s.chapter_id and c.edition_id=s.edition_id and c.sequence_no=s.sequence_no
    and c.updated_at=s.chapter_updated_at and private.narrative_chapter_fingerprint(c)=s.chapter_fingerprint
  where p.limitation<>'conflicting_sources' and s.structure_reviewed
    and (e.exact_copy_verified or p.sources->s.source_key->>'kind'='reader_copy');
$$;

-- Match only the reader's own identifier. Never enumerate section titles in a
-- normal Check-in response, including on an ambiguous or stale match.
create function private.record_narrative_section_completion(p_owner uuid,p_session uuid,p_book uuid,p_edition uuid,
  p_version bigint,p_entry_type text,p_number text,p_title text,p_completion text,p_source_ref text) returns text
language plpgsql set search_path='' as $$
declare pos record; prior private.narrative_section_completions; match_count integer; matched_sequence integer;
  section_number text:=nullif(btrim(p_number),''); section_title text:=nullif(btrim(p_title),'');
begin
  perform private.recommendation_connector_check(p_owner);
  if p_completion is distinct from 'completed' then return 'not_completed'; end if;
  if (section_number is null and section_title is null) or (section_number is not null and p_entry_type is null)
     or p_entry_type not in ('chapter','part','introduction','prologue','epilogue','appendix','section','other')
     or length(section_number)>30 or length(section_title)>300
     or p_version is null or p_version<1 or coalesce(p_source_ref,'') !~ '^message:[A-Za-z0-9._:-]{1,120}$' then
    return 'unidentified_section';
  end if;
  select * into pos from private.narrative_position(p_owner,p_session);
  if not found or not pos.consistent_edition or pos.book_id is distinct from p_book or pos.edition_id is distinct from p_edition
    or not exists(select 1 from public.reading_sessions s where s.id=p_session and s.status='Reading') then
    return 'unverified_scope';
  end if;
  if not exists(select 1 from private.current_narrative_publication(p_edition) p where p.version=p_version) then
    return 'stale_structure';
  end if;
  -- Count matching identifiers in the entire current manifest, including
  -- unreviewed rows. A reviewed Chapter 1 and a candidate Chapter 1 are ambiguous.
  select count(*)::integer,min(c.sequence_no) into match_count,matched_sequence
  from private.narrative_section_evidence s
  join public.edition_chapters c on c.id=s.chapter_id and c.edition_id=s.edition_id and c.sequence_no=s.sequence_no
  where s.edition_id=p_edition and s.version=p_version
    and (p_entry_type is null or c.entry_type=p_entry_type)
    and (section_number is null or lower(btrim(c.chapter_number))=lower(section_number))
    and (section_title is null or lower(btrim(c.chapter_title))=lower(section_title));
  if match_count>1 then return 'ambiguous_section'; end if;
  if not exists(select 1 from private.reviewed_narrative_sections(p_edition) s where s.version=p_version
    and s.sequence_no=matched_sequence and (
      (section_number is not null and 'number'=any(s.confirmation_keys))
      or (section_title is not null and 'title'=any(s.confirmation_keys))
      or (section_number is not null and section_title is not null and 'pair'=any(s.confirmation_keys))))
    then return 'unreviewed_section'; end if;
  insert into private.narrative_section_completions(session_id,edition_id,version,section_sequence,
    session_revision,library_revision,identity_revision,source_ref)
  values(p_session,p_edition,p_version,matched_sequence,pos.session_revision,pos.library_revision,pos.identity_revision,p_source_ref)
  on conflict do nothing;
  if found then return 'recorded'; end if;
  select * into prior from private.narrative_section_completions r where r.session_id=p_session and r.source_ref=p_source_ref;
  return case when prior.withdrawn_at is null and row(prior.edition_id,prior.version,prior.section_sequence,
    prior.session_revision,prior.library_revision,prior.identity_revision) is not distinct from
    row(p_edition,p_version,matched_sequence,pos.session_revision,pos.library_revision,pos.identity_revision)
    then 'duplicate' else 'conflict' end;
end $$;

create function private.withdraw_narrative_section_completion(p_owner uuid,p_session uuid,p_source_ref text) returns boolean
language plpgsql set search_path='' as $$
begin
  perform private.recommendation_connector_check(p_owner);
  update private.narrative_section_completions r set withdrawn_at=clock_timestamp()
  from public.reading_sessions s where s.id=r.session_id and s.user_id=p_owner and r.session_id=p_session
    and r.source_ref=p_source_ref and r.withdrawn_at is null;
  return found;
end $$;

create function private.confirmed_narrative_sections(p_owner uuid,p_session uuid)
returns table(chapter_id bigint,sequence_no integer,encountered_at timestamptz)
language sql stable set search_path='' as $$
  select s.chapter_id,s.sequence_no,min(r.confirmed_at)
  from private.narrative_position(p_owner,p_session) p
  cross join lateral private.reviewed_narrative_sections(p.edition_id) s
  join private.narrative_section_completions r on r.session_id=p.session_id and r.edition_id=p.edition_id
    and r.version=s.version and r.section_sequence=s.sequence_no
  where p.consistent_edition and r.withdrawn_at is null and r.session_revision is not distinct from p.session_revision
    and r.library_revision is not distinct from p.library_revision and r.identity_revision is not distinct from p.identity_revision
  group by s.chapter_id,s.sequence_no;
$$;

create function private.completed_narrative_section(p_owner uuid,p_session uuid)
returns table(id bigint,sequence_no integer,chapter_number text,chapter_title text,entry_type text,start_page integer,end_page integer)
language sql stable set search_path='' as $$
  with spans as (select range_agg(int8range(first_page,through_page::bigint+1)) pages
    from private.narrative_read_spans(p_owner,p_session)), completed as (
    select c.id,c.sequence_no,c.entry_type,c.chapter_number,c.start_page,c.end_page
    from private.narrative_position(p_owner,p_session) p cross join spans
    cross join lateral private.exact_narrative_sections(p.edition_id) c
    where spans.pages @> int8range(c.start_page,c.end_page::bigint+1)
    union all
    select c.id,c.sequence_no,c.entry_type,c.chapter_number,null::integer,null::integer
    from private.confirmed_narrative_sections(p_owner,p_session) s join public.edition_chapters c on c.id=s.chapter_id
  )
  select c.id,c.sequence_no,
    case when c.entry_type='chapter' and c.chapter_number ~ '^[0-9]{1,4}$' then c.chapter_number end,
    case c.entry_type when 'chapter' then case when c.chapter_number ~ '^[0-9]{1,4}$' then 'Chapter '||c.chapter_number else 'Chapter' end
      when 'part' then 'Part' when 'introduction' then 'Introduction' when 'prologue' then 'Prologue'
      when 'epilogue' then 'Epilogue' when 'appendix' then 'Appendix' else 'Section' end,
    c.entry_type,c.start_page,c.end_page
  from completed c order by c.sequence_no desc,c.end_page desc nulls last limit 1;
$$;

create function private.current_narrative_feedback(p_owner uuid,p_session uuid)
returns setof private.narrative_feedback_links language sql stable set search_path='' set timezone='UTC' as $$
  select l.* from private.narrative_position(p_owner,p_session) p
  join private.narrative_feedback_links l on l.session_id=p.session_id and l.observed_page<=p.current_page
    and l.session_revision is not distinct from p.session_revision and l.library_revision is not distinct from p.library_revision
    and l.edition_id is not distinct from p.edition_id and l.identity_revision is not distinct from p.identity_revision
  join public.reading_feedback f on f.id=l.feedback_id and f.updated_at=l.feedback_revision and f.user_id=p_owner
    and f.book_id=p.book_id and f.session_id=p.session_id
    and l.feedback_fingerprint=private.recommendation_hash(to_jsonb(f));
$$;

-- Internal classifications are intentionally absent from the model payload.
create function private.narrative_encounters(p_owner uuid,p_session uuid)
returns table(development_id uuid,encounter_state text,confirmation text,encountered_at timestamptz)
language sql stable set search_path='' as $$
  with pos as materialized (select * from private.narrative_position(p_owner,p_session)),
  spans as materialized (select * from private.narrative_read_spans(p_owner,p_session)),
  completed_sections as materialized (select * from private.confirmed_narrative_sections(p_owner,p_session)),
  coverage as (select range_agg(int8range(first_page,through_page::bigint+1)) pages from spans),
  verified_feedback as (
    select l.development_id,max(f.created_at) mentioned_at
    from private.current_narrative_feedback(p_owner,p_session) l
    join public.reading_feedback f on f.id=l.feedback_id where l.confirms_encounter group by l.development_id
  ), candidates as (
    select d.id,d.verification fact_verification,d.confidence fact_confidence,p.current_page,p.consistent_position,p.exact_edition,
      pub.limitation,b.precision,b.verification,b.confidence,
      prior.limitation='conflicting_sources' or prior_boundary.verification='conflicting' conflict_veto,
      coalesce(c.start_page,b.start_page) first_page,coalesce(c.end_page,b.end_page) through_page,
      f.mentioned_at,completed.encountered_at section_completed_at
    from pos p join private.narrative_developments d on d.book_id=p.book_id and d.is_current
    left join verified_feedback f on f.development_id=d.id
    left join lateral private.current_narrative_publication(p.edition_id) pub on true
    left join private.narrative_edition_boundaries b on b.edition_id=pub.edition_id and b.version=pub.version and b.development_id=d.id
    left join completed_sections completed on b.section_completion and completed.sequence_no=b.section_sequence
    left join private.narrative_research_work w on w.edition_id=p.edition_id
    left join private.narrative_research_publications prior on prior.edition_id=w.edition_id and prior.version=w.published_version
    left join private.narrative_edition_boundaries prior_boundary on prior_boundary.edition_id=prior.edition_id
      and prior_boundary.version=prior.version and prior_boundary.development_id=d.id
    left join lateral private.exact_narrative_sections(p.edition_id) c on c.sequence_no=b.section_sequence
  ), classified as (
    select c.*,coalesce(c.consistent_position and c.exact_edition and c.limitation in ('none','partial')
        and c.precision='exact' and c.verification='reviewed' and c.confidence='high' and c.through_page is not null,false) exact_boundary
    from candidates c
  )
  select c.id,case
      when c.fact_verification<>'reviewed' or c.fact_confidence<>'high' or c.conflict_veto then 'unknown'
      when c.mentioned_at is not null or c.section_completed_at is not null or proved.encountered_at is not null then 'confirmed'
      when c.exact_boundary and c.current_page<c.first_page then 'unread'
      when c.consistent_position and c.first_page is not null and c.current_page>=c.first_page then 'probably'
      else 'unknown' end,
    case when c.mentioned_at is not null then 'reader_feedback' when c.section_completed_at is not null then 'reader_completed_section'
      when proved.encountered_at is not null then 'verified_reading_span' end,
    coalesce(c.mentioned_at,least(c.section_completed_at,proved.encountered_at))
  from classified c cross join coverage
  cross join lateral (select max(s.encountered_at) encountered_at from spans s
    where c.exact_boundary and coverage.pages @> int8range(c.first_page,c.through_page::bigint+1)
      and s.first_page<=c.through_page and s.through_page>=c.first_page) proved;
$$;

create function private.link_narrative_feedback(p_owner uuid,p_feedback uuid,p_feedback_revision timestamptz,
  p_development uuid,p_kind text,p_confirms boolean,p_observed_page integer,p_source_ref text,p_safe_summary text)
returns text language plpgsql set search_path='' set timezone='UTC' as $$
declare f public.reading_feedback; pos record; d private.narrative_developments; prior private.narrative_feedback_links;
begin
  perform private.recommendation_connector_check(p_owner);
  if coalesce(p_kind,'') not in ('expectation','reaction','open_reaction') or p_confirms is null
    or (p_confirms and (p_development is null or p_kind='expectation'))
    or coalesce(p_source_ref,'') !~ '^(message|reader_message|feedback):[A-Za-z0-9._:-]{1,120}$'
    or coalesce(length(btrim(p_safe_summary)),0) not between 1 and 360 or coalesce(p_observed_page,-1)<0 then
    raise exception 'Invalid narrative feedback attestation' using errcode='22023';
  end if;
  select * into f from public.reading_feedback where id=p_feedback and user_id=p_owner for share;
  if not found or f.updated_at is distinct from p_feedback_revision or f.session_id is null
    or nullif(btrim(f.user_feedback),'') is null or coalesce(f.aspect,'')='Overall Review'
    or f.user_feedback ~* '^\s*rating\s*:' or exists (select 1 from public.reading_card_notes n
      where n.user_id=p_owner and n.book_id=f.book_id and lower(btrim(n.note_text))=lower(btrim(f.user_feedback))) then
    return 'stale_or_ineligible';
  end if;
  select * into pos from private.narrative_position(p_owner,f.session_id);
  if not found or pos.book_id<>f.book_id or pos.current_page is null or p_observed_page>pos.current_page
    or (substring(f.page_chapter from '^\s*([0-9]{1,7})\s*(/|$)')::integer>p_observed_page) then
    return 'stale_or_ineligible';
  end if;
  if p_development is not null then
    select * into d from private.narrative_developments where id=p_development and book_id=f.book_id
      and is_current and verification='reviewed' and confidence='high' for share;
    if not found or exists (select 1 from private.current_narrative_publication(pos.edition_id) p
      left join private.narrative_edition_boundaries b on b.edition_id=p.edition_id and b.version=p.version and b.development_id=p_development
      where p.limitation='conflicting_sources' or b.verification='conflicting')
      or (not p_confirms and not exists(select 1 from private.narrative_encounters(p_owner,f.session_id) n
        where n.development_id=p_development and n.encounter_state='confirmed')) then return 'unconfirmed'; end if;
  end if;
  insert into private.narrative_feedback_links(feedback_id,feedback_revision,feedback_fingerprint,development_id,session_id,session_revision,
    library_revision,edition_id,identity_revision,source_ref,observed_page,safe_summary,kind,confirms_encounter)
  values(f.id,f.updated_at,private.recommendation_hash(to_jsonb(f)),p_development,f.session_id,pos.session_revision,pos.library_revision,pos.edition_id,pos.identity_revision,
    p_source_ref,p_observed_page,btrim(p_safe_summary),p_kind,p_confirms) on conflict do nothing;
  if found then return 'linked'; end if;
  select * into prior from private.narrative_feedback_links
    where feedback_id=p_feedback and feedback_revision=p_feedback_revision and development_id is not distinct from p_development;
  return case when row(prior.session_revision,prior.library_revision,prior.edition_id,prior.identity_revision,
    prior.source_ref,prior.observed_page,prior.safe_summary,prior.kind,prior.confirms_encounter,prior.feedback_fingerprint) is not distinct from
    row(pos.session_revision,pos.library_revision,pos.edition_id,pos.identity_revision,p_source_ref,p_observed_page,btrim(p_safe_summary),p_kind,p_confirms,
      private.recommendation_hash(to_jsonb(f)))
    then 'duplicate' else 'conflict' end;
end $$;

create function private.narrative_feedback_for_discovery(p_owner uuid,p_feedback uuid,p_revision timestamptz)
returns jsonb language plpgsql stable set search_path='' as $$
begin
  perform private.recommendation_connector_check(p_owner);
  return (select coalesce(jsonb_agg(to_jsonb(x) order by x.development_id),'[]') from (
    select f.id as feedback_id,f.updated_at as revision,d.id as development_id,d.category,l.safe_summary as reaction,
      f.sentiment,f.evidence_strength,f.confidence,f.generalisable
    from public.reading_feedback f
    cross join lateral private.current_narrative_feedback(p_owner,f.session_id) l
    join lateral private.narrative_encounters(p_owner,f.session_id) n on n.development_id=l.development_id and n.encounter_state='confirmed'
    join private.narrative_developments d on d.id=n.development_id
    where f.id=p_feedback and f.user_id=p_owner and f.updated_at=p_revision and l.feedback_id=f.id
      and l.kind in ('reaction','open_reaction') and private.discovery_feedback_qualifies(f)
    order by d.id limit 6
  ) x);
end $$;

create function private.record_narrative_discussion(p_owner uuid,p_session uuid,p_checkin bigint,p_developments uuid[])
returns text language plpgsql set search_path='' as $$
declare matched integer;
begin
  perform private.recommendation_connector_check(p_owner);
  if coalesce(cardinality(p_developments),0) not between 1 and 3
    or (select count(distinct id) from unnest(p_developments) id)<>cardinality(p_developments) then
    raise exception 'Choose one to three distinct developments' using errcode='22023';
  end if;
  if not exists (select 1 from public.library_events e join private.narrative_position(p_owner,p_session) p
      on p.session_id=e.session_id and p.book_id=e.book_id where e.id=p_checkin and e.user_id=p_owner
      and e.event_type='reading_checkin' and e.occurred_at<=statement_timestamp()) then return 'ineligible_event'; end if;
  select count(*) into matched from private.narrative_encounters(p_owner,p_session) n
    where n.encounter_state='confirmed' and n.development_id=any(p_developments);
  if matched<>cardinality(p_developments) then return 'unconfirmed'; end if;
  insert into private.narrative_discussions(session_id,event_key,checkin_event_id)
    select p_session,d.event_key,p_checkin from private.narrative_developments d where id=any(p_developments)
    on conflict do nothing;
  if found then return 'recorded'; end if;
  return 'duplicate';
end $$;

create function private.build_reading_checkin_narrative_context(p_owner uuid) returns jsonb
language plpgsql stable set search_path='' set timezone='UTC' as $$
declare result jsonb;
begin
  with state as materialized (select public.reading_checkin_progress_state(p_owner) j),
  position as materialized (
    select p.* from state cross join lateral private.narrative_position(p_owner,(j->'active_session'->>'session_id')::uuid) p
  ), feedback as materialized (
    select l.* from position p cross join lateral private.current_narrative_feedback(p_owner,p.session_id) l
  ), encounters as materialized (
    select d.id,d.event_key,d.category,d.fact,d.confidence,d.significance,d.taste_dimensions,n.confirmation,n.encountered_at,
      exists (select 1 from private.narrative_discussions h where h.session_id=p.session_id and h.event_key=d.event_key)
      or exists (select 1 from feedback l where l.development_id=d.id and l.kind in ('reaction','open_reaction')) discussed
    from position p cross join lateral private.narrative_encounters(p_owner,p.session_id) n
    join private.narrative_developments d on d.id=n.development_id where n.encounter_state='confirmed'
  ), recent as (
    select id,category,fact,confidence,confirmation,encountered_at from encounters
    where significance='milestone' and not discussed and encountered_at>=statement_timestamp()-interval '72 hours'
    order by encountered_at desc,id limit 3
  ), discussed as (
    select id,category,fact,confidence,confirmation,encountered_at from encounters
    where discussed order by encountered_at desc,id limit 6
  ), reactions as (
    select distinct f.id,f.updated_at as revision,l.kind,l.development_id,l.safe_summary as summary,
      f.sentiment,f.evidence_strength,f.confidence,f.generalisable
    from feedback l join public.reading_feedback f on f.id=l.feedback_id
    where l.development_id is null or exists(select 1 from encounters e where e.id=l.development_id)
    order by f.updated_at desc,f.id,l.development_id limit 8
  ), relevant_taste as (
    select t.dimension,t.direction,t.strength,t.confidence,t.evidence_count
    from public.taste_profile t where t.user_id=p_owner and exists (
      select 1 from encounters e where e.id in (select id from recent union all select id from discussed) and t.dimension=any(e.taste_dimensions)
    ) order by t.updated_at desc,t.id limit 6
  )
  select jsonb_build_object('contract_version',1,'current_book',j->'current_book','active_session',j->'active_session',
    'latest_progress',j->'latest_progress','pages_since_last_checkin',j->'pages_since_last_checkin',
    'last_checkin_at',j->'last_checkin'->'occurred_at',
    'position_status',case when p.session_id is null then 'no_active_session'
       when not p.consistent_position or not p.exact_edition then 'exact_position_unverified' else 'edition_verified' end,
    'mapping_status',case when p.session_id is null then 'unknown' else coalesce(pub.limitation,'unknown') end,
    'section_confirmation_version',(select max(s.version) from private.reviewed_narrative_sections(p.edition_id) s
      where p.consistent_edition),
    'confirmed_section',(select to_jsonb(c)-array['id','chapter_title']||jsonb_build_object('label',c.chapter_title)
      from private.completed_narrative_section(p_owner,p.session_id) c),
    'recent_milestones',coalesce((select jsonb_agg(to_jsonb(r) order by r.encountered_at desc,r.id) from recent r),'[]'),
    'previously_discussed',coalesce((select jsonb_agg(to_jsonb(d) order by d.encountered_at desc,d.id) from discussed d),'[]'),
    'previous_feedback',coalesce((select jsonb_agg(to_jsonb(r) order by r.revision desc,r.id,r.development_id) from reactions r),'[]'),
    'open_reactions',coalesce((select jsonb_agg(to_jsonb(r) order by r.revision desc,r.id,r.development_id)
      from reactions r where r.kind='open_reaction' and not exists(select 1 from reactions newer
       where newer.kind='reaction' and newer.development_id=r.development_id and newer.revision>r.revision)),'[]'),
    'taste_dimensions',coalesce((select jsonb_agg(to_jsonb(t) order by t.dimension,t.direction,t.strength,t.confidence,t.evidence_count)
      from relevant_taste t),'[]'),
    'discussion_opportunity',exists(select 1 from recent) and coalesce(
      (j->'last_checkin'->>'occurred_at')::timestamptz<=statement_timestamp()-interval '24 hours',true))
  into result from state left join position p on true
  left join lateral private.current_narrative_publication(p.edition_id) pub on true;
  result:=result||jsonb_build_object('question_mode',case
    when (result->>'discussion_opportunity')::boolean then 'confirmed_narrative'
    when jsonb_array_length(result->'previous_feedback')>0 then 'contextual_feedback'
    else 'progress_only' end);
  return result||jsonb_build_object('context_revision',private.recommendation_hash(result));
end $$;

create function private.reading_checkin_narrative_context(p_owner uuid) returns jsonb
language plpgsql stable set search_path='' as $$
begin
  perform private.recommendation_connector_check(p_owner);
  return private.build_reading_checkin_narrative_context(p_owner);
end $$;

-- Separate optional read for the bridge. Base progress remains independently
-- available if this capability is missing, slow or fails.
create function public.reading_checkin_bridge_narrative_context() returns jsonb
language sql stable security definer set search_path='' as $$
  select private.build_reading_checkin_narrative_context(a.owner_user_id)
  from private.app_state a where a.singleton and a.owner_user_id is not null;
$$;
revoke all on function public.reading_checkin_bridge_narrative_context() from public,anon,authenticated,service_role;
grant execute on function public.reading_checkin_bridge_narrative_context() to service_role;

-- The browser can read a generic completed-section label for its own active book.
-- Raw titles, sources and rows remain outside the browser's database grants.
create function private.reading_room_safe_section(p_book uuid)
returns table(id bigint,sequence_no integer,chapter_number text,chapter_title text,entry_type text,start_page integer,end_page integer)
language sql stable security definer set search_path='' as $$
  select c.* from public.reading_sessions s
  cross join lateral private.completed_narrative_section(s.user_id,s.id) c
  where private.is_owner() and s.user_id=auth.uid() and s.book_id=p_book and s.status='Reading';
$$;

create function private.legacy_checkin_safe_section(p_owner uuid,p_session uuid) returns jsonb
language sql stable security definer set search_path='' as $$
  select jsonb_build_object('sequence_no',c.sequence_no,'entry_type',c.entry_type,'chapter_number',c.chapter_number,
    'chapter_title',c.chapter_title,'start_page',c.start_page,'end_page',c.end_page,'verified',true)
  from private.app_state a cross join lateral private.completed_narrative_section(p_owner,p_session) c
  where a.singleton and a.owner_user_id=p_owner;
$$;

do $$
declare routine regprocedure;
begin
  for routine in select p.oid::regprocedure from pg_proc p join pg_namespace n on n.oid=p.pronamespace
    where n.nspname='private' and (p.proname like '%narrative%' or p.proname in ('reading_room_safe_section','legacy_checkin_safe_section')) loop
    execute format('revoke all on function %s from public,anon,authenticated,service_role',routine);
  end loop;
end $$;
grant execute on function private.reading_room_safe_section(uuid) to authenticated,service_role;
grant execute on function private.legacy_checkin_safe_section(uuid,uuid) to service_role;
revoke all on public.edition_chapters from public,anon,authenticated;
revoke all on sequence public.edition_chapters_id_seq from public,anon,authenticated;

create or replace view public.v_library_chapters with (security_invoker = true) as
select v.id, v.legacy_id, v.title, v.subtitle, v.authors, v.series, v.series_order,
  v.original_publication_year, v.fiction_nonfiction, v.primary_genre, v.themes_tags, v.language, v.synopsis,
  v.overall_status, v.ownership_status, v.reading_priority, v.current_edition_id, v.reference_edition_id,
  v.display_edition_id, v.current_page, v.total_pages, v.progress_percent, v.started_at, v.completed_at,
  v.user_rating_5, v.user_review, v.review_notes, v.reviewed_at, v.cover_url, v.cover_source, v.cover_verified,
  v.edition_format, v.binding, v.publisher, v.imprint, v.edition_year, v.edition_date, v.edition_statement,
  v.printing_impression, v.number_line, v.country, v.condition, v.isbn10, v.isbn13, v.edition_page_count,
  v.open_library_edition_id, v.open_library_work_id, v.google_books_volume_id, v.edition_metadata_source,
  v.metadata_last_fetched_at, v.metadata_match_confidence, v.signed, v.inscription, v.physical_dimensions,
  v.public_rating_provider, v.public_rating_5, v.public_rating_count, v.public_review_count,
  v.public_rating_url, v.public_rating_fetched_at, v.notes,
  ch.id as current_chapter_id, ch.sequence_no as current_chapter_sequence,
  ch.chapter_number as current_chapter_number, ch.chapter_title as current_chapter_title,
  ch.entry_type as current_chapter_type, ch.start_page as current_chapter_start_page,
  ch.end_page as current_chapter_end_page,
  e.chapter_map_source, e.chapter_map_status, e.chapter_map_last_checked_at,
  (ch.id is not null) as has_chapter_map,
  (ch.id is not null) as chapter_encounter_verified
from public.v_library v
left join public.editions e on e.id = v.display_edition_id
left join lateral private.reading_room_safe_section(v.id) ch on v.overall_status='Currently Reading';

create or replace function public.reading_checkin_snapshot(p_user_id uuid)
returns jsonb
language sql
stable
set search_path to 'public', 'pg_temp'
as $$
with state as (
  select public.reading_checkin_progress_state(p_user_id) as j
), ids as (
  select
    nullif(state.j->'current_book'->>'book_id', '')::uuid as book_id,
    nullif(state.j->'active_session'->>'session_id', '')::uuid as session_id
  from state
)
select jsonb_build_object(
  'generated_at', now(),
  'state', state.j,
  'current_chapter', (select private.legacy_checkin_safe_section(p_user_id,ids.session_id) from ids),
  'latest_card_note', (
    select jsonb_build_object(
      'id', n.id, 'book_id', n.book_id, 'session_id', n.session_id,
      'note_text', n.note_text, 'page', n.page, 'progress_percent', n.progress_percent,
      'chapter_number', n.chapter_number, 'chapter_title', null::text,
      'generated_at', n.generated_at
    )
    from ids join public.reading_card_notes n on n.book_id = ids.book_id
    where ids.session_id is not null and n.user_id = p_user_id and n.session_id = ids.session_id
    order by n.generated_at desc, n.created_at desc, n.id desc limit 1
  ),
  'recent_progress', coalesce((
    select jsonb_agg(to_jsonb(x) order by x.logged_at desc, x.id desc)
    from (
      select pl.id, pl.page, pl.total_pages_snapshot, round(pl.progress_percent, 1) as progress_percent,
             pl.logged_at, pl.source, pl.notes
      from ids join public.progress_logs pl on pl.book_id = ids.book_id
      where pl.user_id = p_user_id and (ids.session_id is null or pl.session_id = ids.session_id)
      order by pl.logged_at desc, pl.id desc limit 10
    ) x
  ), '[]'::jsonb),
  'recent_feedback', coalesce((
    select jsonb_agg(to_jsonb(x) order by x.feedback_date desc, x.created_at desc)
    from (
      select rf.id, rf.feedback_date, rf.page_chapter, rf.reading_stage, rf.sentiment, rf.aspect,
             rf.user_feedback, rf.preference_interpretation, rf.evidence_strength, rf.confidence,
             rf.generalisable, rf.created_at
      from ids join public.reading_feedback rf on rf.book_id = ids.book_id
      where rf.user_id = p_user_id
        and (ids.session_id is null or rf.session_id = ids.session_id or rf.session_id is null)
      order by rf.feedback_date desc, rf.created_at desc limit 12
    ) x
  ), '[]'::jsonb),
  'recent_events', coalesce((
    select jsonb_agg(to_jsonb(x) order by x.occurred_at desc, x.id desc)
    from (
      select e.id, e.event_type, e.source, e.payload, e.occurred_at
      from ids join public.library_events e on e.book_id = ids.book_id
      where e.user_id = p_user_id
        and (ids.session_id is null or e.session_id = ids.session_id or e.session_id is null)
      order by e.occurred_at desc, e.id desc limit 15
    ) x
  ), '[]'::jsonb),
  'taste_profile', coalesce((
    select jsonb_agg(to_jsonb(x) order by x.updated_at desc)
    from (
      select tp.id, tp.dimension, tp.preference, tp.direction, tp.strength, tp.confidence,
             tp.evidence_count, tp.first_observed, tp.last_updated, tp.notes, tp.updated_at
      from public.taste_profile tp where tp.user_id = p_user_id
      order by tp.updated_at desc limit 30
    ) x
  ), '[]'::jsonb),
  'up_next', coalesce((
    select jsonb_agg(to_jsonb(x) order by x.position)
    from (
      select uq.position, uq.source, uq.reason, uq.ai_score, uq.confidence, uq.locked,
             b.id as book_id, b.title,
             coalesce((select string_agg(a.name, ', ' order by ba.author_order)
               from public.book_authors ba join public.authors a on a.id = ba.author_id
               where ba.book_id = b.id), '') as authors
      from public.up_next_queue uq join public.books b on b.id = uq.book_id
      where uq.user_id = p_user_id order by uq.position limit 5
    ) x
  ), '[]'::jsonb),
  'active_recommendations', coalesce((
    select jsonb_agg(to_jsonb(x) order by x.display_rank nulls last, x.match_score_10 desc nulls last)
    from (
      select r.id, r.book_id, b.title,
             coalesce((select string_agg(a.name, ', ' order by ba.author_order)
               from public.book_authors ba join public.authors a on a.id = ba.author_id
               where ba.book_id = b.id), '') as authors,
             r.recommendation_strength, r.match_score_10, r.match_confidence, r.why_recommended,
             r.frontend_featured, r.display_rank, r.last_evaluated_at
      from public.recommendations r join public.books b on b.id = r.book_id
      where (r.user_id = p_user_id or r.user_id is null) and r.is_active = true
      order by r.display_rank nulls last, r.match_score_10 desc nulls last limit 20
    ) x
  ), '[]'::jsonb)
)
from state;
$$;

commit;
