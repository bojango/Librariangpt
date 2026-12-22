alter table public.book_quotes
  add column is_pinned boolean not null default false;
