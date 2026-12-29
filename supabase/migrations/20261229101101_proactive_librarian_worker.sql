-- Keep reading evidence and historical assessments. Retire only inference work.
create index reading_sessions_completed_by_owner_book on public.reading_sessions(user_id,book_id)
  where status='Completed';

create function private.librarian_book_unread(u uuid,b uuid) returns boolean
language sql stable set search_path='' as $$
  select not exists(select 1 from public.library_entries l
    where l.user_id=u and l.book_id=b and l.overall_status='Read')
    and not exists(select 1 from public.reading_sessions s
      where s.user_id=u and s.book_id=b and s.status='Completed');
$$;

update private.recommendation_work w set version=w.version+1,pending_since=null,review_at=null,
  compatibility=false,relevance=false,reasons='{}',topics='{}',lease_token=null,lease_until=null,
  claim_fingerprint=null,attempts=0
from public.recommendations r where r.id=w.recommendation_id
  and (w.pending_since is not null or w.review_at is not null)
  and not private.librarian_book_unread(w.user_id,r.book_id);

create function private.retire_read_recommendation_work() returns trigger
language plpgsql security definer set search_path='' as $$
begin
  update private.recommendation_work w set version=w.version+1,pending_since=null,review_at=null,
    compatibility=false,relevance=false,reasons='{}',topics='{}',lease_token=null,lease_until=null,
    claim_fingerprint=null,attempts=0
  from public.recommendations r where r.id=w.recommendation_id and r.book_id=new.book_id
    and w.user_id=new.user_id and (w.pending_since is not null or w.review_at is not null);
  return null;
end $$;

create trigger retire_read_recommendation_work after insert or update of overall_status on public.library_entries
  for each row when (new.overall_status='Read') execute function private.retire_read_recommendation_work();
create trigger retire_completed_recommendation_work after insert or update of status on public.reading_sessions
  for each row when (new.status='Completed') execute function private.retire_read_recommendation_work();

create or replace function private.queue_recommendation_changes(u uuid,books uuid[],refs text[],labels text[],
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
      and private.librarian_book_unread(u,r.book_id)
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

create or replace function private.recommendation_work_status(p_owner uuid) returns jsonb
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
  where w.user_id=p_owner and private.librarian_book_unread(w.user_id,r.book_id)
    and r.recommendation_status is distinct from 'Dismissed');
end $$;

create or replace function private.claim_recommendation_work(p_owner uuid,p_limit integer default 8) returns jsonb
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
  if p_limit is null or p_limit not between 1 and 12 then raise exception 'Claim limit must be 1â€“12' using errcode='22023'; end if;
  for w in
    select job.* from private.recommendation_work job
    join public.recommendations r on r.id=job.recommendation_id and r.user_id=job.user_id
    left join public.library_entries l on l.user_id=r.user_id and l.book_id=r.book_id
    where job.user_id=p_owner and r.recommendation_status is distinct from 'Dismissed'
      and private.librarian_book_unread(job.user_id,r.book_id)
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

alter function private.recommendation_inputs(private.recommendation_work,timestamptz)
  rename to recommendation_inputs_for_candidate;
create function private.recommendation_inputs(w private.recommendation_work,as_of timestamptz) returns jsonb
language sql stable set search_path='' as $$
  select private.recommendation_inputs_for_candidate(w,as_of)
  from public.recommendations r where r.id=w.recommendation_id and r.user_id=w.user_id
    and private.librarian_book_unread(w.user_id,r.book_id);
$$;
revoke all on function private.recommendation_inputs(private.recommendation_work,timestamptz)
  from public,anon,authenticated,service_role;

create or replace function private.request_recommendation_review(p_owner uuid,p_id uuid,p_compatibility boolean,
  p_relevance boolean,p_topics text[] default '{}') returns boolean language plpgsql set search_path='' as $$
declare labels text[];
begin
  perform private.recommendation_connector_check(p_owner);
  if p_compatibility is null or p_relevance is null or not (p_compatibility or p_relevance)
    or p_topics is null or cardinality(p_topics)>8 or exists(select 1 from unnest(p_topics) x where x is null or length(x)>100) then
    raise exception 'Invalid review axes or topics' using errcode='22023';
  end if;
  if not exists(select 1 from public.recommendations where id=p_id and user_id=p_owner
      and private.librarian_book_unread(p_owner,book_id) and recommendation_status is distinct from 'Dismissed') then return false; end if;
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


-- Ratings and Taste Profile changes supplement the existing feedback, appetite
-- and journey triggers. They feed the same bounded discovery scopes.
alter table private.librarian_discovery_work add column completed_signal_fingerprint text;

create function private.signal_worker_discovery() returns trigger
language plpgsql security definer set search_path='' set timezone='UTC' as $$
declare material jsonb;
begin
  if new.user_id is null then return null; end if;
  if tg_table_name='taste_profile' then
    material:=private.recommendation_taste_content(new);
    if tg_op='UPDATE' and material=private.recommendation_taste_content(old) then return null; end if;
    if new.strength in ('Moderate','Strong') and new.confidence in ('Medium','High') then
      perform private.queue_librarian_discovery(new.user_id,'taste','taste:'||new.id,clock_timestamp()::text);
    end if;
  elsif (tg_table_name='reading_sessions' and to_jsonb(new)->>'status'='Completed'
      or tg_table_name='library_entries' and to_jsonb(new)->>'overall_status'='Read')
    and new.user_rating_5>=4.5 then
    if tg_op='UPDATE' and new.user_rating_5 is not distinct from old.user_rating_5 and
      coalesce(to_jsonb(old)->>'status',to_jsonb(old)->>'overall_status') in ('Completed','Read') then
      return null;
    end if;
    -- One rating signal per book, even when a canonical review writes both tables.
    perform private.queue_librarian_discovery(new.user_id,'book:'||new.book_id,'rating:'||new.book_id,clock_timestamp()::text);
  end if;
  return null;
end $$;

create trigger worker_discovery_taste after insert or update on public.taste_profile
  for each row execute function private.signal_worker_discovery();
create trigger worker_discovery_session_rating after insert or update of status,user_rating_5 on public.reading_sessions
  for each row execute function private.signal_worker_discovery();
create trigger worker_discovery_library_rating after insert or update of overall_status,user_rating_5 on public.library_entries
  for each row execute function private.signal_worker_discovery();

create or replace function private.librarian_discovery_inputs(w private.librarian_discovery_work) returns jsonb
language sql stable set search_path='' set timezone='UTC' as $$
with refs as (select key ref from jsonb_each(w.sources)),
signals as (
  select r.ref,jsonb_build_object('book_id',f.book_id,'revision',f.updated_at,'content',private.recommendation_feedback_content(f)) data
  from refs r join public.reading_feedback f on f.id=case when r.ref like 'feedback:%' then split_part(r.ref,':',2)::uuid end and f.user_id=w.user_id
    and private.discovery_feedback_qualifies(f)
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
  select r.ref,private.recommendation_taste_content(t)
  from refs r join public.taste_profile t on t.id=case when r.ref like 'taste:%' then split_part(r.ref,':',2)::uuid end
    and t.user_id=w.user_id and t.strength in ('Moderate','Strong') and t.confidence in ('Medium','High')
  union all
  select r.ref,jsonb_build_object('book_id',b.id,'rating',coalesce(s.user_rating_5,l.user_rating_5))
  from refs r join public.books b on b.id=case when r.ref like 'rating:%' then split_part(r.ref,':',2)::uuid end
  left join lateral (select rs.user_rating_5 from public.reading_sessions rs
    where rs.user_id=w.user_id and rs.book_id=b.id and rs.status='Completed' and rs.user_rating_5 is not null
    order by rs.completed_at desc nulls last,rs.id limit 1) s on true
  left join public.library_entries l on l.user_id=w.user_id and l.book_id=b.id and l.overall_status='Read'
  where coalesce(s.user_rating_5,l.user_rating_5)>=4.5
  union all
  select r.ref,jsonb_build_object('month',w.sources->>r.ref,'kind','new_releases')
  from refs r where r.ref='new-releases'
  union all
  select r.ref,jsonb_build_object('topic_key',p.topic_key,'title',p.title,'description',p.description)
  from refs r join public.reading_paths p on p.id=case when r.ref like 'journey:%' then split_part(r.ref,':',2)::uuid end and p.user_id=w.user_id and p.state='accepted'
  where not exists(select 1 from private.thematic_path_revisions h where h.path_id=p.id and h.status='pending')
)
select jsonb_build_object('scope',w.scope,
  'signals',(select coalesce(jsonb_object_agg(ref,data),'{}') from signals),
  'anchor',(select jsonb_build_object('title',b.title,'book_id',b.id,'authors',
    (select coalesce(jsonb_agg(a.name order by ba.author_order,a.id),'[]') from public.book_authors ba
      join public.authors a on a.id=ba.author_id where ba.book_id=b.id),
    'genre',b.primary_genre,'themes',b.themes_tags,'synopsis',left(b.synopsis,800),
    'wildcard',exists(select 1 from public.recommendations r where r.user_id=w.user_id and r.book_id=b.id
      and r.recommendation_strength='Wildcard'))
    from public.books b where b.id=case when w.scope like 'book:%' then split_part(w.scope,':',2)::uuid end),
  'taste',(select coalesce(jsonb_agg(item.content order by item.relevant desc,item.strong desc,item.updated_at desc,item.id),'[]') from (
    select private.recommendation_taste_content(t) content,t.id,t.updated_at,t.strength='Strong' strong,
      private.recommendation_topics(regexp_split_to_array(t.dimension,' / ')) &&
        private.recommendation_topics(array(select coalesce(data->>'topic_key',data#>>'{content,aspect}')
          from signals where coalesce(data->>'topic_key',data#>>'{content,aspect}') is not null)) relevant
    from public.taste_profile t where t.user_id=w.user_id
    order by relevant desc,strong desc nulls last,t.updated_at desc,t.id limit 6
  ) item));
$$;

create or replace function private.resolve_librarian_discovery(p_candidate jsonb) returns jsonb
language plpgsql set search_path='' as $$
declare candidate_title text:=btrim(p_candidate->>'title'); names text[]; ids jsonb;
  found_books uuid[]; catalogue_keys text[]; matched_book uuid; work_key text;
begin
  names:=private.thematic_identity_authors(array_to_string(
    array(select btrim(x) from jsonb_array_elements_text(p_candidate->'authors') x),','));
  ids:=coalesce(p_candidate->'identifiers','{}');
  select array_agg(id) into found_books from (
    select b.id from public.books b
    where private.thematic_identity_text(split_part(b.title,':',1))=private.thematic_identity_text(split_part(candidate_title,':',1))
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
    where private.thematic_identity_text(split_part(c.title,':',1))=private.thematic_identity_text(split_part(candidate_title,':',1))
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

-- Compare what would change a research decision. Source IDs, source clocks and
-- duplicate copies of the same signal do not justify another search.
create function private.librarian_discovery_signal_fingerprint(inputs jsonb) returns text
language sql immutable set search_path='' as $$
  select private.recommendation_hash(coalesce(jsonb_agg(content order by content),'[]'))
  from (select distinct value-array['revision','source_ref','expires_at','id','created_at','updated_at','supersedes_id'] content
    from jsonb_each(inputs->'signals')) s;
$$;

create function private.commit_librarian_discovery(p_owner uuid,p_scope text,p_version bigint,p_token uuid,
  p_fingerprint text,p_result jsonb,p_new_only boolean) returns jsonb
language plpgsql set search_path='' as $$
declare w private.librarian_discovery_work; previous private.librarian_discovery_receipts; candidate jsonb; ordinal bigint;
  resolved jsonb; book uuid; work_key text; author record; recommendation uuid; id_count integer; review_topics text[];
  candidates jsonb:='[]'; receipt jsonb; inputs jsonb; checkpoint jsonb; field text; failure_state text;
  decision text:=p_result->>'decision'; deferred boolean;
begin
  perform private.recommendation_connector_check(p_owner);
  if p_scope is null or length(p_scope)>100 or p_version is null or p_version<1 or p_token is null
    or coalesce(p_fingerprint,'') !~ '^[a-f0-9]{64}$' then
    return jsonb_build_object('status','validation_failed','field','claim');
  end if;
  if not pg_try_advisory_xact_lock(hashtextextended('librarian-discovery-publish:'||p_owner,0)) then
    return jsonb_build_object('status','busy','reason','publication_in_progress');
  end if;
  select * into previous from private.librarian_discovery_receipts r
    where r.user_id=p_owner and r.scope=p_scope and r.version=p_version;
  if found then
    if previous.lease_token<>p_token or previous.payload is distinct from jsonb_build_array(p_fingerprint,p_result) then
      return jsonb_build_object('status','conflict','reason','receipt_key_used');
    end if;
    return previous.result||jsonb_build_object('status','duplicate');
  end if;
  select * into w from private.librarian_discovery_work q where q.user_id=p_owner and q.scope=p_scope for update;
  if not found or w.version<>p_version or w.completed_version>=p_version or w.lease_token is distinct from p_token then
    return jsonb_build_object('status','stale','reason','lease_replaced');
  end if;
  inputs:=private.librarian_discovery_inputs(w);
  if private.recommendation_hash(inputs)<>p_fingerprint then
    return jsonb_build_object('status','stale','reason','inputs_changed');
  end if;
  if decision='researched' then
    checkpoint:=private.save_librarian_discovery_research(p_owner,p_scope,p_version,p_token,p_fingerprint,p_result);
    if checkpoint->>'status'<>'saved' then return checkpoint; end if;
  end if;
  if w.lease_until is null or w.lease_until<=clock_timestamp() then
    return jsonb_build_object('status','stale','reason','lease_expired','research_saved',checkpoint->>'status'='saved');
  end if;
  if (p_scope like 'journey:%' and not exists(select 1 from private.librarian_journey_horizons(p_owner) h
     where 'journey:'||h.path_id=p_scope and h.revision=w.sources->>p_scope))
    or (decision='researched' and inputs->'signals'='{}') then
    return jsonb_build_object('status','stale','reason','inputs_changed');
  end if;
  if jsonb_typeof(p_result) is distinct from 'object' or octet_length(p_result::text)>32000
    or p_result-array['decision','reason','candidates','research_sources']<>'{}'
    or coalesce(decision,'') not in ('researched','no_research_needed')
    or jsonb_typeof(p_result->'reason') is distinct from 'string' or length(btrim(p_result->>'reason')) not between 1 and 800
    or jsonb_typeof(p_result->'candidates') is distinct from 'array'
    or (decision='no_research_needed' and (p_result->'candidates'<>'[]' or p_result ? 'research_sources')) then
    return jsonb_build_object('status','validation_failed','field','result');
  end if;
  if jsonb_array_length(p_result->'candidates')>4 then
    return jsonb_build_object('status','validation_failed','field','candidates');
  end if;

  -- A recoverable write failure rolls back the canonical writes and preserves the research checkpoint.
  begin
    for candidate,ordinal in select value,ord from jsonb_array_elements(p_result->'candidates') with ordinality a(value,ord) loop
      field:=private.librarian_discovery_candidate_error(candidate,inputs->'signals');
      if field is not null then
        return jsonb_build_object('status','validation_failed','field',field,'candidate',ordinal);
      end if;
    end loop;
    if p_result->'candidates'<>'[]' then
      lock table private.reading_order_dependencies,private.reading_order_overrides in share mode nowait;
    end if;
    for candidate,ordinal in select value,ord from jsonb_array_elements(p_result->'candidates') with ordinality a(value,ord) loop
      resolved:=private.resolve_librarian_discovery(candidate);
      book:=(resolved->>'book_id')::uuid;
      work_key:=resolved->>'work_key';
      if resolved->>'status'='ambiguous' or (book is not null and not exists(
        select 1 from public.books b where b.id=book
          and private.thematic_identity_text(split_part(b.title,':',1))=private.thematic_identity_text(split_part(candidate->>'title',':',1))
          and private.thematic_identity_authors(array_to_string(array(select jsonb_array_elements_text(candidate->'authors')),','))=
            array(select distinct private.thematic_identity_text(a.name) name from public.book_authors ba
              join public.authors a on a.id=ba.author_id where ba.book_id=book order by name)
      )) then
        candidates:=candidates||jsonb_build_array(jsonb_build_object('status','ambiguous','title',candidate->>'title'));
        continue;
      end if;
      if book is not null and (private.thematic_work_excluded(p_owner,resolved)
        or not private.librarian_book_unread(p_owner,book)
        or exists(select 1 from public.library_entries l where l.user_id=p_owner and l.book_id=book
          and l.overall_status='Not Interested')) then
        candidates:=candidates||jsonb_build_array(jsonb_build_object('status','excluded','title',candidate->>'title'));
        continue;
      end if;
      if book is not null and candidates @> jsonb_build_array(jsonb_build_object('book_id',book)) then
        candidates:=candidates||jsonb_build_array(jsonb_build_object('status','duplicate_candidate','title',candidate->>'title'));
        continue;
      end if;
      if p_new_only and book is not null and (
        exists(select 1 from public.recommendations r where r.user_id=p_owner and r.book_id=book)
        or exists(select 1 from public.library_entries l where l.user_id=p_owner and l.book_id=book)
      ) then
        candidates:=candidates||jsonb_build_array(jsonb_build_object('status','already_known','title',candidate->>'title'));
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
      end if;
      if work_key is not null then
        update public.collection_catalogue_books c set book_id=book where c.key=work_key and c.book_id is null;
        if not exists(select 1 from public.collection_catalogue_books c where c.key=work_key and c.book_id=book) then
          raise exception 'Catalogue link changed while publishing' using errcode='23505';
        end if;
      end if;
      insert into private.librarian_discovery_identifiers(scheme,identifier,book_id)
        select i.key,i.value,book from jsonb_each_text(coalesce(candidate->'identifiers','{}')) i
        on conflict(scheme,identifier) do update set book_id=excluded.book_id
          where private.librarian_discovery_identifiers.book_id=excluded.book_id;
      get diagnostics id_count=row_count;
      if id_count<>(select count(*) from jsonb_object_keys(coalesce(candidate->'identifiers','{}'))) then
        raise exception 'Conflicting work identifier' using errcode='23505';
      end if;
      perform private.enrich_discovered_book(book,candidate);
      recommendation:=null;
      deferred:=coalesce((candidate->>'defer_recommendation')::boolean,false) or not private.up_next_prerequisites_met(p_owner,book);
      if not deferred then
        recommendation:=private.create_librarian_recommendation(p_owner,'discovery:'||book,book);
        select array_agg(distinct topic) into review_topics from (
          select left(coalesce(signal->>'topic_key',signal#>>'{content,aspect}'),100) topic
          from jsonb_array_elements_text(candidate->'evidence_refs') ref
          cross join lateral (select inputs->'signals'->ref signal) source
        ) themes where topic is not null;
        if cardinality(review_topics)>0 then
          perform private.request_recommendation_review(p_owner,recommendation,true,true,review_topics);
        end if;
      end if;
      candidates:=candidates||jsonb_build_array(jsonb_build_object('status','registered','book_id',book,'work_key',work_key,
        'recommendation_id',recommendation,'title',candidate->>'title','reason',case when deferred then 'reading_order' end));
    end loop;
    if clock_timestamp()>=w.lease_until then
      raise exception 'Discovery lease expired during publication' using errcode='P6001';
    end if;
    receipt:=jsonb_build_object('status','completed','scope',p_scope,'version',p_version,'candidates',candidates);
    insert into private.librarian_discovery_receipts(user_id,scope,version,lease_token,payload,result)
    values(p_owner,p_scope,p_version,p_token,jsonb_build_array(p_fingerprint,p_result),receipt);
    update private.librarian_discovery_work set completed_version=p_version,lease_token=null,lease_until=null,
      completed_signal_fingerprint=private.librarian_discovery_signal_fingerprint(inputs),
      limitation=null,research=null,research_fingerprint=null,available_at=clock_timestamp()+interval '1 day'
    where user_id=p_owner and scope=p_scope;
    return receipt;
  exception
    when sqlstate 'P6001' then
      return jsonb_build_object('status','stale','reason','lease_expired','research_saved',checkpoint->>'status'='saved');
    when lock_not_available or serialization_failure or deadlock_detected then
      return jsonb_build_object('status','busy','reason','database_contention','sqlstate',sqlstate);
    when unique_violation then
      return jsonb_build_object('status','identity_conflict','candidate',ordinal,'sqlstate',sqlstate);
    when data_exception then
      return jsonb_build_object('status','validation_failed','field',coalesce(field,'candidate_metadata'),
        'candidate',ordinal,'sqlstate',sqlstate);
    when insufficient_privilege then
      return jsonb_build_object('status','authorization_failed','sqlstate',sqlstate);
    when others then
      get stacked diagnostics failure_state=returned_sqlstate;
      return jsonb_build_object('status','publication_error','candidate',ordinal,'sqlstate',failure_state);
  end;
end $$;

-- Keep the existing journey and manual discovery connector contract.
create or replace function private.publish_librarian_discovery(p_owner uuid,p_scope text,p_version bigint,p_token uuid,
  p_fingerprint text,p_result jsonb) returns jsonb
language sql set search_path='' as $$
  select private.commit_librarian_discovery(p_owner,p_scope,p_version,p_token,p_fingerprint,p_result,false);
$$;

-- The existing work tables own job state. This ledger binds a worker token to
-- its claim and makes every terminal response verifiable and safe to replay.
create table private.librarian_worker_claims (
  token uuid primary key,
  user_id uuid not null references auth.users(id) on delete cascade,
  kind text not null check(kind in ('discovery','assessment')),
  scope text not null,
  version bigint not null,
  fingerprint text not null,
  claimed_at timestamptz not null default clock_timestamp(),
  lease_until timestamptz not null,
  result_fingerprint text,
  receipt jsonb
);
alter table private.librarian_worker_claims enable row level security;
create index librarian_worker_last_claim on private.librarian_worker_claims(user_id,claimed_at desc);
create index librarian_worker_open_claims on private.librarian_worker_claims(user_id,lease_until)
  where receipt is null;

create function private.claim_librarian_worker_job(p_owner uuid) returns jsonb
language plpgsql set search_path='' set lock_timeout='1s' set timezone='UTC' as $$
declare lane text; last_lane text; item jsonb; batch jsonb; evidence jsonb; job_scope text; fingerprint text;
  checkpoint jsonb; prior jsonb; expired private.librarian_worker_claims; blocked boolean:=false; preflight_error jsonb;
  month_key text:=to_char(statement_timestamp(),'YYYY-MM'); now_at timestamptz:=clock_timestamp();
begin
  perform private.recommendation_connector_check(p_owner);
  if not pg_try_advisory_xact_lock(hashtextextended('librarian-worker-claim:'||p_owner,0)) then
    return jsonb_build_object('status','blocked','reason','claim_in_progress');
  end if;

  -- A dropped run backs off its own item before competing for capacity again.
  for expired in select * from private.librarian_worker_claims
    where user_id=p_owner and receipt is null and lease_until<=now_at for update skip locked
  loop
    begin
      if expired.kind='discovery' then
        update private.librarian_discovery_work w set lease_token=null,lease_until=null,limitation='temporary_failure',
          available_at=now_at+make_interval(mins=>least(360,15*(2^least(w.attempts,5))::integer))
        where w.user_id=p_owner and w.scope=expired.scope and w.lease_token=expired.token;
      else
        update private.recommendation_work w set lease_token=null,lease_until=null,claim_fingerprint=null,
          available_at=now_at+make_interval(secs=>least(3600,30*(1 << least(w.attempts,7)))),retries=w.retries+1
        where w.user_id=p_owner and w.recommendation_id=expired.scope::uuid and w.lease_token=expired.token;
      end if;
      update private.librarian_worker_claims set receipt=jsonb_build_object('status','stale','reason','lease_expired')
        where token=expired.token;
    exception when lock_not_available or deadlock_detected or serialization_failure then
      blocked:=true;
    end;
  end loop;

  select kind into last_lane from private.librarian_worker_claims where user_id=p_owner
    order by claimed_at desc,token limit 1;
  -- Discovery gets the first slot. When both queues stay busy, alternate.
  foreach lane in array (case when last_lane='discovery' then array['assessment','discovery']
    else array['discovery','assessment'] end)
  loop
    if exists(select 1 from private.librarian_worker_claims c where c.user_id=p_owner and c.kind=lane
      and c.receipt is null and c.lease_until>clock_timestamp() and (
        lane='discovery' and exists(select 1 from private.librarian_discovery_work w
          where w.user_id=p_owner and w.scope=c.scope and w.lease_token=c.token)
        or lane='assessment' and exists(select 1 from private.recommendation_work w
          where w.user_id=p_owner and w.recommendation_id::text=c.scope and w.lease_token=c.token))) then
      blocked:=true;
      continue;
    end if;

    -- A lock or delayed retry in either ledger must leave the other lane usable.
    begin
      if lane='discovery' then
        insert into private.librarian_discovery_work as w(user_id,scope,sources,available_at)
        select p_owner,'new-releases',jsonb_build_object('new-releases',month_key),now_at
        where not exists(select 1 from private.librarian_discovery_work x
          where x.user_id=p_owner and x.scope='new-releases' and x.sources->>'new-releases'=month_key)
        on conflict(user_id,scope) do update set sources=excluded.sources,version=w.version+1,
          available_at=excluded.available_at,lease_token=null,lease_until=null,attempts=0,limitation=null
        where w.sources is distinct from excluded.sources;

        for pass in 1..3 loop
          item:=private.claim_librarian_discovery(p_owner,1,true)#>'{items,0}';
          exit when item is null;
          fingerprint:=private.librarian_discovery_signal_fingerprint(item->'inputs');
          if item#>'{inputs,signals}'<>'{}' and not exists(select 1 from private.librarian_discovery_work w
            where w.user_id=p_owner and w.scope=item->>'scope' and w.completed_signal_fingerprint=fingerprint) then
            exit;
          end if;
          -- A withdrawn or already researched signal needs no inference.
          update private.librarian_discovery_work set completed_version=version,lease_token=null,lease_until=null,
            limitation=null,research=null,research_fingerprint=null,available_at=clock_timestamp()+interval '1 day'
            where user_id=p_owner and scope=item->>'scope';
          item:=null;
        end loop;
        if item is null then continue; end if;

        job_scope:=item->>'scope';
        fingerprint:=item->>'fingerprint';
        checkpoint:=case when (item->>'research_matches_inputs')::boolean then item->'research' end;
        select coalesce(jsonb_agg(p.summary order by p.same_scope desc,p.recorded_at desc),'[]') into prior from (
          select r.recorded_at,r.scope=job_scope same_scope,jsonb_build_object('scope',r.scope,
            'reason',r.payload#>>'{1,reason}','titles',coalesce((select jsonb_agg(c->>'title')
              from jsonb_array_elements(r.result->'candidates') c),'[]'),
            'sources',coalesce((select jsonb_agg(s->>'url') from jsonb_array_elements(r.payload#>'{1,research_sources}') s),'[]')) summary
          from private.librarian_discovery_receipts r where r.user_id=p_owner
          order by same_scope desc,r.recorded_at desc,r.scope,r.version desc limit 4
        ) p;

        item:=jsonb_build_object('lease_token',item->'lease_token','lease_until',item->'lease_until',
          'inputs',item->'inputs','prior_research',prior,'saved_research',checkpoint,'max_candidates',4);
      else
        for pass in 1..4 loop
          batch:=private.claim_recommendation_work(p_owner,1);
          item:=batch#>'{items,0}';
          exit when item is not null or (private.recommendation_work_status(p_owner)->>'ready')::integer=0;
        end loop;
        if item is null then continue; end if;
        job_scope:=item->>'recommendation_id';
        fingerprint:=item->>'input_fingerprint';
        evidence:=batch->'evidence';
        item:=(item-array['input_fingerprint','evidence_refs','evidence_revisions'])||jsonb_build_object('evidence',evidence);
      end if;

      insert into private.librarian_worker_claims(token,user_id,kind,scope,version,fingerprint,lease_until)
      values((item->>'lease_token')::uuid,p_owner,lane,job_scope,
        case when lane='discovery' then (select w.version from private.librarian_discovery_work w
          where w.user_id=p_owner and w.scope=job_scope) else (item->>'version')::bigint end,
        fingerprint,(item->>'lease_until')::timestamptz);
      return jsonb_build_object('status','claimed','contract','librarian-worker-v1','kind',lane,
        'job',item-'version');
    exception when lock_not_available or deadlock_detected or serialization_failure then
      blocked:=true;
    when others then
      preflight_error:=jsonb_build_object('status','blocked','reason','lane_preflight_failed','kind',lane,'sqlstate',sqlstate);
    end;
  end loop;
  if preflight_error is not null then return preflight_error; end if;
  if blocked then return jsonb_build_object('status','blocked','reason','active_lease_or_contention'); end if;
  return jsonb_build_object('status','no_work','reason','nothing_ready');
end $$;

create function private.submit_librarian_worker_result(p_owner uuid,p_token uuid,p_result jsonb default null)
returns jsonb language plpgsql set search_path='' set lock_timeout='1s' set timezone='UTC' as $$
declare c private.librarian_worker_claims; response jsonb; material text; limitation text; status text;
  discovery private.librarian_discovery_work; assessment private.recommendation_work; retried boolean;
begin
  perform private.recommendation_connector_check(p_owner);

  -- A null payload reads the committed receipt in a separate tool call.
  if p_result is null then
    return coalesce((select coalesce(w.receipt,jsonb_build_object('status','unsubmitted')) from private.librarian_worker_claims w
      where w.user_id=p_owner and w.token=p_token),jsonb_build_object('status','not_found'));
  end if;
  if jsonb_typeof(p_result)<>'object' or octet_length(p_result::text)>32500 then
    return jsonb_build_object('status','validation_failed','field','envelope');
  end if;
  material:=private.recommendation_hash(p_result);
  select * into c from private.librarian_worker_claims where user_id=p_owner and token=p_token for update;
  if not found then return jsonb_build_object('status','not_found'); end if;
  if c.receipt is not null then
    if c.result_fingerprint is null then return c.receipt; end if;
    if c.result_fingerprint<>material then
      return jsonb_build_object('status','conflict','reason','receipt_key_used');
    end if;
    return jsonb_build_object('status','duplicate','receipt',c.receipt);
  end if;

  if clock_timestamp()>=c.lease_until then
    -- Claim preflight still owns the expired item's backoff.
    return jsonb_build_object('status','stale','reason','lease_expired');
  end if;
  if c.kind='discovery' then
    select * into discovery from private.librarian_discovery_work w where w.user_id=p_owner and w.scope=c.scope for update;
    if not found or discovery.lease_token is distinct from c.token or discovery.version<>c.version then
      response:=jsonb_build_object('status','stale','reason','lease_replaced');
    end if;
  else
    select * into assessment from private.recommendation_work w
      where w.user_id=p_owner and w.recommendation_id=c.scope::uuid for update;
    if not found or assessment.lease_token is distinct from c.token or assessment.version<>c.version then
      response:=jsonb_build_object('status','stale','reason','lease_replaced');
    end if;
  end if;

  if response is null then
    if p_result->>'outcome'='failed' and p_result-array['outcome','reason']='{}'
      and p_result->>'reason' in ('temporary_failure','research_unavailable') then
      limitation:=p_result->>'reason';
      response:=jsonb_build_object('status','failed','reason',limitation);
    elsif p_result->>'outcome' is distinct from 'complete' or p_result-array['outcome','result']<>'{}'
      or jsonb_typeof(p_result->'result') is distinct from 'object' then
      response:=jsonb_build_object('status','validation_failed','field','result');
    else
      begin
        -- Prevent reader state or evidence from changing between the checks and
        -- publication. NOWAIT lets in-flight reader writes finish first.
        lock table public.reading_sessions,public.library_entries,public.reading_feedback,public.taste_profile,
          public.librarian_context_evidence,public.next_read_intents in share mode nowait;
        if c.kind='discovery' then
          lock table public.up_next_exclusions,public.books,public.book_authors,public.authors,public.editions,
            public.collection_catalogue_books,public.recommendations in share row exclusive mode nowait;
          response:=private.commit_librarian_discovery(p_owner,c.scope,c.version,c.token,c.fingerprint,
            p_result->'result',c.scope not like 'journey:%');
        else
          response:=private.publish_recommendation_assessment(p_owner,c.scope::uuid,'worker:'||c.token,
            c.version,c.token,c.fingerprint,p_result->'result');
        end if;
      exception
        when lock_not_available or serialization_failure or deadlock_detected then
          response:=jsonb_build_object('status','busy','reason','database_contention');
        when data_exception then
          response:=jsonb_build_object('status','validation_failed','field','result');
        when insufficient_privilege then
          response:=jsonb_build_object('status','authorization_failed');
        when others then
          response:=jsonb_build_object('status','publication_error','sqlstate',sqlstate);
      end;
    end if;
  end if;

  status:=response->>'status';
  if c.kind='discovery' and status='stale' and response->>'reason'='inputs_changed' then
    update private.librarian_discovery_work set lease_token=null,lease_until=null,research=null,research_fingerprint=null,
      available_at=clock_timestamp(),limitation=null where user_id=p_owner and scope=c.scope and lease_token=c.token;
  elsif status not in ('completed','published','duplicate','stale') then
    if c.kind='discovery' then
      retried:=private.retry_librarian_discovery(p_owner,c.scope,c.version,c.token,
        coalesce(limitation,case when status in ('validation_failed','identity_conflict','publication_error') then status
          when status='busy' then 'temporary_failure' else 'publication_error' end));
      if retried and status in ('validation_failed','identity_conflict') then
        update private.librarian_discovery_work set research=null,research_fingerprint=null
          where user_id=p_owner and scope=c.scope;
      end if;
    else
      retried:=private.retry_recommendation_work(p_owner,c.scope::uuid,c.version,c.token);
    end if;
    if not retried then
      return jsonb_build_object('status','stale','reason','lease_expired');
    end if;
    response:=response||jsonb_build_object('retry_scheduled',true);
  end if;

  if status='stale' and response->>'reason'='lease_expired' then return response; end if;
  update private.librarian_worker_claims set receipt=response,result_fingerprint=material where token=c.token;
  return response;
exception when lock_not_available or serialization_failure or deadlock_detected then
  return jsonb_build_object('status','blocked','reason','result_in_progress_or_contention');
end $$;

revoke all on table private.librarian_worker_claims from public,anon,authenticated,service_role;
revoke all on function private.librarian_book_unread(uuid,uuid),private.retire_read_recommendation_work(),
  private.signal_worker_discovery(),private.librarian_discovery_signal_fingerprint(jsonb),
  private.commit_librarian_discovery(uuid,text,bigint,uuid,text,jsonb,boolean),
  private.claim_librarian_worker_job(uuid),private.submit_librarian_worker_result(uuid,uuid,jsonb)
  from public,anon,authenticated,service_role;
