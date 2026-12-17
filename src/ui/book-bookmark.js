import { bookBookmark } from '../utils/book-status.js';

const icons = {
  completed: ['Completed', '<path d="m4 8.5 2.6 2.6L12.5 5"/>'],
  reading: ['Currently reading', '<path d="M8 5C6.5 3.5 4.5 3 2 3.5v8c2.5-.5 4.5 0 6 1.5 1.5-1.5 3.5-2 6-1.5v-8C11.5 3 9.5 3.5 8 5v8"/>'],
  preordered: ['Pre-ordered', '<rect x="2" y="3.5" width="12" height="11" rx="1"/><path d="M5 2v3m6-3v3M2 7h12m-8.5 3.5 1.6 1.6L10.5 9"/>'],
  upcoming: ['Upcoming release', '<rect x="2" y="3.5" width="12" height="11" rx="1"/><path d="M5 2v3m6-3v3M2 7h12M5 10h1m2 0h1m2 0h.1M5 12h1m2 0h1"/>'],
  owned: ['Owned', '<path d="M4 2.5h8.5v11H4A1.5 1.5 0 0 1 2.5 12V4A1.5 1.5 0 0 1 4 2.5Zm0 0v9h8.5M4 11.5c-.8 0-1.5.7-1.5 1.5"/>'],
  wishlist: ['Wishlist', '<path d="M8 13.3 2.8 8.1A3 3 0 0 1 7 3.9l1 1 1-1a3 3 0 0 1 4.2 4.2Z"/>']
};

export function bookmarkMarkup(book, context, now, libraryBook) {
  const variant = bookBookmark(book, context, now, libraryBook);
  if (!variant) return '';
  const [label, icon] = icons[variant];
  return '<span class="book-bookmark book-bookmark-' + variant + '" role="img" aria-label="' + label + '" title="' + label + '"><svg viewBox="0 0 16 16" aria-hidden="true">' + icon + '</svg></span>';
}
