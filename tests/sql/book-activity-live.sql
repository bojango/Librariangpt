-- Run with psql against a disposable restore. All fixture mutations roll back.
begin;
select set_config('request.jwt.claim.sub', owner_user_id::text, true) from private.app_state;
set local role authenticated;

create temp table book_activity_fixture as
select (saved->>'book_id')::uuid as book_id, (saved->>'edition_id')::uuid as edition_id
from public.library_add_selected_result(
  '{"title":"Book Activity SQL Fixture","isbn13":"9781234567897","publication_year":2030,"publication_month":5,"publication_date_source":"Google Books"}',
  'Wishlist','Pre-ordered'
) saved;
grant select on book_activity_fixture to service_role;

do $$
declare
  f book_activity_fixture;
  book record;
begin
  select * into f from book_activity_fixture;
  select * into strict book from public.v_wishlist where id=f.book_id;
  assert book.ownership_status='Pre-ordered' and book.edition_year=2030 and book.edition_month=5;
  assert book.edition_date is null and book.edition_date_override is null;
  perform public.admin_edit_book(f.book_id,'{}','{}',f.edition_id,'{"publication_date_override":"2030-05-31"}');
  select * into strict book from public.v_library where id=f.book_id;
  assert book.edition_date_override='2030-05-31'::date;
  assert book.edition_date is null and book.edition_month=5;
end $$;

reset role;
select set_config('request.jwt.claim.sub', '', true);
set local role service_role;
update public.editions set publication_date='2030-05-16', publication_month=null, publication_date_override=null
where id=(select edition_id from book_activity_fixture);

reset role;
select set_config('request.jwt.claim.sub', owner_user_id::text, true) from private.app_state;
set local role authenticated;
do $$
declare
  f book_activity_fixture;
  book record;
begin
  select * into f from book_activity_fixture;
  select * into strict book from public.v_wishlist where id=f.book_id;
  assert book.edition_date='2030-05-16'::date and book.edition_date_override='2030-05-31'::date;
  perform public.admin_edit_book(f.book_id,'{}','{}',f.edition_id,'{"publication_date_override":null}');
  select * into strict book from public.v_wishlist where id=f.book_id;
  assert book.edition_date='2030-05-16'::date and book.edition_date_override is null;
  assert book.ownership_status='Pre-ordered';
  perform public.set_book_availability(f.book_id,'Pre-ordered','2030-06-02');
  assert (select expected_available_on from public.library_entries where book_id=f.book_id)='2030-06-02'::date;
  perform public.set_library_status(f.book_id,'Wishlist','Not Owned');
  assert (select ownership_status from public.v_wishlist where id=f.book_id)='Not Owned';
  perform public.set_library_status(f.book_id,'Wishlist','Pre-ordered');
  assert (select ownership_status from public.v_wishlist where id=f.book_id)='Pre-ordered';
end $$;

select set_config('request.jwt.claim.sub', '3a323a07-6b40-4bbc-b431-54964141e136', true);
do $$ begin
  assert not exists(select from public.v_library where id=(select book_id from book_activity_fixture));
end $$;

rollback;
