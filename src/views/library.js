import { chrome } from '../ui/chrome.js';
import { cover, esc } from '../ui/format.js';
import { libraryTabs } from './collections.js';
import { upcomingWishlistBooks, wishlistBook } from '../utils/book-status.js';
import { horizontalBookCard } from './home.js';

export const FILTERS = ['All', 'Owned', 'Unread', 'Read', 'Wishlist', 'Recommended'];

export function filteredBooks(state, routeName) {
  const query = state.queries[routeName] || '';
  const filter = routeName === 'wishlist' ? 'Wishlist' : state.filters.library === 'Recommended' ? 'All' : state.filters.library;
  let books = [...state.books];
  if (query.trim()) {
    const term = query.trim().toLowerCase();
    books = books.filter(book => [book.title, book.authors, book.primary_genre, book.series].some(value => String(value || '').toLowerCase().includes(term)));
  }
  if (filter === 'Owned') books = books.filter(book => book.ownership_status === 'Owned');
  if (filter === 'Unread') books = books.filter(book => book.overall_status === 'Owned - Unread');
  if (filter === 'Read') books = books.filter(book => book.overall_status === 'Read');
  if (filter === 'Wishlist') books = books.filter(wishlistBook);
  return books.sort((a, b) => a.title.localeCompare(b.title));
}

function card(book, index, context, now) {
  const eager = book.overall_status === 'Currently Reading' || index < 6;
  const high = book.overall_status === 'Currently Reading' || index < 3;
  return `<article class="book-card" data-open-book="${book.id}" tabindex="0" role="button" aria-label="Open ${esc(book.title)}">${cover(book, '', { eager, high, context, now })}<div class="book-title">${esc(book.title)}</div><div class="book-author">${esc(book.authors || 'Unknown author')}</div></article>`;
}

export function libraryView(state, routeName, now = new Date()) {
  const books = filteredBooks(state, routeName);
  const filter = routeName === 'wishlist' ? 'Wishlist' : state.filters.library === 'Recommended' ? 'All' : state.filters.library;
  const context = filter === 'Wishlist' ? 'wishlist' : ['Owned', 'Unread'].includes(filter) ? 'owned' : filter === 'Read' ? 'history' : 'mixed';
  const upcoming = filter === 'Wishlist' ? upcomingWishlistBooks(books, now) : [];
  const upcomingIds = new Set(upcoming.map(({ book }) => book.id));
  const upcomingShelf = upcoming.length ? `<section class="section wishlist-upcoming"><div class="section-header"><h2>Upcoming releases</h2></div><div class="shelf">${upcoming.map(({ book, release }) => horizontalBookCard(book, { context: 'upcoming', note: release.label, now })).join('')}</div></section>` : '';
  const cards = books.filter(book => !upcomingIds.has(book.id)).map((book, index) => card(book, index, context, now)).join('');
  return chrome(`${routeName === 'library' ? libraryTabs('books') : ''}<div class="toolbar"><button class="btn btn-primary" data-add-book type="button">Add book</button><input id="library-search" class="input search" data-library-search="${routeName}" type="search" placeholder="Search title, author, genre or series" value="${esc(state.queries[routeName] || '')}">${routeName === 'library' ? `<div class="filters">${FILTERS.map(item => item === 'Recommended' ? `<button class="filter" data-route="recommendations" type="button">${item}</button>` : `<button class="filter ${filter === item ? 'active' : ''}" data-filter="${item}" type="button">${item}</button>`).join('')}</div>` : ''}</div>${upcomingShelf}<div class="library-grid">${cards}</div>`, routeName, { wishlistCount: books.length });
}
