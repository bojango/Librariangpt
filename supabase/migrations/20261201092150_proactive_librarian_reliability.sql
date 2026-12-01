-- Keep work in the discovery queue until its canonical writes and receipt commit.
alter table private.librarian_discovery_work
  add column research jsonb,
  add column research_fingerprint text;

create or replace function private.claim_librarian_discovery(p_owner uuid,p_limit integer default 2,p_due_only boolean default true)
returns jsonb language plpgsql set search_path='' as $$
declare item record; claimed jsonb; now_at timestamptz:=clock_timestamp();
begin
  perform private.recommendation_connector_check(p_owner);
  if p_limit is null or p_limit not between 1 and 3 or p_due_only is null then
    raise exception 'Choose one to three work items' using errcode='22023';
  end if;
  for item in select * from private.librarian_journey_horizons(p_owner) order by path_id loop
    perform private.queue_librarian_discovery(p_owner,'journey:'||item.path_id,'journey:'||item.path_id,item.revision);
  end loop;
  with horizons as materialized (select * from private.librarian_journey_horizons(p_owner)), due as (
    select w.user_id,w.scope from private.librarian_discovery_work w
    where w.user_id=p_owner and w.version>w.completed_version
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
  select coalesce(jsonb_agg(to_jsonb(c)-array['user_id','sources','research_fingerprint']||jsonb_build_object(
    'inputs',i.data,'fingerprint',f.hash,'research_matches_inputs',coalesce(c.research_fingerprint=f.hash,false))
    order by c.available_at,c.scope),'[]') into claimed
  from claims c cross join lateral (select private.librarian_discovery_inputs(c) data) i
    cross join lateral (select private.recommendation_hash(i.data) hash) f;
  return jsonb_build_object('owner_id',p_owner,'items',claimed);
end $$;

create or replace function private.retry_librarian_discovery(p_owner uuid,p_scope text,p_version bigint,p_token uuid,p_limitation text)
returns boolean language plpgsql set search_path='' as $$
begin
  perform private.recommendation_connector_check(p_owner);
  if coalesce(p_limitation,'') not in ('research_unavailable','temporary_failure','fresh_inputs_required',
    'validation_failed','identity_conflict','publication_error') then
    raise exception 'Unknown research limitation' using errcode='22023';
  end if;
  update private.librarian_discovery_work w set limitation=p_limitation,lease_token=null,lease_until=null,
    available_at=clock_timestamp()+case when p_limitation='research_unavailable' then interval '1 day'
      else make_interval(mins=>least(360,15*(2^least(w.attempts,5))::integer)) end
  where w.user_id=p_owner and w.scope=p_scope and w.version=p_version and w.lease_token=p_token
    and w.version>w.completed_version and w.lease_until>clock_timestamp();
  return found;
end $$;

create or replace function private.librarian_discovery_status() returns jsonb
language sql stable set search_path='' as $$
  with owner as materialized (select private.up_next_connector_owner() u),
  horizons as materialized (select h.* from owner cross join lateral private.librarian_journey_horizons(u) h)
  select jsonb_build_object('owner_id',u,'pending',count(w.scope),'due',count(w.scope) filter(where
    w.available_at<=statement_timestamp() and (w.lease_until is null or w.lease_until<=statement_timestamp())
    and (w.scope not like 'journey:%' or exists(select 1 from horizons h where w.scope='journey:'||h.path_id))),
    'saved_research',count(w.scope) filter(where w.research is not null),
    'research_unavailable',count(w.scope) filter(where w.limitation='research_unavailable'),
    'short_journeys',(select count(*) from horizons h
      where not exists(select 1 from private.librarian_discovery_work x where x.user_id=u and x.scope='journey:'||h.path_id
        and x.sources->>x.scope=h.revision)))
  from owner left join private.librarian_discovery_work w on w.user_id=u and w.version>w.completed_version group by u;
$$;

create function private.save_librarian_discovery_research(p_owner uuid,p_scope text,p_version bigint,p_token uuid,
  p_fingerprint text,p_result jsonb) returns jsonb
language plpgsql set search_path='' as $$
declare w private.librarian_discovery_work;
begin
  perform private.recommendation_connector_check(p_owner);
  if coalesce(p_fingerprint,'') !~ '^[a-f0-9]{64}$' or jsonb_typeof(p_result) is distinct from 'object'
    or octet_length(p_result::text)>32000 or p_result->>'decision' is distinct from 'researched'
    or jsonb_typeof(p_result->'candidates') is distinct from 'array'
    or not private.librarian_research_sources_valid(p_result->'research_sources') then
    return jsonb_build_object('status','validation_failed','field','research_sources_or_envelope');
  end if;
  select * into w from private.librarian_discovery_work q where q.user_id=p_owner and q.scope=p_scope for update;
  if not found or w.version is distinct from p_version or w.completed_version>=p_version
    or p_token is null or w.lease_token is distinct from p_token then
    return jsonb_build_object('status','stale','reason','lease_replaced');
  end if;
  if private.recommendation_hash(private.librarian_discovery_inputs(w))<>p_fingerprint then
    return jsonb_build_object('status','stale','reason','inputs_changed');
  end if;
  -- The last claimant may save sourced research after expiry until another claimant takes over.
  update private.librarian_discovery_work set research=p_result,research_fingerprint=p_fingerprint
    where user_id=p_owner and scope=p_scope;
  return jsonb_build_object('status','saved','scope',p_scope,'version',p_version,
    'lease_expired',coalesce(w.lease_until<=clock_timestamp(),true));
end $$;

create function private.librarian_discovery_candidate_error(candidate jsonb,signals jsonb) returns text
language plpgsql immutable set search_path='' as $$
declare metadata jsonb:=candidate->'metadata'; ids jsonb:=candidate->'identifiers';
  edition jsonb:=metadata->'edition'; rating jsonb:=metadata->'goodreads'; journey jsonb:=candidate->'journey_addition';
  field text;
begin
  if jsonb_typeof(candidate) is distinct from 'object' or candidate-array['title','authors','fiction_nonfiction',
    'publication_year','identifiers','sources','narrative','compatibility','appetite','journey_fit','potential_frustrations',
    'reading_order','evidence_quality','evidence_refs','defer_recommendation','metadata','journey_addition']<>'{}' then return 'candidate'; end if;
  if jsonb_typeof(candidate->'title') is distinct from 'string' or length(btrim(candidate->>'title')) not between 1 and 300 then return 'title'; end if;
  if jsonb_typeof(candidate->'authors') is distinct from 'array' then return 'authors'; end if;
  if jsonb_array_length(candidate->'authors') not between 1 and 6 or exists(select 1 from jsonb_array_elements(candidate->'authors') x
    where jsonb_typeof(x)<>'string' or length(btrim(x#>>'{}')) not between 1 and 120 or x#>>'{}' like '%,%') then return 'authors'; end if;
  if coalesce(candidate->>'fiction_nonfiction','') not in ('Fiction','Nonfiction') then return 'fiction_nonfiction'; end if;
  if candidate ? 'publication_year' then
    if coalesce(candidate->>'publication_year','') !~ '^[0-9]{1,4}$' then return 'publication_year'; end if;
    if (candidate->>'publication_year')::int not between 1 and 2200 then return 'publication_year'; end if;
  end if;
  if ids is not null and (jsonb_typeof(ids)<>'object' or ids-array['isbn13','open_library_work']<>'{}'
    or (ids ? 'isbn13' and (coalesce(ids->>'isbn13','') !~ '^[0-9]{13}$' or private.scan_isbn13(ids->>'isbn13') is null))
    or (ids ? 'open_library_work' and coalesce(ids->>'open_library_work','') !~ '^OL[0-9]+W$')) then return 'identifiers'; end if;
  if not private.librarian_research_sources_valid(candidate->'sources') then return 'sources'; end if;
  if candidate ? 'defer_recommendation' and jsonb_typeof(candidate->'defer_recommendation')<>'boolean' then return 'defer_recommendation'; end if;
  if jsonb_typeof(candidate->'evidence_refs') is distinct from 'array' then return 'evidence_refs'; end if;
  if jsonb_array_length(candidate->'evidence_refs') not between 1 and 6 or exists(
    select 1 from jsonb_array_elements_text(candidate->'evidence_refs') ref where ref is null or not (signals ? ref)
  ) then return 'evidence_refs'; end if;
  foreach field in array array['narrative','compatibility','appetite','journey_fit','potential_frustrations','reading_order','evidence_quality'] loop
    if jsonb_typeof(candidate->field) is distinct from 'string' or length(btrim(candidate->>field)) not between 1 and 650 then
      return field;
    end if;
  end loop;
  if metadata is not null and (jsonb_typeof(metadata)<>'object'
    or metadata-array['subtitle','synopsis','genre','cover_url','edition','goodreads']<>'{}') then return 'metadata'; end if;
  foreach field in array array['subtitle','synopsis','genre','cover_url'] loop
    if metadata ? field and (jsonb_typeof(metadata->field)<>'string' or length(btrim(metadata->>field)) not between 1 and
      case field when 'synopsis' then 2400 when 'cover_url' then 600 when 'subtitle' then 350 else 120 end) then return 'metadata.'||field; end if;
  end loop;
  if metadata ? 'cover_url' and metadata->>'cover_url' !~ '^https://[A-Za-z0-9.-]+/[^[:space:]]+$' then return 'metadata.cover_url'; end if;
  if edition is not null then
    if jsonb_typeof(edition)<>'object' or edition-array['page_count','publisher','format','publication_year','source_url']<>'{}'
      or ids->>'isbn13' is null or coalesce(edition->>'source_url','') !~ '^https://[A-Za-z0-9.-]+/[^[:space:]]+$'
      or length(edition->>'source_url')>600
      or (edition ? 'page_count' and coalesce(edition->>'page_count','') !~ '^[1-9][0-9]{0,4}$')
      or (edition ? 'publication_year' and coalesce(edition->>'publication_year','') !~ '^[1-9][0-9]{0,3}$')
      or exists(select 1 from jsonb_each(edition) x where x.key in ('publisher','format')
        and (jsonb_typeof(x.value)<>'string' or length(btrim(x.value#>>'{}')) not between 1 and 180)) then return 'metadata.edition'; end if;
    if coalesce((edition->>'publication_year')::int,0)>2200 then return 'metadata.edition.publication_year'; end if;
  end if;
  if rating is not null then
    if jsonb_typeof(rating)<>'object' or rating-array['rating_5','rating_count','source_url','retrieved_on']<>'{}'
      or coalesce(rating->>'rating_5','') !~ '^[1-5]([.][0-9]{1,2})?$'
      or coalesce(rating->>'source_url','') !~ '^https://(www[.])?goodreads[.]com/(en/)?book/show/[0-9]+([./?#_-][^[:space:]]*)?$'
      or length(rating->>'source_url')>600 or coalesce(rating->>'retrieved_on','') !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'
      or (rating ? 'rating_count' and coalesce(rating->>'rating_count','') !~ '^[1-9][0-9]{0,11}$') then return 'metadata.goodreads'; end if;
    if (rating->>'rating_5')::numeric>5 then return 'metadata.goodreads.rating_5'; end if;
  end if;
  if journey is not null and (jsonb_typeof(journey)<>'object' or journey-array['path_id','reasoning']<>'{}'
    or coalesce(journey->>'path_id','') !~ '^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$'
    or jsonb_typeof(journey->'reasoning') is distinct from 'string'
    or length(btrim(journey->>'reasoning')) not between 1 and 500) then return 'journey_addition'; end if;
  return null;
end $$;

create function private.enrich_discovered_book(p_book uuid,p_candidate jsonb) returns void
language plpgsql set search_path='' set timezone='UTC' as $$
declare metadata jsonb:=p_candidate->'metadata'; edition jsonb:=metadata->'edition'; rating jsonb:=metadata->'goodreads';
  isbn text:=p_candidate#>>'{identifiers,isbn13}'; edition_id uuid; retrieved date;
begin
  -- Canonical metadata and the edition for a known ISBN are independent of Library membership.
  update public.books b set subtitle=coalesce(b.subtitle,btrim(metadata->>'subtitle')),
    synopsis=coalesce(nullif(btrim(b.synopsis),''),btrim(metadata->>'synopsis'),btrim(p_candidate->>'narrative')),
    primary_genre=coalesce(nullif(btrim(b.primary_genre),''),btrim(metadata->>'genre')),
    original_publication_year=coalesce(b.original_publication_year,(p_candidate->>'publication_year')::int),
    fiction_nonfiction=coalesce(b.fiction_nonfiction,p_candidate->>'fiction_nonfiction')
  where b.id=p_book and b.metadata_status<>'manual'
    and (b.synopsis is null or btrim(b.synopsis)='' or (b.primary_genre is null and metadata ? 'genre')
      or (b.subtitle is null and metadata ? 'subtitle') or (b.original_publication_year is null and p_candidate ? 'publication_year')
      or b.fiction_nonfiction is null);
  if metadata ? 'cover_url' then
    update public.books b set cover_url_preferred=metadata->>'cover_url',cover_source='Librarian discovery',cover_provenance='automatic'
    where b.id=p_book and b.metadata_status<>'manual' and not coalesce(b.cover_locked,false)
      and b.cover_provenance is null and b.legacy_display_cover_edition_id is null and b.cover_url_preferred is null;
  end if;
  if isbn is not null and exists(select 1 from public.books b where b.id=p_book and b.metadata_status<>'manual') then
    -- An observed pagination belongs to this edition. Existing, verified and manually corrected copies stay authoritative.
    select e.id into edition_id from public.editions e where e.book_id=p_book and replace(e.isbn13,'-','')=isbn
      order by e.id limit 1;
    if edition_id is null then
      insert into public.editions(book_id,isbn13,publisher,format,publication_year,page_count,metadata_source,metadata_payload)
      values(p_book,isbn,btrim(edition->>'publisher'),btrim(edition->>'format'),(edition->>'publication_year')::int,
        (edition->>'page_count')::int,'Librarian discovery',jsonb_build_object('librarian_discovery',edition))
      on conflict(isbn13) where isbn13 is not null do nothing returning id into edition_id;
      if edition_id is null then raise exception 'ISBN claimed while publishing' using errcode='23505'; end if;
    elsif edition is not null then
      update public.editions e set publisher=coalesce(e.publisher,btrim(edition->>'publisher')),
        format=coalesce(e.format,btrim(edition->>'format')),publication_year=coalesce(e.publication_year,(edition->>'publication_year')::int),
        page_count=coalesce(e.page_count,(edition->>'page_count')::int)
      where e.id=edition_id and not coalesce(e.identity_locked,false) and not coalesce(e.exact_copy_verified,false)
        and not coalesce(e.page_count_verified,false) and e.printed_pagination_verified_at is null
        and (e.publisher is null and edition ? 'publisher' or e.format is null and edition ? 'format'
          or e.publication_year is null and edition ? 'publication_year' or e.page_count is null and edition ? 'page_count');
    end if;
    update public.books set reference_edition_id=edition_id where id=p_book and reference_edition_id is null
      and metadata_status<>'manual';
  end if;
  if rating is not null then
    retrieved:=(rating->>'retrieved_on')::date;
    if retrieved>current_date or retrieved<date '2007-01-01' then
      raise exception 'Invalid Goodreads retrieval date' using errcode='22023';
    end if;
    insert into public.public_ratings(book_id,provider,rating_5,rating_count,source_url,provider_book_id,fetched_at)
    select p_book,'Goodreads',(rating->>'rating_5')::numeric,(rating->>'rating_count')::bigint,rating->>'source_url',
      mapping.book_id,retrieved::timestamptz
    from (select substring(rating->>'source_url' from '/book/show/([0-9]+)') book_id) mapping
    where not exists(select 1 from public.public_ratings r where r.provider='Goodreads' and r.book_id<>p_book
      and r.provider_book_id=mapping.book_id)
    on conflict(book_id,provider) do nothing;
  end if;
end $$;

create or replace function private.publish_librarian_discovery(p_owner uuid,p_scope text,p_version bigint,p_token uuid,
  p_fingerprint text,p_result jsonb) returns jsonb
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
      if book is not null and private.thematic_work_excluded(p_owner,resolved) then
        candidates:=candidates||jsonb_build_array(jsonb_build_object('status','excluded','title',candidate->>'title'));
        continue;
      end if;
      if book is not null and candidates @> jsonb_build_array(jsonb_build_object('book_id',book)) then
        candidates:=candidates||jsonb_build_array(jsonb_build_object('status','duplicate_candidate','title',candidate->>'title'));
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
    receipt:=jsonb_build_object('status','completed','scope',p_scope,'version',p_version,'candidates',candidates);
    insert into private.librarian_discovery_receipts(user_id,scope,version,lease_token,payload,result)
    values(p_owner,p_scope,p_version,p_token,jsonb_build_array(p_fingerprint,p_result),receipt);
    update private.librarian_discovery_work set completed_version=p_version,lease_token=null,lease_until=null,
      limitation=null,research=null,research_fingerprint=null,available_at=clock_timestamp()+interval '1 day'
    where user_id=p_owner and scope=p_scope;
    return receipt;
  exception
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

create function private.read_librarian_discovery_receipt(p_owner uuid,p_scope text,p_version bigint) returns jsonb
language plpgsql stable set search_path='' as $$
begin
  perform private.recommendation_connector_check(p_owner);
  return coalesce((select r.result||jsonb_build_object('status','committed','recorded_at',r.recorded_at,'candidates',
    coalesce((select jsonb_agg(c.value||jsonb_build_object('book_persisted',b.id is not null,
      'recommendation_persisted',rec.id is not null,'recommendation_status',rec.recommendation_status,
      'goodreads_persisted',exists(select 1 from public.public_ratings p where p.book_id=b.id and p.provider='Goodreads' and p.rating_5 between 1 and 5),
      'assessment_id',(select id from public.recommendation_assessments a where a.recommendation_id=rec.id
        and a.user_id=p_owner order by a.work_version desc limit 1)) order by c.ord)
      from jsonb_array_elements(r.result->'candidates') with ordinality c(value,ord)
      left join public.books b on b.id=(c.value->>'book_id')::uuid
      left join public.recommendations rec on rec.id=(c.value->>'recommendation_id')::uuid and rec.user_id=p_owner and rec.book_id=b.id),'[]'))
    from private.librarian_discovery_receipts r where r.user_id=p_owner and r.scope=p_scope and r.version=p_version),
    jsonb_build_object('status','not_found'));
end $$;

revoke all on function private.save_librarian_discovery_research(uuid,text,bigint,uuid,text,jsonb),
  private.librarian_discovery_candidate_error(jsonb,jsonb),private.enrich_discovered_book(uuid,jsonb),
  private.read_librarian_discovery_receipt(uuid,text,bigint) from public,anon,authenticated,service_role;

-- Group reviews keep their existing pending state and one-per-path constraint.
-- Each independent review uses the same revision and decision history.
alter table private.thematic_path_revisions drop constraint thematic_path_revisions_status_check,
  add constraint thematic_path_revisions_status_check check(status in ('pending','awaiting_decision','applied','declined','superseded')),
  drop constraint thematic_path_revisions_action_check,
  add constraint thematic_path_revisions_action_check check(action in
    ('propose','accept','decline','edit','pause','resume','archive','focus','reorder','accept_addition','reject_addition'));
create unique index thematic_path_pending_addition on private.thematic_path_revisions(path_id,(payload#>'{entries,0,book,identity}'))
  where status='awaiting_decision';

create function private.thematic_cited_evidence(p_evidence jsonb,p_refs jsonb) returns jsonb
language sql immutable set search_path='' as $$
  select coalesce(jsonb_agg(e order by e->>'ref'),'[]') from jsonb_array_elements(p_evidence) e
  where p_refs ? (e->>'ref');
$$;

create function private.try_lock_thematic_review_inputs() returns boolean
language plpgsql set search_path='' as $$
begin
  lock table private.app_state,public.librarian_context_evidence,public.reading_feedback,public.reading_sessions,
    public.books,public.authors,public.book_authors,public.collection_catalogue_books,public.recommendations,
    public.recommendation_assessments,public.recommendation_readings,public.recommendation_outcomes,public.library_entries,
    public.up_next_exclusions,private.reading_order_dependencies,private.reading_order_overrides in share mode nowait;
  return true;
exception when lock_not_available then return false;
end $$;

create function private.thematic_addition_sequence(u uuid,p_path uuid,p_items jsonb,p_anchor uuid) returns jsonb
language plpgsql stable set search_path='' as $$
declare baseline jsonb:=private.thematic_order_members(u,p_path); ordered jsonb; warnings jsonb;
begin
  if (select count(*) from jsonb_array_elements(baseline) m
    where m->>'selection'<>'skipped' and m#>>'{book,reading_state}'='upcoming')>=40
    and private.thematic_entry(u,p_items#>'{0,book}')->>'reading_state'='upcoming' then
    return jsonb_build_object('status','entry_limit');
  end if;
  ordered:=private.thematic_insert_sequence(u,baseline,p_items,p_anchor);
  if ordered is null then return jsonb_build_object('status','stale','reason','insertion_anchor_changed'); end if;
  warnings:=private.thematic_order_issues(u,ordered);
  if not private.thematic_order_issues(u,baseline) @> warnings then
    return jsonb_build_object('status','dependency_blocked','warnings',warnings);
  end if;
  return jsonb_build_object('status','ready','ordered',ordered);
end $$;

create function private.thematic_addition_current(u uuid,p_prior private.thematic_path_revisions,p_evidence jsonb,p_items jsonb)
returns boolean language sql stable set search_path='' as $$
  select case when p_prior.id is not null and p_prior.recorded_at>statement_timestamp()-interval '30 days'
    and p_prior.evidence->'cited'=private.thematic_cited_evidence(p_evidence,p_prior.payload->'evidence_refs')
    and private.thematic_supported(p_evidence,p_prior.payload->'evidence_refs')
    then private.thematic_addition_sequence(u,p_prior.path_id,p_items,(p_prior.payload->>'insert_before')::uuid)->>'status'='ready'
    else false end;
$$;

create function private.publish_thematic_addition(p_owner uuid,p_request_key text,p_path uuid,
  p_expected_revision integer,p_evidence_revision text,p_proposal jsonb) returns jsonb
language plpgsql set search_path='' as $$
declare p public.reading_paths; prior private.thematic_path_revisions; evidence jsonb; items jsonb; cited jsonb;
  envelope jsonb; facts jsonb; proposed uuid; anchor uuid; sequence jsonb; refs jsonb:=p_proposal->'evidence_refs';
begin
  perform private.recommendation_connector_check(p_owner);
  if coalesce(p_request_key,'') !~ '^[A-Za-z0-9][A-Za-z0-9:._/-]{0,159}$' or p_path is null
    or p_expected_revision is null or p_expected_revision<0 or coalesce(p_evidence_revision,'') !~ '^[0-9a-f]{64}$'
    or jsonb_typeof(p_proposal) is distinct from 'object' or octet_length(p_proposal::text)>6000
    or p_proposal-array['book_id','work_key','reasoning','evidence_refs','insert_before']<>'{}'
    or num_nonnulls(p_proposal->>'book_id',p_proposal->>'work_key')<>1
    or (p_proposal->>'book_id') !~* '^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$'
    or length(p_proposal->>'work_key')>180
    or jsonb_typeof(p_proposal->'reasoning') is distinct from 'string'
    or length(btrim(p_proposal->>'reasoning')) not between 1 and 500
    or (p_proposal ? 'insert_before' and coalesce(p_proposal->>'insert_before','') !~ '^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$') then
    raise exception 'Invalid individual journey proposal' using errcode='22023';
  end if;
  if not pg_try_advisory_xact_lock(hashtextextended('thematic-path:'||p_owner,0)) then
    return jsonb_build_object('status','busy');
  end if;
  envelope:=jsonb_build_array(p_path,p_expected_revision,p_evidence_revision,p_proposal);
  select h.* into prior from private.thematic_path_revisions h join public.reading_paths j on j.id=h.path_id
    where j.user_id=p_owner and h.request_key=p_request_key;
  if found then
    if prior.payload->'request' is distinct from envelope then raise exception 'Request key already used' using errcode='22023'; end if;
    return jsonb_build_object('status','duplicate','path_id',prior.path_id,'proposal_id',prior.id,'proposal_status',prior.status);
  end if;
  if not private.try_lock_thematic_review_inputs() then return jsonb_build_object('status','busy'); end if;
  perform private.recommendation_connector_check(p_owner);
  select * into p from public.reading_paths where id=p_path and user_id=p_owner and kind='thematic' for update;
  if p.id is null or p.state<>'accepted' or p.revision<>p_expected_revision then
    return jsonb_build_object('status','stale','reason','journey_changed');
  end if;
  if exists(select 1 from private.thematic_path_revisions where path_id=p.id and status='pending') then
    return jsonb_build_object('status','pending_group_review','path_id',p.id);
  end if;
  evidence:=private.thematic_path_evidence(p_owner,p.topic_key,clock_timestamp());
  if private.recommendation_hash(evidence)<>p_evidence_revision then return jsonb_build_object('status','stale','reason','evidence_changed'); end if;
  if not private.thematic_citations(evidence,refs,2,6) then raise exception 'Cite two to six snapshot references' using errcode='22023'; end if;
  if not private.thematic_supported(evidence,refs) then return jsonb_build_object('status','insufficient_evidence'); end if;
  cited:=private.thematic_cited_evidence(evidence,refs);
  facts:=private.thematic_book_facts((p_proposal->>'book_id')::uuid,p_proposal->>'work_key');
  if facts is null then return jsonb_build_object('status','unknown_book'); end if;
  items:=private.thematic_entries(p_owner,p.id,jsonb_build_array(jsonb_build_object('book',facts,
    'reasoning',p_proposal->>'reasoning','evidence_refs',refs)));
  if items is null or private.thematic_work_excluded(p_owner,facts) then return jsonb_build_object('status','excluded'); end if;

  select * into prior from private.thematic_path_revisions h where h.path_id=p.id and h.status='awaiting_decision'
    and h.payload#>'{entries,0,book,identity}'=facts->'identity';
  anchor:=(p_proposal->>'insert_before')::uuid;
  if private.thematic_addition_current(p_owner,prior,evidence,items) then
    return jsonb_build_object('status','pending_review','path_id',p.id,'proposal_id',prior.id);
  end if;
  sequence:=private.thematic_addition_sequence(p_owner,p.id,items,anchor);
  if sequence->>'status'<>'ready' then return sequence; end if;
  update private.thematic_path_revisions set status='superseded' where id=prior.id and status='awaiting_decision';
  insert into private.thematic_path_revisions(path_id,request_key,base_revision,action,status,payload,evidence)
  values(p.id,p_request_key,p.revision,'propose','awaiting_decision',jsonb_build_object('request',envelope,'entries',items,
    'reason',btrim(p_proposal->>'reasoning'),'insert_before',anchor,'evidence_refs',refs),
    jsonb_build_object('revision',p_evidence_revision,'cited',cited)) returning id into proposed;
  return jsonb_build_object('status','proposed','path_id',p.id,'proposal_id',proposed,'revision',p.revision);
end $$;

create function private.change_thematic_addition(p_path uuid,p_expected_revision integer,p_proposal uuid,p_decision text)
returns jsonb language plpgsql security definer set search_path='' as $$
declare u uuid:=auth.uid(); p public.reading_paths; proposal private.thematic_path_revisions; evidence jsonb;
  items jsonb; sequence jsonb; position_added integer;
begin
  if u is null or not private.is_owner() then raise exception 'Not authorized' using errcode='42501'; end if;
  if p_path is null or p_proposal is null or p_expected_revision is null or p_expected_revision<0
    or coalesce(p_decision,'') not in ('accept','reject') then
    raise exception 'Invalid journey addition decision' using errcode='22023';
  end if;
  perform pg_advisory_xact_lock(hashtextextended('thematic-path:'||u,0));
  select * into p from public.reading_paths where id=p_path and user_id=u and kind='thematic' for update;
  if p.id is null or p.revision<>p_expected_revision or p.state not in ('accepted','paused') then
    return jsonb_build_object('status','stale','reason','journey_changed');
  end if;
  select * into proposal from private.thematic_path_revisions where id=p_proposal and path_id=p.id and status='awaiting_decision';
  if not found then return jsonb_build_object('status','stale','reason','proposal_changed'); end if;

  if p_decision='accept' then
    if p.state<>'accepted' then return jsonb_build_object('status','stale','reason','journey_paused'); end if;
    if not private.try_lock_thematic_review_inputs() then return jsonb_build_object('status','busy'); end if;
    if not private.is_owner() then raise exception 'Not authorized' using errcode='42501'; end if;
    evidence:=private.thematic_path_evidence(u,p.topic_key,clock_timestamp());
    if proposal.recorded_at<=clock_timestamp()-interval '30 days'
      or proposal.evidence->'cited' is distinct from private.thematic_cited_evidence(evidence,proposal.payload->'evidence_refs')
      or not private.thematic_supported(evidence,proposal.payload->'evidence_refs') then
      return jsonb_build_object('status','stale','reason','evidence_changed');
    end if;
    items:=private.thematic_entries(u,p.id,proposal.payload->'entries');
    if items is null or private.thematic_work_excluded(u,items#>'{0,book}') then
      return jsonb_build_object('status','stale','reason','book_changed_or_excluded');
    end if;
    sequence:=private.thematic_addition_sequence(u,p.id,items,(proposal.payload->>'insert_before')::uuid);
    if sequence->>'status'<>'ready' then return sequence; end if;
    update public.reading_path_entries e set position=(x->>'position')::int
      from jsonb_array_elements(sequence->'ordered') x where e.path_id=p.id and e.id=(x->>'id')::uuid
        and e.position<>(x->>'position')::int;
    insert into public.reading_path_entries(path_id,user_id,book_id,work_key,position,selection,reasoning)
      select p.id,u,(x#>>'{book,book_id}')::uuid,x#>>'{book,work_key}',(x->>'position')::int,'recommended',x->>'reasoning'
      from jsonb_array_elements(sequence->'ordered') x where x->>'id' is null returning position into position_added;
  end if;
  update private.thematic_path_revisions set status=case p_decision when 'accept' then 'applied' else 'declined' end
    where id=proposal.id;
  insert into private.thematic_path_revisions(path_id,base_revision,action,status,proposal_id,payload)
  values(p.id,p.revision,case p_decision when 'accept' then 'accept_addition' else 'reject_addition' end,'applied',proposal.id,
    jsonb_build_object('title',proposal.payload#>>'{entries,0,book,title}','position',position_added,
      'book',proposal.payload#>'{entries,0,book}','reason',proposal.payload->>'reason'));
  update public.reading_paths set revision=revision+1,updated_at=clock_timestamp() where id=p.id returning * into p;
  return jsonb_build_object('status','applied','path',private.thematic_path_card(u,p,true));
end $$;

create function public.change_thematic_addition(p_path uuid,p_expected_revision integer,p_proposal uuid,p_decision text)
returns jsonb language sql set search_path='' as $$
  select private.change_thematic_addition(p_path,p_expected_revision,p_proposal,p_decision);
$$;

create function private.librarian_discovery_followups(p_owner uuid) returns jsonb
language plpgsql stable set search_path='' as $$
begin
  perform private.recommendation_connector_check(p_owner);
  return (with prospects as materialized (
    select distinct on (p.id,b.id) p.id path_id,p.topic_key,b.id book_id,b.title,r.recorded_at,
      a.value#>>'{journey_addition,reasoning}' reasoning,c.value->>'recommendation_id' recommendation_id,
      private.thematic_book_facts(b.id,null) facts
    from private.librarian_discovery_receipts r
    cross join lateral jsonb_array_elements(r.result->'candidates') with ordinality c(value,ord)
    join lateral jsonb_array_elements(r.payload#>'{1,candidates}') with ordinality a(value,ord) on a.ord=c.ord
    join public.reading_paths p on p.id=(a.value#>>'{journey_addition,path_id}')::uuid
      and p.user_id=p_owner and p.kind='thematic' and p.state='accepted'
    join public.books b on b.id=(c.value->>'book_id')::uuid
    where r.user_id=p_owner and r.recorded_at>statement_timestamp()-interval '30 days'
      and c.value->>'recommendation_id' is not null
    order by p.id,b.id,r.recorded_at desc,r.scope
  ), outstanding as (
    select p.path_id,p.topic_key,p.book_id,p.title,p.reasoning,p.recommendation_id,p.recorded_at from prospects p
    cross join lateral (select private.thematic_entries(p_owner,p.path_id,
      jsonb_build_array(jsonb_build_object('book',p.facts,'reasoning',p.reasoning))) items) candidate
    where not private.thematic_work_excluded(p_owner,p.facts)
      and candidate.items is not null
      and not exists(select 1 from private.thematic_path_revisions h where h.path_id=p.path_id and (h.status='pending'
        or (h.status='awaiting_decision' and h.payload#>'{entries,0,book,identity}'=p.facts->'identity'
          and private.thematic_addition_current(p_owner,h,private.thematic_path_evidence(p_owner,p.topic_key,statement_timestamp()),candidate.items))))
    order by p.recorded_at desc,p.path_id,p.book_id limit 8
  ) select coalesce(jsonb_agg(to_jsonb(o)-'recorded_at' order by o.recorded_at desc,o.path_id,o.book_id),'[]') from outstanding o);
end $$;

revoke all on function private.thematic_cited_evidence(jsonb,jsonb),private.try_lock_thematic_review_inputs(),
  private.thematic_addition_sequence(uuid,uuid,jsonb,uuid),private.thematic_addition_current(uuid,private.thematic_path_revisions,jsonb,jsonb),
  private.publish_thematic_addition(uuid,text,uuid,integer,text,jsonb),
  private.librarian_discovery_followups(uuid),private.change_thematic_addition(uuid,integer,uuid,text),
  public.change_thematic_addition(uuid,integer,uuid,text) from public,anon,authenticated,service_role;
grant execute on function private.change_thematic_addition(uuid,integer,uuid,text),
  public.change_thematic_addition(uuid,integer,uuid,text) to authenticated;

create function private.librarian_discovery_book_note(u uuid,p_book uuid) returns jsonb
language sql stable set search_path='' as $$
  select a.value-array['identifiers','evidence_refs','title','authors','publication_year','fiction_nonfiction','metadata','journey_addition']
  from private.librarian_discovery_receipts r
  cross join lateral jsonb_array_elements(r.result->'candidates') with ordinality c(value,ord)
  join lateral jsonb_array_elements(r.payload#>'{1,candidates}') with ordinality a(value,ord) on a.ord=c.ord
  where r.user_id=u and r.result @> jsonb_build_object('candidates',jsonb_build_array(jsonb_build_object('book_id',p_book)))
    and c.value->>'book_id'=p_book::text
  order by r.recorded_at desc,r.scope limit 1;
$$;

-- This narrow owner-only lookup backs the existing security-invoker recommendation shelf.
create function private.read_librarian_discovery_book_note(p_book uuid) returns jsonb
language sql stable security definer set search_path='' as $$
  select case when auth.uid() is not null and private.is_owner()
    then private.librarian_discovery_book_note(auth.uid(),p_book) end;
$$;

create function private.thematic_pending_additions(u uuid,p_path uuid,p_detail boolean) returns jsonb
language sql stable set search_path='' as $$
  with pending as materialized (
    select id,payload,recorded_at from private.thematic_path_revisions
    where path_id=p_path and status='awaiting_decision'
  )
  select jsonb_build_object('pending_addition_count',(select count(*) from pending)) || case when p_detail then jsonb_build_object(
    'pending_additions',coalesce((select jsonb_agg(jsonb_build_object('id',h.id,'recorded_at',h.recorded_at,
      'reasoning',h.payload->'reason','before_title',anchor.book->>'title','book',private.thematic_display_book(u,
      private.thematic_entry(u,private.thematic_book_facts((h.payload#>>'{entries,0,book,book_id}')::uuid,
        h.payload#>>'{entries,0,book,work_key}')))) order by h.recorded_at,h.id)
    from pending h left join public.reading_path_entries e on e.path_id=p_path and e.id=(h.payload->>'insert_before')::uuid
      left join lateral (select private.thematic_book_facts(e.book_id,e.work_key) book where e.id is not null) anchor on true),'[]'))
    else '{}'::jsonb end;
$$;

create function private.read_recommendation_book(p_book_id uuid,p_work_key text) returns jsonb
language plpgsql stable security definer set search_path='' as $$
declare u uuid:=auth.uid(); facts jsonb; book uuid; paths jsonb; rec public.recommendations; assessment public.recommendation_assessments;
  catalogue_assessment public.collection_assessments; discovery jsonb; warnings jsonb; volume jsonb; rating jsonb; relevance jsonb;
begin
  if u is null or not private.is_owner() then raise exception 'Not authorized' using errcode='42501'; end if;
  if num_nonnulls(p_book_id,p_work_key)<>1 or length(p_work_key)>180 then
    raise exception 'Choose a canonical book or catalogue work' using errcode='22023';
  end if;
  facts:=private.thematic_book_facts(p_book_id,p_work_key);
  if facts is null then return null; end if;
  book:=(facts->>'book_id')::uuid;
  select * into rec from public.recommendations r where r.user_id=u and r.book_id=book
    order by r.is_active desc,r.date_recommended desc nulls last,r.created_at desc,r.id limit 1;
  select coalesce(jsonb_agg(to_jsonb(j) order by j.title,j.id),'[]') into paths from (
    select p.id,p.title,p.state,
      case when exists(select 1 from public.reading_path_entries e where e.path_id=p.id and e.user_id=u and e.selection<>'skipped'
        and (e.book_id=book or (e.work_key is not null and private.thematic_book_facts(null,e.work_key)->'identity'=facts->'identity')))
        then 'member'
        when exists(select 1 from private.thematic_path_revisions h cross join lateral jsonb_array_elements(h.payload->'entries') x
          where h.path_id=p.id and h.status in ('pending','awaiting_decision') and (x#>'{book,identity}'=facts->'identity'
            or (book is not null and x#>>'{book,book_id}'=book::text))) then 'awaiting_approval' end as association
    from public.reading_paths p where p.user_id=u and p.kind='thematic' and p.state<>'archived'
  ) j where j.association is not null;
  if rec.id is null and paths='[]' then return null; end if;
  select * into assessment from public.recommendation_assessments a where a.recommendation_id=rec.id and a.user_id=u
    order by a.work_version desc limit 1;
  select * into catalogue_assessment from public.collection_assessments a
  where a.user_id=u and a.work_key=facts->>'work_key' and a.verdict<>'pending';
  select jsonb_build_object('current_relevance_score',a.current_relevance_score,'current_relevance_reason',a.current_relevance_reason)
    into relevance from public.v_ai_recommendations a where a.recommendation_id=rec.id;
  discovery:=private.librarian_discovery_book_note(u,book);
  warnings:=case when book is null then '[]' else private.reading_order_for_books(u,array[book]) end;
  select private.thematic_entry(u,facts)||jsonb_build_object('id',book,
    'has_library_entry',l.id is not null,'synopsis',coalesce(b.synopsis,c.synopsis),'subtitle',b.subtitle,
    'original_publication_year',coalesce(b.original_publication_year,c.publication_year),
    'cover_url',case when b.cover_locked or b.cover_provenance in ('unknown','manual_upload','manual_selection') or b.legacy_display_cover_edition_id is not null
      then coalesce(legacy.cover_url,b.cover_url_preferred,e.cover_url) else coalesce(e.cover_url,b.cover_url_preferred,c.cover_url) end,
    'edition_format',coalesce(e.format,c.format),'edition_year',e.publication_year,'edition_page_count',e.page_count,
    'page_count_verified',coalesce(e.page_count_verified,false),'display_edition_id',e.id,'isbn13',e.isbn13,'isbn10',e.isbn10,
    'publisher',e.publisher,'language',coalesce(e.language,b.language),'country',e.country,
    'open_library_work',(select i.identifier from private.librarian_discovery_identifiers i where i.book_id=book and i.scheme='open_library_work' order by i.identifier limit 1),
    'publication_state',c.publication_state,'source_url',c.source_url) into volume
    from (select 1) seed left join public.books b on b.id=book
    left join public.library_entries l on l.book_id=book and l.user_id=u
    left join public.editions e on e.id=coalesce(l.current_edition_id,b.reference_edition_id)
    left join public.editions legacy on legacy.id=b.legacy_display_cover_edition_id
    left join public.collection_catalogue_books c on c.key=p_work_key or (p_work_key is null and c.book_id=book);
  select jsonb_build_object('provider',p.provider,'rating_5',p.rating_5,'rating_count',p.rating_count,'source_url',p.source_url,
    'fetched_at',p.fetched_at) into rating from public.public_ratings p
  where p.book_id=book and p.provider='Goodreads' and p.rating_5 between 1 and 5;
  return jsonb_build_object('book',volume,'goodreads',rating,'journeys',paths,'reading_order',warnings,
    'recommendation',case when rec.id is not null or discovery is not null or catalogue_assessment.work_key is not null then jsonb_build_object(
      'recommendation_id',rec.id,'assessment_id',assessment.id,'match_score_10',
      case when assessment.compatibility_fingerprint is not null then assessment.compatibility_score
        else coalesce(rec.match_score_10,catalogue_assessment.match_score_10) end,
      'why_recommended',coalesce(assessment.compatibility_reason,discovery->>'compatibility',rec.why_recommended,catalogue_assessment.appeal),
      'potential_frustrations',coalesce(discovery->>'potential_frustrations',catalogue_assessment.frustrations),'outcome',rec.outcome)
      || coalesce(relevance,'{}') end);
end $$;

create function public.read_recommendation_book(p_book_id uuid default null,p_work_key text default null) returns jsonb
language sql stable set search_path='' as $$
  select private.read_recommendation_book(p_book_id,p_work_key);
$$;

revoke all on function private.librarian_discovery_book_note(uuid,uuid),private.read_librarian_discovery_book_note(uuid),
  private.thematic_pending_additions(uuid,uuid,boolean),private.read_recommendation_book(uuid,text),
  public.read_recommendation_book(uuid,text) from public,anon,authenticated,service_role;
grant execute on function private.read_librarian_discovery_book_note(uuid),private.read_recommendation_book(uuid,text),
  public.read_recommendation_book(uuid,text) to authenticated;

create or replace function private.thematic_display_book(u uuid,book jsonb,p_include_research boolean default true) returns jsonb
language sql stable set search_path='' as $$
  select book||jsonb_strip_nulls(jsonb_build_object(
    'cover_url',case when b.cover_locked or b.cover_provenance in ('unknown','manual_upload','manual_selection') or b.legacy_display_cover_edition_id is not null
      then coalesce(legacy.cover_url,b.cover_url_preferred,e.cover_url) else coalesce(e.cover_url,book->>'cover_url') end,
    'current_page',coalesce(s.current_page,l.current_page),'total_pages',coalesce(s.total_pages,l.total_pages,e.page_count),
    'personal_rating',coalesce(s.user_rating_5,l.user_rating_5),
    'goodreads_rating',(select rating_5 from public.public_ratings p where p.book_id=b.id and p.provider='Goodreads'
      and p.rating_5 between 1 and 5 order by p.is_primary desc,p.fetched_at desc nulls last limit 1),
    'compatibility',coalesce(fit.score,ca.match_score_10),'compatibility_confidence',coalesce(fit.confidence,ca.confidence),
    'discovered',case when b.metadata_source='Librarian discovery' then true end,
    'discovery',case when p_include_research then private.librarian_discovery_book_note(u,work.id) end
  ))
  from (select (book->>'book_id')::uuid id) work
  left join public.books b on b.id=work.id
  left join public.library_entries l on l.user_id=u and l.book_id=work.id
  left join public.editions e on e.id=coalesce(l.current_edition_id,b.reference_edition_id)
  left join public.editions legacy on legacy.id=b.legacy_display_cover_edition_id
  left join public.collection_assessments ca on ca.user_id=u and ca.work_key=book->>'work_key' and ca.verdict<>'pending'
  left join lateral (select r.current_page,r.total_pages,r.user_rating_5 from public.reading_sessions r
    where r.user_id=u and r.book_id=work.id and r.status in ('Reading','Completed','Paused')
    order by coalesce(r.started_at,r.created_at) desc,r.id desc limit 1) s on true
  left join lateral (select r.* from public.recommendations r where r.user_id=u and r.book_id=work.id
    order by r.is_active desc,r.date_recommended desc nulls last,r.created_at desc,r.id limit 1) rec on true
  cross join lateral private.up_next_compatibility(rec,u) fit;
$$;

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
  'pending_id',(select id from pending)) || case when p.state in ('accepted','paused')
    then private.thematic_pending_additions(u,p.id,p_detail) else '{}'::jsonb end || case when p_detail then jsonb_build_object(
  'entries',(select coalesce(jsonb_agg(to_jsonb(e)||jsonb_build_object('book',private.thematic_display_book(u,e.book)) order by position),'[]') from entries e),
  'order_warnings',private.thematic_order_issues(u,(select coalesce(jsonb_agg(to_jsonb(e) order by position),'[]') from entries e),true),
  'reading_order',private.reading_order_for_books(u,array(select (book->>'book_id')::uuid from entries
    where selection<>'skipped' and book->>'reading_state'='upcoming')),
  'history',(select coalesce(jsonb_agg(to_jsonb(h) order by h.recorded_at desc,h.id),'[]') from (
    select id,action,proposal_id,recorded_at,payload->>'reason' reason,payload->>'title' title from private.thematic_path_revisions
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
      'pending_id',(select id from private.thematic_path_revisions h where h.path_id=(p).id and h.status='pending'))
      || private.thematic_pending_additions(u,(p).id,false) end
    order by ((p).state='archived'),(p).current_focus desc,(p).updated_at desc,(p).id),'[]') from summary);
end $$;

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
  if not private.try_lock_thematic_review_inputs() then return jsonb_build_object('status','busy'); end if;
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
    if exists(select 1 from private.thematic_path_revisions h where h.path_id=p.id and h.status='awaiting_decision') then
      return jsonb_build_object('status','pending_review','path_id',p.id);
    end if;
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

-- Sourced discovery reasoning is usable before the separately leased Phase 3C assessment.

create or replace view public.v_ai_recommendations with (security_invoker=true) as
select r.id recommendation_id,r.user_id,r.book_id id,r.date_recommended,r.recommendation_strength,
  (case when assessment.id is null then r.match_score_10 else assessment.compatibility_score end)::numeric(3,1) match_score_10,
  case when assessment.id is null then r.match_confidence else assessment.compatibility_confidence end match_confidence,
  r.priority,r.recommendation_status,
  coalesce(assessment.compatibility_reason,discovery.note->>'compatibility',r.why_recommended) why_recommended,
  r.key_themes,r.similar_to,r.frontend_featured,r.frontend_shelf,r.user_interest,r.display_rank,
  coalesce(assessment.assessed_at,r.last_evaluated_at) last_evaluated_at,
  b.title,b.subtitle,authors.names authors,b.original_publication_year,b.fiction_nonfiction,b.primary_genre,b.themes_tags,
  coalesce(b.synopsis,c.synopsis) synopsis,case when b.cover_locked or b.cover_provenance in ('unknown','manual_upload','manual_selection') or b.legacy_display_cover_edition_id is not null
    then coalesce(legacy.cover_url,b.cover_url_preferred,e.cover_url) else coalesce(e.cover_url,b.cover_url_preferred,c.cover_url) end cover_url,
  e.page_count,e.id display_edition_id,e.isbn10,e.isbn13,
  e.publisher,e.publication_year edition_year,
  assessment.compatibility_score,assessment.compatibility_confidence,assessment.compatibility_reason,
  case when freshness.usable then assessment.relevance_score end current_relevance_score,
  case when freshness.usable then assessment.relevance_reason end current_relevance_reason,
  assessment.assessed_at,assessment.publisher assessment_provenance,assessment.id assessment_id,
  assessment.themes assessed_themes
from public.recommendations r
join public.books b on b.id=r.book_id
left join public.editions e on e.id=b.reference_edition_id
left join public.editions legacy on legacy.id=b.legacy_display_cover_edition_id
left join public.collection_catalogue_books c on c.book_id=b.id
cross join lateral (
  select coalesce(string_agg(distinct a.name,', ' order by a.name) filter(where a.name is not null),'') names
  from public.book_authors ba join public.authors a on a.id=ba.author_id where ba.book_id=b.id
) authors
left join lateral (
  select * from public.recommendation_assessments a where a.recommendation_id=r.id and a.user_id=r.user_id
  order by a.work_version desc limit 1
) assessment on true
left join lateral (select case when assessment.id is null and r.recommended_by='ChatGPT Phase 3C'
  then private.read_librarian_discovery_book_note(r.book_id) end note) discovery on true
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
  and (r.recommended_by is distinct from 'ChatGPT Phase 3C' or assessment.id is not null or discovery.note is not null)
  and not exists(select 1 from public.library_entries l where l.book_id=r.book_id and l.user_id=r.user_id);
