begin;

alter table public.books add column cover_provenance text
  check (cover_provenance in ('automatic','manual_upload','manual_selection','unknown')),
  add column legacy_display_cover_edition_id uuid references public.editions(id) on delete set null;
alter table public.editions add column cover_provenance text
  check (cover_provenance in ('automatic','manual_upload','manual_selection','unknown')),
  add column automatic_cover_isbn text,
  add column printed_pagination_verified_at timestamptz;
alter table public.reading_sessions add column printed_position_needs_confirmation boolean not null default false;

-- A provider or storage hostname alone is insufficient evidence of automation.
create function private.legacy_cover_provenance(p_url text,p_source text,p_locked boolean,p_uploaded boolean)
returns text language sql immutable set search_path='' as $$
  select case when nullif(btrim(p_url),'') is null then null
    when p_uploaded or p_source ~* '^(uploaded image|user photo)' then 'manual_upload'
    when coalesce(p_locked,false) or p_source ~* '^manual' then 'manual_selection'
    when p_source ~* '^automatic ·' or p_url ~ '/book-covers/[^/]+/[^/]+-auto-[0-9a-f-]{36}\.' then 'automatic'
    else 'unknown' end;
$$;

update public.books set cover_provenance=private.legacy_cover_provenance(cover_url_preferred,cover_source,cover_locked,false)
  where nullif(btrim(cover_url_preferred),'') is not null;
update public.editions set cover_provenance=private.legacy_cover_provenance(cover_url,cover_source,cover_locked,cover_uploaded_by_user)
  where nullif(btrim(cover_url),'') is not null;
update public.books b set legacy_display_cover_edition_id=e.id
  from public.v_library v join public.editions e on e.id=v.display_edition_id
  where b.id=v.id and not b.cover_locked and e.cover_provenance in ('unknown','manual_upload','manual_selection')
    and v.cover_url=e.cover_url and e.cover_url is distinct from b.cover_url_preferred;

-- ISBN confirmation and cover selection are separate reader actions.
drop trigger editions_sync_verified_copy_cover on public.editions;
create or replace function public.prepare_verified_copy_lock() returns trigger
language plpgsql set search_path='' as $$
begin
  if new.exact_copy_verified then
    new.identity_locked := true;
    new.exact_copy_verified_at := coalesce(new.exact_copy_verified_at,now());
    new.exact_copy_verification_source := coalesce(new.exact_copy_verification_source,'frontend');
  end if;
  return new;
end $$;

create function private.scan_isbn13(p_value text) returns text
language plpgsql immutable set search_path='' as $$
declare code text := upper(regexp_replace(btrim(p_value),'[[:space:]-]','','g')); checksum integer;
begin
  if code ~ '^[0-9]{9}[0-9X]$' then
    select sum((case when substr(code,i,1)='X' then 10 else substr(code,i,1)::int end)*(11-i)) into checksum
      from generate_series(1,10) i;
    if checksum%11<>0 then return null; end if;
    code:='978'||substr(code,1,9);
  elsif code is null or code !~ '^(978|979)[0-9]{10}$' or code like '9790%' then
    return null;
  end if;
  select (10-sum(substr(code,i,1)::int*(case when i%2=0 then 3 else 1 end))%10)%10 into checksum
    from generate_series(1,12) i;
  if length(code)=12 then return code||checksum::text; end if;
  if right(code,1)=checksum::text then return code; end if;
  return null;
end $$;

create function private.scan_label(p_value text) returns text
language sql immutable set search_path='' as $$
  select btrim(regexp_replace(regexp_replace(normalize(lower(p_value),NFKD),U&'[\0300-\036f]','','g'),'[^[:alnum:]]+',' ','g'));
$$;

create function private.scan_title(p_value text) returns text
language sql immutable set search_path='' as $$
  select regexp_replace(private.scan_label(p_value),'^(the|a|an) ','');
$$;

create index editions_scanned_isbn13 on public.editions (private.scan_isbn13(isbn13));
create index editions_scanned_isbn10 on public.editions (private.scan_isbn13(isbn10));

create function public.resolve_scanned_isbn(p_isbn text,p_target uuid default null,p_result jsonb default null)
returns jsonb language plpgsql stable security invoker set search_path='' as $$
declare
  code text := private.scan_isbn13(p_isbn); uid uuid := (select auth.uid()); work_ids uuid[]; edition_ids uuid[]; provider_work_ids uuid[];
  work_id uuid; edition public.editions; previous public.editions; entry public.library_entries;
  work public.books; exact boolean; notes text[] := '{}'; snapshot jsonb; active_ids uuid[]; provider_titles text[];
begin
  if not private.is_owner() then raise exception 'Not authorized'; end if;
  if code is null then raise exception 'Invalid book ISBN' using errcode='22023'; end if;
  select array_agg(distinct e.book_id),array_agg(e.id order by e.id) into work_ids,edition_ids
    from public.editions e where private.scan_isbn13(e.isbn13)=code or private.scan_isbn13(e.isbn10)=code;
  exact:=edition_ids is not null;
  if cardinality(work_ids)>1 then return jsonb_build_object('state','ambiguous'); end if;
  work_id:=work_ids[1];

  if not exact then
    if p_result is null then return jsonb_build_object('state','lookup'); end if;
    if coalesce(private.scan_isbn13(p_result->>'isbn13')=code,false)=false and
       coalesce(private.scan_isbn13(p_result->>'isbn10')=code,false)=false then return jsonb_build_object('state','unmatched'); end if;
    if nullif(btrim(p_result->>'title'),'') is null or jsonb_typeof(p_result->'authors') is distinct from 'array' then
      return jsonb_build_object('state','unmatched');
    end if;
    select array_agg(distinct e.book_id),array_agg(e.id order by e.id) into provider_work_ids,edition_ids
      from public.editions e where
        e.open_library_edition_id=nullif(p_result->>'open_library_edition_id','')
        or e.google_books_volume_id=nullif(p_result->>'google_books_volume_id','');
    if cardinality(provider_work_ids)>1 or exists(select 1 from public.editions e where e.id=any(edition_ids) and (
      private.scan_isbn13(e.isbn13)<>code or private.scan_isbn13(e.isbn10)<>code)) then
      return jsonb_build_object('state','ambiguous');
    end if;
    provider_titles:=array[private.scan_title(p_result->>'title'),private.scan_title(concat_ws(' ',p_result->>'title',p_result->>'subtitle'))];
    select array_agg(b.id order by b.id) into work_ids from public.books b
      where b.id=provider_work_ids[1]
      or (nullif(p_result->>'open_library_work_id','') is not null and exists(select 1 from public.editions e
        where e.book_id=b.id and e.open_library_work_id=p_result->>'open_library_work_id'))
      or ((private.scan_title(b.title)=any(provider_titles) or private.scan_title(concat_ws(' ',b.title,b.subtitle))=any(provider_titles))
        and exists(select 1 from public.book_authors ba join public.authors a on a.id=ba.author_id
          where ba.book_id=b.id and private.scan_label(a.name) in (select private.scan_label(name) from jsonb_array_elements_text(p_result->'authors') names(name))));
    if cardinality(work_ids)>1 then return jsonb_build_object('state','ambiguous'); end if;
    work_id:=work_ids[1];
    if work_id is null and (jsonb_array_length(p_result->'authors')=0 or exists(select 1 from public.books b
      where private.scan_title(b.title)=any(provider_titles) or private.scan_title(concat_ws(' ',b.title,b.subtitle))=any(provider_titles))) then
      return jsonb_build_object('state',case when p_target is null then 'ambiguous' else 'wrong_work' end);
    end if;
  end if;

  if p_target is not null and work_id is distinct from p_target then return jsonb_build_object('state','wrong_work'); end if;
  if work_id is null then return jsonb_build_object('state','new'); end if;
  select * into work from public.books where id=work_id;
  select * into entry from public.library_entries where user_id=uid and book_id=work_id;
  select * into previous from public.editions where id=coalesce(entry.current_edition_id,work.reference_edition_id);
  if edition_ids is not null then
    if exists(select 1 from public.editions e where e.id=any(edition_ids)
      and private.scan_isbn13(e.isbn13) is not null and private.scan_isbn13(e.isbn10) is not null
      and private.scan_isbn13(e.isbn13)<>private.scan_isbn13(e.isbn10)) then
      return jsonb_build_object('state','ambiguous');
    end if;
    select * into edition from public.editions where id=any(edition_ids)
      order by (id=previous.id) desc nulls last,exact_copy_verified desc,owned desc,(isbn13=code) desc nulls last,id limit 1;
    if cardinality(edition_ids)>1 then notes:=array_append(notes,'Several edition records have this ISBN. Review the selected copy.'); end if;
  end if;
  select array_agg(s.id order by s.id) into active_ids from public.reading_sessions s
    where s.user_id=uid and s.book_id=work_id and s.status in ('Reading','Paused') and s.edition_id is distinct from edition.id;
  if active_ids is not null or (entry.overall_status in ('Currently Reading','Paused') and previous.id is distinct from edition.id) then
    notes:=array_append(notes,'An active reading session uses a different edition. Its reading target and page will be kept. Finish any open NFC timer before switching, then confirm the printed position.');
  end if;
  if previous.id is distinct from edition.id and (previous.exact_copy_verified or previous.page_count_verified) then
    notes:=array_append(notes,'This changes your selected verified edition. The previous copy and its verification will remain recorded.');
  end if;
  if edition.page_count_verified and p_result->>'page_count' ~ '^[0-9]{1,6}$' and (p_result->>'page_count')::integer<>edition.page_count then
    notes:=array_append(notes,'The catalogue page count differs from your verified edition pages. Your verified count will be kept.');
  end if;
  if p_target is not null and entry.ownership_status is distinct from 'Owned' then
    notes:=array_append(notes,'Confirming a physical copy will mark this book as owned.');
  end if;
  snapshot:=jsonb_build_array(work_id,edition.id,edition_ids,previous.id,previous.narrative_identity_revision,active_ids,entry.ownership_status,notes);
  return jsonb_build_object('state','match','book_id',work_id,'edition_id',edition.id,'exact',exact,
    'owned',coalesce(entry.ownership_status='Owned',false),'title',work.title,
    'authors',(select coalesce(jsonb_agg(a.name order by ba.author_order),'[]'::jsonb) from public.book_authors ba join public.authors a on a.id=ba.author_id where ba.book_id=work_id),
    'isbn',code,'publisher',edition.publisher,'publication_year',edition.publication_year,'page_count',edition.page_count,
    'language',edition.language,'binding',coalesce(edition.binding,edition.format),'cover_url',
    case when work.cover_locked then work.cover_url_preferred else coalesce(edition.cover_url,work.cover_url_preferred) end,
    'needs_metadata',edition.id is null or edition.publisher is null or edition.publication_year is null or edition.language is null or
      coalesce(edition.binding,edition.format) is null or edition.page_count is null or edition.cover_url is null or
      (edition.cover_provenance='automatic' and edition.automatic_cover_isbn is null),
    'warnings',notes,'snapshot',snapshot);
end $$;

create function public.save_scanned_isbn(p_isbn text,p_target uuid,p_result jsonb,p_action text,p_snapshot jsonb,p_confirmed boolean default false)
returns jsonb language plpgsql security invoker set search_path='' as $$
declare
  code text := private.scan_isbn13(p_isbn); uid uuid := (select auth.uid()); resolution jsonb; work_id uuid; edition_id uuid;
  entry public.library_entries; before_edition public.editions; after_edition public.editions; saved jsonb;
  pages integer; edition_year integer; cover text; cover_provider text; source text; state text; corrected boolean; newly_added boolean;
  changes text[];
  is_new_edition boolean;
begin
  if not private.is_owner() then raise exception 'Not authorized'; end if;
  if code is null or coalesce(p_action,'') not in ('verify','library','wishlist') or (p_target is not null and p_action='wishlist') then
    raise exception 'Invalid scan action' using errcode='22023';
  end if;
  perform pg_advisory_xact_lock(hashtextextended(code,0));
  -- Align lock order with cover selection and serialize ownership/edition selection.
  resolution:=public.resolve_scanned_isbn(code,p_target,p_result);
  work_id:=(resolution->>'book_id')::uuid;
  if work_id is not null then
    perform 1 from public.books where id=work_id for update;
    select * into entry from public.library_entries where user_id=uid and book_id=work_id for update;
    resolution:=public.resolve_scanned_isbn(code,p_target,p_result);
  end if;
  state:=resolution->>'state';
  if state not in ('match','new') or work_id is distinct from (resolution->>'book_id')::uuid
     or p_snapshot is distinct from (resolution->'snapshot') then
    return jsonb_build_object('state','changed');
  end if;
  if jsonb_array_length(resolution->'warnings')>0 and p_confirmed is not true then return jsonb_build_object('state','changed'); end if;
  if p_action='verify' and not coalesce((resolution->>'owned')::boolean,false) and p_target is null then
    return jsonb_build_object('state','changed');
  end if;
  if coalesce((resolution->>'owned')::boolean,false) and p_action='wishlist' then return jsonb_build_object('state','changed'); end if;

  if coalesce(private.scan_isbn13(p_result->>'isbn13')=code,false) or coalesce(private.scan_isbn13(p_result->>'isbn10')=code,false) then
    source:=nullif(p_result->>'provider','');
    pages:=case when p_result->>'page_count' ~ '^[1-9][0-9]{0,5}$' then (p_result->>'page_count')::int end;
    edition_year:=case when p_result->>'publication_year' ~ '^[1-2][0-9]{3}$' then (p_result->>'publication_year')::int end;
    cover:=case when p_result->>'cover_url' ~ '^https://(covers\.openlibrary\.org|books\.google\.com|[a-z0-9.-]+\.googleusercontent\.com)/'
      then p_result->>'cover_url' end;
    if cover is not null then
      cover_provider:=case when cover like 'https://covers.openlibrary.org/%' then 'Open Library' else 'Google Books' end;
    end if;
  else p_result:=null;
  end if;

  if state='new' then
    -- The same transaction reuses the existing atomic addition and its listeners.
    saved:=public.library_add_selected_result((p_result - 'language' - 'cover_url' - 'isbn10' - 'isbn13' - 'page_count' - 'publication_year') ||
      jsonb_build_object('isbn13',code,'cover_url',cover,'page_count',pages,'publication_year',edition_year),
      case p_action when 'wishlist' then 'Wishlist' else 'Owned - Unread' end,case p_action when 'wishlist' then 'Not Owned' else 'Owned' end);
    if coalesce((saved->>'already_in_library')::boolean,false) then return jsonb_build_object('state','changed'); end if;
    work_id:=(saved->>'book_id')::uuid; edition_id:=(saved->>'edition_id')::uuid;
  else
    edition_id:=(resolution->>'edition_id')::uuid;
  end if;
  is_new_edition:=state='new' or edition_id is null;
  if edition_id is null then
    insert into public.editions(book_id,isbn13,metadata_source,metadata_match_confidence)
      values(work_id,code,source,'Exact scanned ISBN') returning id into edition_id;
  end if;
  select * into before_edition from public.editions where id=edition_id for update;
  update public.editions e set
    isbn13=case when private.scan_isbn13(e.isbn13) is null then code else e.isbn13 end,
    publisher=coalesce(nullif(e.publisher,''),nullif(p_result->>'publisher','')),
    publication_year=coalesce(e.publication_year,edition_year),
    language=coalesce(nullif(e.language,''),nullif(p_result->>'language','')),
    format=coalesce(nullif(e.format,''),nullif(p_result->>'format','')),
    binding=coalesce(nullif(e.binding,''),nullif(p_result->>'binding','')),
    page_count=case when e.page_count_verified then e.page_count else coalesce(e.page_count,pages) end,
    open_library_work_id=coalesce(e.open_library_work_id,nullif(p_result->>'open_library_work_id','')),
    cover_url=case when cover is not null and (e.cover_url is null or (e.cover_provenance='automatic' and e.automatic_cover_isbn is null)) then cover else e.cover_url end,
    cover_source=case when cover is not null and (e.cover_url is null or (e.cover_provenance='automatic' and e.automatic_cover_isbn is null)) then cover_provider else e.cover_source end,
    cover_verified=case when cover is not null and (e.cover_url is null or (e.cover_provenance='automatic' and e.automatic_cover_isbn is null)) then true else e.cover_verified end,
    automatic_cover_isbn=case when cover is not null and (e.cover_url is null or (e.cover_provenance='automatic' and e.automatic_cover_isbn is null)) then code else e.automatic_cover_isbn end
    where e.id=edition_id returning * into after_edition;
  changes:=array_remove(array[
    case when is_new_edition or (p_action<>'wishlist' and entry.current_edition_id is distinct from edition_id) then 'selected edition' end,
    case when before_edition.isbn13 is distinct from after_edition.isbn13 then 'ISBN' end,
    case when before_edition.publisher is distinct from after_edition.publisher then 'publisher' end,
    case when before_edition.publication_year is distinct from after_edition.publication_year then 'edition year' end,
    case when before_edition.language is distinct from after_edition.language then 'language' end,
    case when row(before_edition.format,before_edition.binding) is distinct from row(after_edition.format,after_edition.binding) then 'binding' end,
    case when before_edition.page_count is distinct from after_edition.page_count then 'edition pages' end,
    case when before_edition.cover_url is distinct from after_edition.cover_url then 'edition artwork' end],null);
  corrected:=cardinality(changes)>0;
  newly_added:=state='new' or (case when p_action='wishlist' then entry.overall_status is distinct from 'Wishlist' else entry.ownership_status is distinct from 'Owned' end);
  if state<>'new' and newly_added and p_action in ('wishlist','library','verify') then
    perform public.library_add_existing_book(work_id,
      case when entry.overall_status in ('Currently Reading','Paused','Read','DNF') then entry.overall_status
        when p_action='wishlist' then 'Wishlist' else 'Owned - Unread' end,
      case when p_action='wishlist' then coalesce(entry.ownership_status,'Not Owned') else 'Owned' end,'isbn-scanner');
  end if;
  if p_action<>'wishlist' then
    perform public.verify_owned_edition(work_id,edition_id,'isbn-scanner');
  else
    update public.books set reference_edition_id=edition_id where id=work_id and reference_edition_id is null;
  end if;
  return jsonb_build_object('state','saved','book_id',work_id,'edition_id',edition_id,'title',
    coalesce(resolution->>'title',p_result->>'title'),'verified',p_action<>'wishlist','corrected',corrected,
    'changes',changes,'added',newly_added,'background_enrichment',newly_added);
end $$;

revoke all on function public.resolve_scanned_isbn(text,uuid,jsonb), public.save_scanned_isbn(text,uuid,jsonb,text,jsonb,boolean) from public,anon;
grant execute on function public.resolve_scanned_isbn(text,uuid,jsonb), public.save_scanned_isbn(text,uuid,jsonb,text,jsonb,boolean) to authenticated;
create or replace function private.protect_book_cover() returns trigger
language plpgsql set search_path='' as $$
declare cover_action text := current_setting('reading_room.cover_action',true);
begin
  if tg_op='UPDATE' and coalesce(cover_action,'') not in ('manual_upload','manual_selection','reset')
     and nullif(btrim(old.cover_url_preferred),'') is not null
     and (old.cover_locked or old.cover_provenance in ('manual_upload','manual_selection','unknown')) then
    new.cover_url_preferred:=old.cover_url_preferred; new.cover_source:=old.cover_source;
    new.cover_verified:=old.cover_verified; new.cover_locked:=old.cover_locked;
    new.cover_provenance:=old.cover_provenance;
  elsif cover_action in ('manual_upload','manual_selection') then
    new.cover_provenance:=cover_action; new.cover_locked:=true; new.legacy_display_cover_edition_id:=null;
  elsif cover_action='reset' then
    new.cover_provenance:=null; new.cover_locked:=false; new.legacy_display_cover_edition_id:=null;
  elsif nullif(btrim(new.cover_url_preferred),'') is not null then
    new.cover_provenance:=coalesce(new.cover_provenance,'automatic');
  end if;
  return new;
end $$;
drop trigger books_protect_cover on public.books;
create trigger books_protect_cover before insert or update on public.books
  for each row execute function private.protect_book_cover();

create function private.protect_edition_cover() returns trigger
language plpgsql set search_path='' as $$
declare cover_action text := current_setting('reading_room.cover_action',true);
begin
  if tg_op='UPDATE' and coalesce(cover_action,'') not in ('manual_upload','manual_selection','reset')
     and nullif(btrim(old.cover_url),'') is not null
     and (old.cover_locked or old.cover_uploaded_by_user or old.cover_provenance in ('manual_upload','manual_selection','unknown')
       or (old.automatic_cover_isbn is not null and old.cover_url is not null)) then
    new.cover_url:=old.cover_url; new.cover_source:=old.cover_source;
    new.cover_verified:=old.cover_verified; new.cover_locked:=old.cover_locked;
    new.cover_uploaded_by_user:=old.cover_uploaded_by_user; new.cover_provenance:=old.cover_provenance;
    new.automatic_cover_isbn:=old.automatic_cover_isbn;
  elsif cover_action in ('manual_upload','manual_selection') then
    new.cover_provenance:=cover_action; new.cover_locked:=true; new.automatic_cover_isbn:=null;
  elsif cover_action='reset' then
    new.cover_provenance:=null; new.cover_locked:=false; new.automatic_cover_isbn:=null;
  elsif nullif(btrim(new.cover_url),'') is not null then
    new.cover_provenance:=coalesce(new.cover_provenance,'automatic');
  end if;
  return new;
end $$;
create trigger editions_protect_cover before insert or update on public.editions
  for each row execute function private.protect_edition_cover();

create or replace function public.save_cover_selection(
 p_user_id uuid,p_book_id uuid,p_edition_id uuid,p_url text,p_provider text,p_label text,
 p_uploaded boolean,p_lock boolean,p_width integer default null,p_height integer default null
) returns void language plpgsql security invoker set search_path='' as $$
declare applied_url text;
begin
 if not exists(select 1 from public.library_entries where user_id=p_user_id and book_id=p_book_id) then raise exception 'Book not in library'; end if;
 perform 1 from public.books where id=p_book_id for update;
 if p_edition_id is not null and not exists(select 1 from public.editions where id=p_edition_id and book_id=p_book_id) then raise exception 'Edition does not belong to book'; end if;
 if p_uploaded or p_lock then
   perform set_config('reading_room.cover_action',case when p_uploaded then 'manual_upload' else 'manual_selection' end,true);
 end if;
 update public.books set cover_url_preferred=p_url,cover_source=p_provider,cover_verified=true,cover_locked=p_lock
   where id=p_book_id returning cover_url_preferred into applied_url;
 if applied_url is not distinct from p_url then
   update public.editions set cover_url=p_url,cover_source=p_provider,cover_verified=true,cover_locked=p_lock,cover_uploaded_by_user=p_uploaded where id=p_edition_id;
   update public.book_cover_candidates set selected=false where book_id=p_book_id and selected;
 end if;
 perform set_config('reading_room.cover_action','',true);
 insert into public.book_cover_candidates(book_id,edition_id,provider,source_label,source_url,exact_edition,selected,width,height)
 values(p_book_id,p_edition_id,p_provider,p_label,p_url,coalesce((select owned from public.editions where id=p_edition_id),false),
   applied_url is not distinct from p_url,p_width,p_height)
 on conflict(book_id,source_url) do update set selected=excluded.selected,edition_id=excluded.edition_id;
 if applied_url is not distinct from p_url then
   insert into public.library_events(user_id,book_id,event_type,source,payload) values(p_user_id,p_book_id,'cover_selected','frontend',jsonb_build_object('edition_id',p_edition_id,'uploaded',p_uploaded,'locked',p_lock));
 end if;
end $$;

create function public.reset_automatic_cover(p_book_id uuid) returns void
language plpgsql security invoker set search_path='' as $$
declare e_id uuid; pinned_cover_edition uuid; work_cover text;
begin
  if not private.is_owner() then raise exception 'Not authorized'; end if;
  select b.cover_url_preferred,coalesce(l.current_edition_id,b.reference_edition_id),b.legacy_display_cover_edition_id into work_cover,e_id,pinned_cover_edition
    from public.books b join public.library_entries l on l.book_id=b.id and l.user_id=auth.uid()
    where b.id=p_book_id for update of b;
  if not found then raise exception 'Book not in library'; end if;
  perform set_config('reading_room.cover_action','reset',true);
  update public.editions set cover_url=null,cover_source=null,cover_verified=false,cover_uploaded_by_user=false
    where book_id=p_book_id and (id in (e_id,pinned_cover_edition) or cover_url=work_cover) and
      (cover_locked or cover_uploaded_by_user or cover_provenance in ('unknown','manual_upload','manual_selection'));
  update public.books set cover_url_preferred=null,cover_source=null,cover_verified=false where id=p_book_id
    and (cover_locked or cover_provenance in ('unknown','manual_upload','manual_selection') or pinned_cover_edition is not null);
  perform set_config('reading_room.cover_action','',true);
  update public.book_cover_candidates set selected=false where book_id=p_book_id and selected;
end $$;
revoke all on function public.reset_automatic_cover(uuid) from public,anon;
grant execute on function public.reset_automatic_cover(uuid) to authenticated;

-- Keep a legacy display choice visible across edition switches. The migration
-- pins an existing edition only when it was visibly overriding the work cover.
do $$ declare definition text; begin
  definition:=pg_get_viewdef('public.v_library'::regclass,true);
  if position('WHEN b.cover_locked THEN' in definition)=0 then raise exception 'Unexpected library cover definition'; end if;
  definition:=replace(definition,'WHEN b.cover_locked THEN','WHEN b.cover_locked OR b.cover_provenance IN (''unknown'',''manual_upload'',''manual_selection'') OR b.legacy_display_cover_edition_id IS NOT NULL THEN');
  definition:=replace(definition,'THEN COALESCE(b.cover_url_preferred, e.cover_url)',
    'THEN COALESCE((SELECT ec.cover_url FROM public.editions ec WHERE ec.id=b.legacy_display_cover_edition_id), b.cover_url_preferred, e.cover_url)');
  definition:=replace(definition,'THEN b.cover_source',
    'THEN COALESCE((SELECT ec.cover_source FROM public.editions ec WHERE ec.id=b.legacy_display_cover_edition_id),b.cover_source)');
  definition:=replace(definition,'THEN b.cover_verified',
    'THEN COALESCE((SELECT ec.cover_verified FROM public.editions ec WHERE ec.id=b.legacy_display_cover_edition_id),b.cover_verified)');
  if position('l.total_pages AS reading_total_pages' in definition)=0 then raise exception 'Unexpected reading pages definition'; end if;
  definition:=replace(definition,'l.total_pages AS reading_total_pages',
    'l.total_pages AS reading_total_pages, (e.printed_pagination_verified_at IS NOT NULL) AS printed_pagination_verified,
     CASE WHEN l.overall_status IN (''Currently Reading'',''Paused'') THEN EXISTS (SELECT 1 FROM public.reading_sessions rs
       WHERE rs.user_id=l.user_id AND rs.book_id=b.id AND rs.status IN (''Reading'',''Paused'') AND rs.printed_position_needs_confirmation) ELSE false END AS printed_position_needs_confirmation');
  definition:=replace(definition,'COALESCE(l.total_pages, e.page_count)',
    'COALESCE(l.total_pages, CASE WHEN l.overall_status NOT IN (''Currently Reading'',''Paused'',''Read'',''DNF'') THEN e.page_count END)');
  execute 'create or replace view public.v_library with (security_invoker=true) as '||definition;
end $$;

create or replace function public.select_book_edition(p_book_id uuid,p_edition_id uuid,p_mark_owned boolean default false,
  p_progress_mode text default 'page',p_source text default 'frontend') returns jsonb
language plpgsql security invoker set search_path='' as $$
declare uid uuid := (select auth.uid()); entry public.library_entries; e public.editions; copy_selected boolean;
begin
  if not private.is_owner() then raise exception 'Not authorized'; end if;
  if p_progress_mode not in ('page','percentage') then raise exception 'Invalid progress mode'; end if;
  perform 1 from public.books where id=p_book_id for update;
  select * into entry from public.library_entries where user_id=uid and book_id=p_book_id for update;
  if not found then raise exception 'Book not found in library'; end if;
  select * into e from public.editions where id=p_edition_id and book_id=p_book_id;
  if not found then raise exception 'Edition does not belong to this book'; end if;
  copy_selected:=p_mark_owned or entry.overall_status in ('Currently Reading','Paused') or entry.ownership_status in ('Owned','Borrowed','On Order');
  if p_mark_owned then
    update public.editions set preferred_copy=false where book_id=p_book_id and id<>e.id and preferred_copy;
    update public.editions set owned=true,preferred_copy=true,is_reference=false,exact_copy_verified=true,identity_locked=true,
      exact_copy_verified_at=case when p_source='isbn-scanner' and exact_copy_verification_source is distinct from p_source then now() else coalesce(exact_copy_verified_at,now()) end,
      exact_copy_verification_source=case when p_source='isbn-scanner' then p_source else coalesce(exact_copy_verification_source,p_source) end
      where id=e.id;
    update public.recommendations set recommendation_status='Acquired',updated_at=now()
      where user_id=uid and book_id=p_book_id and recommendation_status in ('New','Shortlisted','Wishlist');
  end if;
  if copy_selected then
    update public.library_entries set current_edition_id=e.id,
      ownership_status=case when p_mark_owned then 'Owned' else ownership_status end,
      overall_status=case when p_mark_owned and overall_status in ('Recommended','Wishlist','Not Interested') then 'Owned - Unread' else overall_status end
      where id=entry.id and (current_edition_id is distinct from e.id or (p_mark_owned and ownership_status is distinct from 'Owned'));
    update public.reading_sessions set edition_id=e.id where user_id=uid and book_id=p_book_id
      and status in ('Reading','Paused') and edition_id is distinct from e.id;
  else
    update public.editions set is_reference=(id=e.id) where book_id=p_book_id and (id=e.id or (is_reference and not owned));
    update public.books set reference_edition_id=e.id where id=p_book_id and reference_edition_id is distinct from e.id;
    update public.library_entries set current_edition_id=null where id=entry.id and current_edition_id is not null;
  end if;
  if p_source<>'isbn-scanner' or not e.exact_copy_verified or e.exact_copy_verification_source is distinct from p_source or entry.current_edition_id is distinct from e.id then
    insert into public.library_events(user_id,book_id,event_type,source,payload) values(uid,p_book_id,
      case when p_mark_owned then 'exact_copy_verified' else 'edition_selected' end,p_source,
      jsonb_build_object('old_edition_id',entry.current_edition_id,'edition_id',e.id,'page_count',e.page_count,'exact_copy_verified',p_mark_owned));
  end if;
  return jsonb_build_object('saved',true,'book_id',p_book_id,'edition_id',e.id,'mark_owned',p_mark_owned,'current_page',entry.current_page,
    'total_pages',entry.total_pages,'page_count',e.page_count,'exact_copy_verified',p_mark_owned or e.exact_copy_verified);
end $$;

create or replace function public.verify_owned_edition(p_book_id uuid,p_edition_id uuid,p_source text default 'frontend') returns jsonb
language sql security invoker set search_path='' as $$
  select public.select_book_edition(p_book_id,p_edition_id,true,'page',p_source);
$$;

create or replace function public.set_book_page_count(p_book_id uuid,p_total_pages integer,p_source text default 'frontend') returns jsonb
language plpgsql security invoker set search_path='' as $$
declare e_id uuid; physical boolean := p_source='physical copy confirmation';
begin
  if not private.is_owner() then raise exception 'Not authorized'; end if;
  if p_total_pages is null or p_total_pages<1 then raise exception 'Edition pages must be positive'; end if;
  select coalesce(l.current_edition_id,b.reference_edition_id) into e_id from public.library_entries l
    join public.books b on b.id=l.book_id where l.user_id=auth.uid() and b.id=p_book_id;
  if e_id is null then raise exception 'Choose an edition first'; end if;
  update public.editions set page_count=p_total_pages,identity_locked=true,
    page_count_verified=physical or (page_count=p_total_pages and page_count_verified),
    page_count_verification_source=case when physical then p_source when page_count=p_total_pages then page_count_verification_source end,
    printed_pagination_verified_at=case when physical and page_count is distinct from p_total_pages then now()
      when physical then coalesce(printed_pagination_verified_at,now()) when page_count=p_total_pages then printed_pagination_verified_at end
    where id=e_id;
  insert into public.library_events(user_id,book_id,event_type,source,payload)
    values(auth.uid(),p_book_id,'page_count_corrected',p_source,jsonb_build_object('edition_id',e_id,'edition_pages',p_total_pages,'physically_confirmed',physical));
  return jsonb_build_object('saved',true,'page_count',p_total_pages,'page_count_verified',physical);
end $$;

create or replace function public.set_reading_page_count(p_book_id uuid,p_total_pages integer,p_source text default 'frontend') returns jsonb
language plpgsql security invoker set search_path='' as $$
declare uid uuid := (select auth.uid()); session public.reading_sessions;
begin
  if not private.is_owner() then raise exception 'Not authorized'; end if;
  if p_total_pages is null or p_total_pages<1 then raise exception 'Reading pages must be positive'; end if;
  select * into session from public.reading_sessions where user_id=uid and book_id=p_book_id and status in ('Reading','Paused')
    order by started_at desc nulls last,created_at desc limit 1 for update;
  if not found then raise exception 'No active or paused reading session'; end if;
  if session.current_page>p_total_pages then raise exception 'Reading target cannot be below current page'; end if;
  update public.reading_sessions set total_pages=p_total_pages where id=session.id;
  update public.library_entries set total_pages=p_total_pages where user_id=uid and book_id=p_book_id;
  insert into public.library_events(user_id,book_id,session_id,event_type,source,payload)
    values(uid,p_book_id,session.id,'page_count_set',p_source,jsonb_build_object('total_pages',p_total_pages));
  return jsonb_build_object('total_pages',p_total_pages,'session_id',session.id);
end $$;

-- Alter just the deployed admin editor's page/edition coupling. Keep its work,
-- ownership and deliberately edited reading fields in the same transaction.
do $$ declare routine text; begin
  routine:=pg_get_functiondef('public.admin_edit_book(uuid,jsonb,jsonb,uuid,jsonb)'::regprocedure);
  if position('if p_edition ? ''page_count'' and (v_entry.current_edition_id' in routine)=0 then raise exception 'Unexpected book editor definition'; end if;
  routine:=regexp_replace(routine,'(?s)    if p_edition \? ''page_count'' and \(v_entry\.current_edition_id.*?    end if;','');
  routine:=replace(routine,'or (p_edition ? ''page_count'')','');
  routine:=replace(routine,'update public.editions set' || chr(10) || '      isbn10=',
    'update public.editions set identity_locked=identity_locked or p_edition<>''{}''::jsonb,' || chr(10) || '      isbn10=');
  routine:=replace(routine,'edition_id=coalesce((select current_edition_id from public.library_entries where id=v_entry.id),edition_id),',
    'edition_id=case when status in (''Reading'',''Paused'') and p_library ? ''display_edition_id'' then coalesce((select current_edition_id from public.library_entries where id=v_entry.id),edition_id) else edition_id end,');
  execute routine;
end $$;

create or replace function public.start_reading(p_book_id uuid,p_edition_id uuid default null,p_total_pages integer default null) returns uuid
language plpgsql security invoker set search_path='' as $$
declare uid uuid := (select auth.uid()); entry public.library_entries; session public.reading_sessions;
  selected_edition uuid; edition_pages integer; pages integer; started timestamptz;
begin
  if not private.is_owner() then raise exception 'Not authorized'; end if;
  if p_total_pages is not null and p_total_pages<1 then raise exception 'Reading pages must be positive'; end if;
  select reference_edition_id into selected_edition from public.books where id=p_book_id for update;
  select * into entry from public.library_entries where user_id=uid and book_id=p_book_id for update;
  if not found then raise exception 'Book not found in library'; end if;
  select * into session from public.reading_sessions where user_id=uid and book_id=p_book_id and status='Paused'
    order by started_at desc nulls last,created_at desc limit 1 for update;
  selected_edition:=coalesce(session.edition_id,p_edition_id,entry.current_edition_id,selected_edition);
  if selected_edition is not null then
    select page_count into edition_pages from public.editions where id=selected_edition and book_id=p_book_id;
    if not found then raise exception 'Edition does not belong to this book'; end if;
  end if;
  pages:=case when session.id is not null then coalesce(session.total_pages,entry.total_pages,p_total_pages,edition_pages)
    else coalesce(p_total_pages,edition_pages,case when entry.overall_status not in ('Read','DNF') then entry.total_pages end) end;
  if session.id is not null then
    update public.reading_sessions set status='Reading',last_progress_at=now(),total_pages=pages where id=session.id;
  else
    started:=now();
    insert into public.reading_sessions(user_id,book_id,edition_id,session_type,status,started_at,current_page,total_pages,last_progress_at)
      values(uid,p_book_id,selected_edition,'First Read','Reading',started,0,pages,started) returning * into session;
  end if;
  update public.library_entries set overall_status='Currently Reading',current_edition_id=selected_edition,
    current_page=coalesce(session.current_page,0),total_pages=pages,started_at=coalesce(session.started_at,started,entry.started_at),completed_at=null where id=entry.id;
  insert into public.library_events(user_id,book_id,session_id,event_type,source,payload)
    values(uid,p_book_id,session.id,'reading_started','frontend',jsonb_build_object('total_pages',pages));
  return session.id;
end $$;

create function private.protect_printed_pagination() returns trigger
language plpgsql set search_path='' as $$
begin
  if row(new.book_id,private.scan_isbn13(new.isbn13),private.scan_isbn13(new.isbn10)) is distinct from
     row(old.book_id,private.scan_isbn13(old.isbn13),private.scan_isbn13(old.isbn10))
     and coalesce(private.scan_isbn13(new.isbn13),private.scan_isbn13(new.isbn10)) is distinct from coalesce(private.scan_isbn13(old.isbn13),private.scan_isbn13(old.isbn10)) then
    new.printed_pagination_verified_at:=null;
    new.page_count_verified:=false;
    new.page_count_verification_source:=null;
  elsif new.page_count is distinct from old.page_count and new.printed_pagination_verified_at is not distinct from old.printed_pagination_verified_at then
    new.printed_pagination_verified_at:=null;
    new.page_count_verified:=false;
    new.page_count_verification_source:=null;
  end if;
  if new.page_count_verified and new.page_count is null then new.page_count_verified:=false; end if;
  if old.printed_pagination_verified_at is not null and new.printed_pagination_verified_at is null then
    new.narrative_identity_revision:=gen_random_uuid();
  end if;
  return new;
end $$;
create trigger zz_printed_pagination before update on public.editions for each row execute function private.protect_printed_pagination();

create function private.mark_edition_position_change() returns trigger
language plpgsql set search_path='' as $$
begin
  if new.edition_id is distinct from old.edition_id then new.printed_position_needs_confirmation:=true; end if;
  return new;
end $$;
create trigger printed_position_edition_change before update on public.reading_sessions
  for each row execute function private.mark_edition_position_change();

create or replace function public.save_reading_progress(p_book_id uuid,p_page integer,p_total_pages integer default null)
returns jsonb language plpgsql security invoker set search_path='' as $$
declare uid uuid := (select auth.uid()); session public.reading_sessions; outcome jsonb;
begin
  if not private.is_owner() then raise exception 'Not authorized'; end if;
  if p_page is null or p_page<0 then raise exception 'Page must be non-negative'; end if;
  if p_total_pages is not null and p_total_pages<1 then raise exception 'Reading pages must be positive'; end if;
  perform 1 from public.library_entries where user_id=uid and book_id=p_book_id for update;
  select * into session from public.reading_sessions where user_id=uid and book_id=p_book_id and status='Reading'
    order by started_at desc nulls last,created_at desc limit 1 for update;
  if not found then raise exception 'No active reading session'; end if;
  if p_page>coalesce(p_total_pages,session.total_pages) then raise exception 'Page exceeds reading target'; end if;
  if p_total_pages is not null and p_total_pages is distinct from session.total_pages then
    perform public.set_reading_page_count(p_book_id,p_total_pages,'frontend');
  end if;
  outcome:=public.update_reading_progress(p_book_id,p_page,'frontend');
  if session.printed_position_needs_confirmation then
    update public.reading_sessions set printed_position_needs_confirmation=false where id=session.id;
  end if;
  return outcome;
end $$;

create or replace function private.narrative_position(p_owner uuid,p_session uuid)
returns table(session_id uuid,book_id uuid,edition_id uuid,current_page integer,total_pages integer,
  session_revision uuid,library_revision uuid,identity_revision uuid,consistent_position boolean,exact_edition boolean,consistent_edition boolean)
language sql stable set search_path='' as $$
  select s.id,s.book_id,s.edition_id,s.current_page,s.total_pages,s.narrative_position_revision,
    l.narrative_position_revision,e.narrative_identity_revision,
    coalesce(s.current_page=l.current_page and s.edition_id=l.current_edition_id and e.book_id=s.book_id,false),
    coalesce(e.exact_copy_verified and e.page_count_verified and e.printed_pagination_verified_at is not null
      and not s.printed_position_needs_confirmation and s.current_page between 0 and e.page_count,false),
    coalesce(s.edition_id=l.current_edition_id and e.book_id=s.book_id,false)
  from public.reading_sessions s join public.library_entries l on l.user_id=s.user_id and l.book_id=s.book_id
  left join public.editions e on e.id=s.edition_id
  where s.id=p_session and s.user_id=p_owner and (
     (s.status='Reading' and l.overall_status='Currently Reading') or (s.status='Completed' and l.overall_status='Read'));
$$;

create function private.has_reviewed_narrative_mapping(p_book_id uuid,p_edition_id uuid) returns boolean
language sql stable security definer set search_path='' as $$
  select private.is_owner() and exists(select 1 from public.library_entries l join public.books b on b.id=l.book_id
    where l.user_id=auth.uid() and l.book_id=p_book_id and l.ownership_status='Owned' and p_edition_id=coalesce(l.current_edition_id,b.reference_edition_id))
    and exists(select 1 from private.reviewed_narrative_sections(p_edition_id));
$$;
revoke all on function private.has_reviewed_narrative_mapping(uuid,uuid) from public,anon;
grant execute on function private.has_reviewed_narrative_mapping(uuid,uuid) to authenticated;

create function public.library_accuracy() returns table(book_id uuid,title text,isbn text,confirmed boolean,
  edition_pages integer,edition_pages_verified boolean,printed_pagination_verified boolean,reviewed_mapping boolean)
language sql stable security invoker set search_path='' as $$
  select v.id,v.title,coalesce(e.isbn13,e.isbn10),
    coalesce(e.exact_copy_verified and coalesce(private.scan_isbn13(e.isbn13),private.scan_isbn13(e.isbn10)) is not null,false),
    e.page_count,coalesce(e.page_count_verified,false),e.printed_pagination_verified_at is not null,
    private.has_reviewed_narrative_mapping(v.id,e.id)
  from public.v_library v left join public.editions e on e.id=v.display_edition_id
  where private.is_owner() and v.ownership_status='Owned' order by v.title,v.id;
$$;
revoke all on function public.library_accuracy() from public,anon;
grant execute on function public.library_accuracy() to authenticated;

commit;

