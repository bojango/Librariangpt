-- Run from the trusted project SQL connector against the existing schema.
-- This inventory contains no reader prose or narrative content and performs no writes.
select b.title,
  (select string_agg(a.name, ', ' order by ba.author_order)
   from public.book_authors ba join public.authors a on a.id=ba.author_id where ba.book_id=b.id) as authors,
  case when l.current_edition_id is not null then 'selected'
       when b.reference_edition_id is not null then 'reference' else 'missing' end as edition_selection,
  e.isbn13,e.isbn10,e.publisher,e.publication_year,e.format,e.binding,e.language,e.page_count,
  e.exact_copy_verified,e.page_count_verified,e.chapter_map_status,
  (select count(*) from public.edition_chapters c where c.edition_id=e.id) as chapter_rows,
  (select count(*) from public.edition_chapters c where c.edition_id=e.id and c.verified
     and c.start_page is not null and c.end_page is not null) as legacy_verified_bounded_rows,
  (select count(*) from public.reading_sessions s where s.user_id=l.user_id and s.book_id=b.id
     and s.status='Reading') as active_reading_sessions
from private.app_state app join public.library_entries l on l.user_id=app.owner_user_id
join public.books b on b.id=l.book_id
left join public.editions e on e.id=coalesce(l.current_edition_id,b.reference_edition_id) and e.book_id=b.id
where app.singleton and l.ownership_status='Owned' and l.overall_status='Owned - Unread'
order by b.title,b.id;
