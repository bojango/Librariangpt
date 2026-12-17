const DAY = 86_400_000;
const months = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

export const PRE_ORDERED = 'Pre-ordered';
export const ORDERED_STATUSES = ['On Order', PRE_ORDERED];
export const OWNERSHIP_STATUSES = ['Not Owned', 'Owned', ...ORDERED_STATUSES, 'Borrowed', 'Unknown'];

export function wishlistBook(book) {
  return book.overall_status === 'Wishlist' || book.ownership_status === PRE_ORDERED;
}

function localDateKey(date) {
  return [date.getFullYear(), date.getMonth() + 1, date.getDate()].map(n => String(n).padStart(2, '0')).join('-');
}

function dateStamp(key) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(key || '')) return NaN;
  const date = new Date(key + 'T00:00:00Z');
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === key ? +date : NaN;
}

export function editorialDate(key) {
  if (!Number.isFinite(dateStamp(key))) return '';
  const day = Number(key.slice(8));
  const ending = day >= 11 && day <= 13 ? 'th' : ({ 1: 'st', 2: 'nd', 3: 'rd' }[day % 10] || 'th');
  return day + ending + ' ' + months[Number(key.slice(5, 7)) - 1] + ' ' + key.slice(0, 4);
}

export function completionDate(value) {
  if (!value) return '';
  if (/^\d{4}-\d{2}-\d{2}$/.test(value)) return editorialDate(value);
  const date = new Date(value);
  return Number.isFinite(date.getTime()) ? editorialDate(localDateKey(date)) : '';
}

export function releaseInfo(book, now = new Date()) {
  const today = localDateKey(now);
  const exact = book.edition_date_override || book.edition_date;
  if (Number.isFinite(dateStamp(exact))) {
    const days = (dateStamp(exact) - dateStamp(today)) / DAY;
    return {
      upcoming: days >= 0, exact, label: editorialDate(exact),
      countdown: days > 1 ? 'Releases in ' + days + ' days' : days === 1 ? 'Releases tomorrow' : days === 0 ? 'Releases today' : ''
    };
  }

  const year = Number(book.edition_year);
  const month = months[Number(book.edition_month) - 1];
  if (Number.isInteger(year) && year >= 1000 && year <= 9999) {
    const lastPossibleDate = month
      ? year + '-' + String(book.edition_month).padStart(2, '0') + '-' + new Date(Date.UTC(year, Number(book.edition_month), 0)).getUTCDate()
      : year + '-12-31';
    const upcoming = book.publication_state !== 'published' && lastPossibleDate >= today &&
      (year > now.getFullYear() || (month && Number(book.edition_month) >= now.getMonth() + 1) || book.publication_state === 'forthcoming' || book.ownership_status === PRE_ORDERED);
    return { upcoming: Boolean(upcoming), label: month ? month + ' ' + year : String(year), countdown: '' };
  }

  return {
    upcoming: book.publication_state === 'forthcoming' || book.ownership_status === PRE_ORDERED,
    label: '', countdown: ''
  };
}

export function upcomingWishlistBooks(books, now = new Date()) {
  return books.filter(wishlistBook).map(book => ({ book, release: releaseInfo(book, now) }))
    .filter(({ release }) => release.upcoming)
    .sort((a, b) => (a.release.exact || '9999-99-99').localeCompare(b.release.exact || '9999-99-99') ||
      a.book.title.localeCompare(b.book.title));
}

const PRIORITY = ['completed', 'reading', 'preordered', 'upcoming', 'owned', 'wishlist'];
const CONTEXTS = {
  detail: ['completed', 'preordered', 'upcoming'],
  mixed: PRIORITY,
  owned: PRIORITY.filter(kind => kind !== 'owned'),
  wishlist: ['preordered', 'upcoming'],
  reading: [],
  history: [],
  upcoming: ['preordered'],
  upNext: ['completed', 'reading', 'upcoming'],
  collection: ['upcoming']
};

export function bookBookmark(book, context, now, libraryBook) {
  const available = CONTEXTS[context];
  if (!available?.length) return null;
  book = libraryBook ?? book;
  const owned = book.ownership_status === 'Owned' || (!book.ownership_status && book.overall_status === 'Owned - Unread');
  const states = {
    completed: book.overall_status === 'Read' || book.reading_state === 'completed' || book.completed === true,
    reading: book.overall_status === 'Currently Reading' || book.reading_state === 'current',
    preordered: book.ownership_status === PRE_ORDERED,
    get upcoming() { return releaseInfo(book, now).upcoming; },
    owned,
    wishlist: book.overall_status === 'Wishlist'
  };
  const primary = PRIORITY.find(kind => states[kind]);
  return available.includes(primary) ? primary : null;
}
