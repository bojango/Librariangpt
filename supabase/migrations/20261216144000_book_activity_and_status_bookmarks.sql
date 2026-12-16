-- Keep the existing automatic edition date. A reader override survives provider
-- refreshes and can be cleared to reveal the latest automatic value.
alter table public.editions
  add column publication_date_override date,
  add column publication_month smallint check (publication_month between 1 and 12),
  add column publication_date_source text;

alter table public.library_entries
  drop constraint library_entries_ownership_status_check,
  add constraint library_entries_ownership_status_check check (
    ownership_status in ('Not Owned', 'Owned', 'On Order', 'Pre-ordered', 'Borrowed', 'Unknown')
  );

-- Preserve deployed routine attributes, grants, and unrelated function bodies.
do $$
declare
  signature regprocedure;
  routine text;
  updated text;
  ownership_list constant text := '''Not Owned'',''Owned'',''On Order'',''Borrowed'',''Unknown''';
  extended_list constant text := '''Not Owned'',''Owned'',''On Order'',''Pre-ordered'',''Borrowed'',''Unknown''';
begin
  foreach signature in array array[
    'public.set_library_status(uuid,text,text,text,text)'::regprocedure,
    'public.library_add_existing_book(uuid,text,text,text)'::regprocedure,
    'public.library_add_selected_result(jsonb,text,text)'::regprocedure,
    'public.admin_edit_book(uuid,jsonb,jsonb,uuid,jsonb)'::regprocedure,
    'private.planner_set_availability(uuid,text,date)'::regprocedure
  ] loop
    routine := pg_get_functiondef(signature);
    updated := replace(routine, ownership_list, extended_list);
    if updated = routine then raise exception 'Unexpected ownership validator: %', signature; end if;
    if signature = 'public.admin_edit_book(uuid,jsonb,jsonb,uuid,jsonb)'::regprocedure then
      routine := updated;
      updated := replace(routine, 'publication_date=case', $patch$publication_date_override=case
        when p_edition ? 'publication_date_override' then nullif(trim(p_edition->>'publication_date_override'), '')::date
        else publication_date_override end,
      publication_date=case$patch$);
      if updated = routine then raise exception 'Unexpected edition editor'; end if;
      updated := replace(updated, 'identity_locked=identity_locked or p_edition<>',
        'identity_locked=identity_locked or (p_edition - ''publication_date_override'')<>');
    elsif signature = 'public.library_add_selected_result(jsonb,text,text)'::regprocedure then
      routine := updated;
      updated := replace(routine, 'publisher,publication_year,language,format,page_count,',
        'publisher,publication_year,publication_date,publication_month,publication_date_source,language,format,page_count,');
      updated := replace(updated, ',v_year,v_language,', $patch$,v_year,
        case when p_result->>'publication_date' ~ '^\d{4}-\d{2}-\d{2}$'
          then (p_result->>'publication_date')::date end,
        case when p_result->>'publication_month' ~ '^(0?[1-9]|1[0-2])$' and v_year is not null
          then (p_result->>'publication_month')::smallint end,
        nullif(p_result->>'publication_date_source',''),v_language,$patch$);
      if position('publication_date_source' in updated) = 0 or position('p_result->>''publication_month''' in updated) = 0 then
        raise exception 'Unexpected selected edition insert';
      end if;
    elsif signature = 'private.planner_set_availability(uuid,text,date)'::regprocedure then
      updated := replace(updated, 'ownership=''On Order''', 'ownership in (''On Order'',''Pre-ordered'')');
    end if;
    execute updated;
  end loop;

  -- Both ordered states can carry an explicit arrival date. A publication date
  -- never supplies that estimate or changes ownership.
  foreach signature in array array[
    'private.next_read_candidates(uuid)'::regprocedure,
    'private.compose_next_read(uuid,text,boolean,jsonb,text)'::regprocedure,
    'private.next_read_changed()'::regprocedure,
    'private.claim_recommendation_work(uuid,integer)'::regprocedure
  ] loop
    routine := pg_get_functiondef(signature);
    updated := replace(routine, 'ownership_status=''On Order''', 'ownership_status in (''On Order'',''Pre-ordered'')');
    if updated = routine then
      updated := replace(routine, 'ownership_status''=''On Order''', 'ownership_status'' in (''On Order'',''Pre-ordered'')');
    end if;
    if updated = routine then raise exception 'Unexpected order detection: %', signature; end if;
    execute updated;
  end loop;

  foreach signature in array array[
    'public.select_book_edition(uuid,uuid,boolean,text,text)'::regprocedure,
    'private.capture_reading_activity()'::regprocedure,
    'private.queue_recommendation_changes(uuid,uuid[],text[],text[],text,boolean,boolean,boolean)'::regprocedure,
    'private.recommendation_output(jsonb,text,jsonb)'::regprocedure
  ] loop
    routine := pg_get_functiondef(signature);
    updated := replace(replace(routine,
      '''Owned'',''Borrowed'',''On Order''', '''Owned'',''Borrowed'',''On Order'',''Pre-ordered'''),
      '''Owned'',''On Order''', '''Owned'',''On Order'',''Pre-ordered''');
    if updated = routine then raise exception 'Unexpected ordered status list: %', signature; end if;
    execute updated;
  end loop;

  routine := pg_get_functiondef('public.protect_locked_edition_identity()'::regprocedure);
  updated := replace(routine, '  if old.identity_locked and not v_manual_owner then', $patch$  if not v_manual_owner then
    new.publication_date_override := old.publication_date_override;
  end if;

  if old.identity_locked and not v_manual_owner then
    new.publication_month := old.publication_month;
    new.publication_date_source := old.publication_date_source;$patch$);
  if updated = routine then raise exception 'Unexpected edition identity guard'; end if;
  execute updated;
end $$;

do $$
declare
  definition text := pg_get_viewdef('public.v_library'::regclass);
  updated text;
begin
  updated := replace(definition, 'END AS printed_position_needs_confirmation',
    'END AS printed_position_needs_confirmation, e.publication_date_override AS edition_date_override,
     e.publication_month AS edition_month, coalesce(e.publication_date_source, e.metadata_source) AS edition_date_source,
     case when exists (
       select from public.collection_catalogue_books catalogue
       where catalogue.book_id=b.id and catalogue.publication_state=''forthcoming''
     ) then ''forthcoming''::text end AS publication_state');
  if updated = definition then raise exception 'Unexpected library publication projection'; end if;
  execute 'create or replace view public.v_library with (security_invoker=true) as ' || updated;

  definition := pg_get_viewdef('public.v_wishlist'::regclass);
  updated := replace(definition, E'    notes\n', E'    notes, edition_date_override, edition_month, edition_date_source, publication_state\n');
  updated := replace(updated, $old$WHERE (overall_status = 'Wishlist'::text)$old$,
    $new$WHERE (overall_status = 'Wishlist'::text OR ownership_status = 'Pre-ordered'::text)$new$);
  if position('edition_date_override' in updated) = 0 or position('Pre-ordered' in updated) = 0 then
    raise exception 'Unexpected wishlist projection';
  end if;
  execute 'create or replace view public.v_wishlist with (security_invoker=true) as ' || updated;
end $$;
