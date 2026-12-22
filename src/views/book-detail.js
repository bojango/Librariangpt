import { completionEstimate } from '../utils/reading-activity.js';
import { chrome } from '../ui/chrome.js';
import { bookStatusPills, cover as baseCover, esc, estimatedWordCount, findBookUrl, fmtDate, pagesPerDay, progressPct, progressText, readingDayCount, statusPill } from '../ui/format.js';
import { formatMetadataLanguage, formatPublicationPlace, selectGoodreadsRating } from '../utils/metadata.js';
import { positivePageCount, recordedReadingPageCount } from '../utils/reading-pages.js';
import { bookShelfCard, relatedBooksMarkup } from '../features/related-books.js';
import { workRouteId } from '../features/collections.js';
import { librarianNoteMarkup } from './librarian-note.js';
import { awardsSection } from '../features/accolades.js';
import { uiCopyHtml } from '../ui/copy.js';
import { bookReadingTime, durationHms } from '../utils/reading-time.js';
import { canQueueBook } from '../features/up-next.js';
import { confirmedSectionLabel } from '../features/chapter-map.js';
import { journeyProgress } from './thematic-paths.js';

import { bookActivity, hasReadingStats } from '../ui/book-activity.js';
import { ORDERED_STATUSES, releaseInfo, wishlistBook } from '../utils/book-status.js';

const cover = (book, now) => baseCover(book, '', { eager: true, high: true, context: 'detail', now });

const fmtRating = value => value == null ? '—' : Number(value).toFixed(2);
const fmtCount = value => value == null ? '' : new Intl.NumberFormat('en-GB', { notation: Number(value) >= 100000 ? 'compact' : 'standard', maximumFractionDigits: 1 }).format(Number(value));

function providerLogo(provider = '') {
  const name = provider.toLowerCase();
  if (name.includes('goodreads')) return './assets/goodreads.svg';
  if (name.includes('google')) return './assets/google-books.svg';
  if (name.includes('open library')) return './assets/open-library.svg';
  return null;
}

function ratingCard(rating) {
  const logo = providerLogo(rating.provider);
  const inner = `${logo ? `<img src="${logo}" alt="${esc(rating.provider)} logo">` : '<span class="rating-fallback">★</span>'}<span class="rating-copy"><strong>${fmtRating(rating.rating_5)}<small>/5</small></strong><span>${esc(rating.provider || 'Public')} · ${rating.rating_count != null ? `${esc(fmtCount(rating.rating_count))} ratings` : 'Community rating'}</span></span>`;
  const date = rating.fetched_at ? ` title="Retrieved ${esc(fmtDate(rating.fetched_at))}"` : '';
  return /^https:\/\//i.test(rating.source_url) ? `<a class="rating-card rating-public" href="${esc(rating.source_url)}" target="_blank" rel="noopener noreferrer"${date}>${inner}</a>` : `<div class="rating-card rating-public"${date}>${inner}</div>`;
}

function goodreadsUnavailableCard() {
  return '<div class="rating-card rating-public rating-empty-card"><img src="./assets/goodreads.svg" alt="Goodreads logo"><span class="rating-copy"><strong>Goodreads</strong><span>Rating unavailable</span></span></div>';
}

function compatibilityCard(recommendation) {
  const score = recommendation?.match_score_10;
  return `<div class="rating-card rating-public compatibility-card"><span class="rating-copy"><strong>${score == null ? 'Assessment pending' : `${Number(score).toFixed(1)}<small>/10</small>`}</strong><span>Librarian compatibility</span></span></div>`;
}

function userRatingCard(book) {
  const has = book.user_rating_5 != null;
  return `<button class="rating-card rating-user" type="button" data-review="${book.id}"><span class="rating-user-mark">YOU</span><span class="rating-copy"><strong>${has ? fmtRating(book.user_rating_5) : 'Rate'}${has ? '<small>/5</small>' : ''}</strong><span>${has ? 'Your rating · tap to edit' : 'Add your rating & review'}</span></span></button>`;
}

function shortSynopsis(text, max = 390) {
  const clean = String(text || '').replace(/\s+/g, ' ').trim();
  if (clean.length <= max) return { short: clean, full: clean, truncated: false };
  let cut = clean.slice(0, max);
  cut = cut.slice(0, Math.max(cut.lastIndexOf(' '), max - 45)).trim();
  return { short: `${cut}…`, full: clean, truncated: true };
}

function startReadingAction(book) {
  const canStart = ['Owned - Unread', 'Paused'].includes(book.overall_status) || (book.ownership_status === 'Owned' && !['Currently Reading', 'Read'].includes(book.overall_status));
  const canQueue = canQueueBook(book);
  if (!canStart && !canQueue) return '';
  const start = canStart ? `<button class="btn btn-primary" type="button" data-start="${book.id}">${book.overall_status === 'Paused' ? 'Resume reading' : 'Start reading'}</button>` : '';
  const queue = canQueue ? `<button class="btn" type="button" data-add-up-next="${book.id}">Add to Up Next</button>` : '';
  return `<div class="detail-actions${canStart && canQueue ? ' book-start-actions' : ''}">${start}${queue}</div>`;
}

function actions(book) {
  const reading = book.overall_status === 'Currently Reading';
  const wishlist = !wishlistBook(book) && book.ownership_status !== 'Owned';
  if (!reading && !wishlist) return '';
  return `<div class="detail-actions ${reading ? 'progress-actions' : ''}">${reading ? `<button class="btn btn-primary" data-progress="${book.id}">Update progress</button>` : ''}${reading ? `<button class="btn" data-finish="${book.id}">Finish</button><button class="btn" data-pause="${book.id}">Pause</button><button class="btn btn-danger" data-dnf="${book.id}">DNF</button>` : ''}${!wishlistBook(book) && book.ownership_status !== 'Owned' ? `<button class="btn wishlist-action" data-wishlist="${book.id}"><span class="wishlist-heart" aria-hidden="true">♡</span>Add to wishlist</button>` : ''}${reading ? `<button class="btn" data-cover-picker="${book.id}">Edit cover</button>` : ''}</div>`;
}

function progress(book, chapter) {
  if (book.overall_status !== 'Currently Reading') return '';
  const pct = progressPct(book);
  return `<div class="progress-block"><div class="progress-meta"><span>${esc(progressText(book))}</span><span>${book.total_pages ? `${Math.round(pct)}%` : ''}</span></div>${chapter ? `<div class="chapter-progress-line">${esc(chapter)}</div>` : ''}<div class="progress-track"><div class="progress-fill" data-progress-book="${book.id}" data-progress-value="${pct}" style="--progress:${pct}%"></div></div></div>`;
}

function progressSection(book, chapter) {
  if (book.overall_status !== 'Currently Reading') return '';
  return `<section class="progress-section"><h2>${uiCopyHtml('book.progress')}</h2>${progress(book, chapter)}${actions(book)}</section>`;
}

function pageLabel(quote) {
  if (quote.page_start && quote.page_end && quote.page_end !== quote.page_start) return `pp. ${quote.page_start}–${quote.page_end}`;
  return quote.page_start ? `p. ${quote.page_start}` : '';
}

function quotesSection(detail) {
  const quotes = detail.quotes || [];
  const previewCount = 2;
  const cards = quotes.map((quote, index) => {
    const location = [pageLabel(quote), quote.chapter].filter(Boolean).join(' · ');
    return `<article class="saved-quote-v40"${index >= previewCount ? ' data-extra-quote hidden' : ''}><blockquote>${esc(quote.quote_text)}</blockquote>${location ? `<p class="saved-quote-location-v40">${esc(location)}</p>` : ''}${quote.note ? `<p class="saved-quote-note-v40">${esc(quote.note)}</p>` : ''}<div class="saved-quote-actions-v40"><button type="button" data-quote-edit="${quote.id}">Edit</button><button type="button" data-quote-delete="${quote.id}">Delete</button></div></article>`;
  }).join('');
  const list = cards ? `<div class="saved-quotes-list-v40" id="saved-quotes">${cards}</div>` : '<p class="book-quotes-empty-v40">No saved passages yet.</p>';
  const toggle = quotes.length > previewCount ? '<div class="saved-quote-actions-v40"><button type="button" data-quote-toggle aria-expanded="false" aria-controls="saved-quotes">Read more +</button></div>' : '';
  return `<section class="book-quotes-v40" data-detail-slot="quotes"><div class="book-quotes-head-v40"><div><h2>Quotes & passages${quotes.length ? ` <span>${quotes.length}</span>` : ''}</h2></div><div class="book-quotes-actions-v40"><button class="quote-scan-btn-v40" type="button" data-quote-scan>Scan page</button><button class="quote-manual-btn-v40" type="button" data-quote-add>+ Add</button></div></div>${list}${toggle}</section>`;
}

function exactCopy(book) {
  if (book.ownership_status !== 'Owned') return '';
  const pages = positivePageCount(book.edition_page_count);
  return `<section class="exact-copy-card" data-detail-slot="exact-copy"><div class="exact-copy-head"><div><span class="exact-copy-eyebrow">Your physical copy</span><strong>${book.exact_copy_verified ? 'Exact edition verified' : 'Edition not yet verified'}</strong></div><span class="copy-state ${book.exact_copy_verified ? 'ok' : 'warn'}">${book.exact_copy_verified ? 'Verified' : 'Check'}</span></div><div class="copy-facts"><div><span>ISBN</span><strong>${esc(book.isbn13 || book.isbn10 || 'Not recorded')}</strong></div><div><span>Edition pages</span><strong>${pages ? esc(pages) : 'Not recorded'}${book.page_count_verified ? ' · verified' : ' · not verified'}${book.printed_pagination_verified ? ' · checked against print' : ''}</strong></div><div><span>Cover</span><strong>${book.cover_verified ? (book.cover_uploaded_by_user ? 'Your photo · verified' : 'Verified') : 'Needs confirmation'}</strong></div></div><div class="copy-actions">${book.exact_copy_verified ? '' : `<button class="btn btn-primary" type="button" data-copy-verify>Verify this as my copy</button>`}${book.display_edition_id && !book.printed_pagination_verified ? '<button class="btn" type="button" data-page-count>Check printed pagination</button>' : ''}<button class="btn" type="button" data-copy-photo>${book.cover_verified ? 'Replace cover photo' : 'Upload cover photo'}</button></div><p class="copy-help">For owned books, ISBN identifies the copy. Page count and cover are tracked separately so a bad catalogue record cannot silently corrupt reading progress.</p></section>`;
}

function metadataRows(book) {
  const rows = [['ISBN', book.isbn13 || book.isbn10], ['Publisher', [book.publisher, book.imprint].filter(Boolean).join(' · ')], ['Edition', [book.edition_year, book.edition_format].filter(Boolean).join(' · ')], ['Edition statement', book.edition_statement], ['Printing / impression', book.printing_impression], ['Original publication', book.original_publication_year], ['Language', formatMetadataLanguage(book.language)], ['Publication place', formatPublicationPlace(book.country)], ['Series', book.series ? `${book.series}${book.series_order ? ` #${book.series_order}` : ''}` : null], ['Signed', book.signed === true ? 'Yes' : book.signed === false ? 'No' : null], ['Condition', book.condition]].filter(([, value]) => value !== null && value !== undefined && String(value).trim());
  return rows.map(([key, value]) => `<div class="metadata-row"><span>${esc(key)}</span><strong>${esc(value)}</strong></div>`).join('');
}

function technicalMetadataRows(book) {
  const editionSources = { edition_browser_v7_ol: 'Open Library', edition_browser_v7_google: 'Google Books' };
  const source = Object.hasOwn(editionSources, book.edition_metadata_source) ? editionSources[book.edition_metadata_source] : book.edition_metadata_source;
  const rows = [['Dimensions', book.physical_dimensions], ['Metadata source', source], ['Printer code / number line', book.number_line]].filter(([, value]) => value !== null && value !== undefined && String(value).trim());
  return rows.map(([key, value]) => `<div class="metadata-row"><span>${esc(key)}</span><strong>${esc(value)}</strong></div>`).join('');
}

function metadata(detail) {
  const book = detail.book;
  return `<details class="metadata-accordion"><summary><span><strong>Book & edition details</strong><small>Library record, edition controls and technical source data</small></span><span class="accordion-plus">+</span></summary><div class="metadata-list"><div class="book-admin-entry"><div><span class="book-admin-entry-label">Library record</span><strong>Edit status, reading dates and edition data</strong></div><button class="btn" type="button" data-book-admin>Edit book settings</button>${book.overall_status !== 'Currently Reading' ? `<button class="btn" type="button" data-cover-picker="${book.id}">Edit cover</button>` : ''}</div><div class="metadata-row"><span>NFC book sticker</span><strong><button class="text-action" type="button" data-copy-nfc-book-id>Copy NFC book ID</button></strong></div><div class="edition-browser-entry"><div><span>Edition catalogue</span><strong>Browse and switch between known editions</strong></div><div class="isbn-actions"><button class="btn" type="button" data-book-scan>Scan ISBN</button><button class="btn" type="button" data-editions>Browse editions</button></div></div>${exactCopy(book)}${technicalMetadataRows(book)}<div class="metadata-row"><span>Data</span><strong><button class="text-action" data-refresh-metadata>Refresh book data</button></strong></div></div></details>`;
}

function visibleMetadata(book, external) {
  const readingPages = recordedReadingPageCount(book);
  const editionPages = positivePageCount(book.edition_page_count);
  const row = (label, value) => `<div class="metadata-row"><span>${label}</span><strong>${value}</strong></div>`;
  const editionRow = editionPages && editionPages !== readingPages
    ? row(external ? 'Edition pages' : book.page_count_verified ? 'Edition pages (verified)' : 'Edition pages (unverified)', editionPages.toLocaleString('en-GB'))
    : '';
  const rows = `${external ? '' : row('Reading pages', readingPages?.toLocaleString('en-GB') ?? 'Not recorded')}${editionRow}${metadataRows(book)}`;
  return rows ? `<section class="visible-metadata"><h2>Book details</h2><div class="visible-metadata-list">${rows}</div></section>` : '';
}

export function completionValues(book, activity) {
  const estimate = completionEstimate(book, activity);
  return estimate ? {
    date: fmtDate(estimate.finishDate),
    days: `${estimate.readingDays} ${estimate.readingDays === 1 ? 'day' : 'days'}`
  } : { date: 'Unavailable', days: 'Unavailable' };
}

function readingStats(book, sessions, activity) {
  const estimate = completionValues(book, activity);
  const estimates = book.overall_status === 'Currently Reading'
    ? `<div><small>Est. finish date</small><strong data-finish-date>${estimate.date}</strong></div><div><small>Est. reading days left</small><strong data-reading-days-left>${estimate.days}</strong></div>` : '';
  const time = bookReadingTime(sessions, book);
  const timeValue = seconds => sessions == null ? '—' : durationHms(seconds);
  const days = readingDayCount(book.started_at, book.completed_at);
  const perDay = pagesPerDay(book);
  const words = estimatedWordCount(book);
  const length = recordedReadingPageCount(book);
  const dateFinished = book.completed_at ? fmtDate(book.completed_at) : 'Not recorded';
  const value = (n, suffix = '') => n == null ? 'Not recorded' : `${Number.isInteger(n) ? n : n.toFixed(1)}${suffix}`;
  return `<section class="reading-stats"><h2>Reading stats</h2><div class="reading-stats-grid"><div><small>Started</small><strong>${fmtDate(book.started_at)}</strong></div><div><small>Finished</small><strong>${dateFinished}</strong></div><div><small>Days reading</small><strong>${days == null ? 'Not recorded' : days}</strong></div><div><small>Pages / day</small><strong>${value(perDay)}</strong></div><div><small>Time reading</small><strong>${timeValue(time.totalSeconds)}</strong></div><div><small>Time / day</small><strong>${timeValue(time.perDaySeconds)}</strong></div><div><small>Length</small><strong>${length ? `${length.toLocaleString('en-GB')} pages` : 'Not recorded'}</strong></div><div><small>Est. word count</small><strong>${words == null ? 'Not recorded' : `≈${words.toLocaleString('en-GB')} words`}</strong></div>${estimates}</div></section>`;
}

export function bookDetailView(state, { partial = false, now = new Date() } = {}) {
  const detail = state.detail;
  const book = detail.book;
  const goodreads = selectGoodreadsRating(detail.ratings);
  const recommendation = detail.recommendation;
  const external = detail.external;
  const tags = [book.primary_genre, book.edition_format].filter(Boolean);
  const synopsis = shortSynopsis(book.synopsis || 'Synopsis not available yet.');
  const chapter = confirmedSectionLabel(book, state.chapters);
  const review = book.review_notes || book.user_review || '';
  const classification = String(book.fiction_nonfiction || '').trim() || 'Book';
  const originalYear = Number(book.original_publication_year);
  const fictionNonfictionLabel = Number.isInteger(originalYear) && originalYear > 0 ? `${classification} • ${originalYear}` : classification;
  const availability = releaseInfo(book, now).upcoming ? ''
    : ORDERED_STATUSES.includes(book.ownership_status) ? book.available_on ? `Expected ${fmtDate(book.available_on)}` : 'Arrival date unknown'
    : ['Owned', 'Borrowed'].includes(book.ownership_status) ? 'Available to read' : external ? 'No copy recorded' : '';
  const findCopy = `<a class="btn" href="${esc(findBookUrl(book))}" target="_blank" rel="noopener noreferrer">Find a copy ↗</a>`;
  const acquisition = `<div class="detail-actions recommendation-actions"><button class="btn btn-primary" type="button" data-recommend-wishlist>Add to Wishlist</button>${findCopy}</div>`;
  const synopsisSection = `<section class="book-synopsis"><h2>Synopsis</h2><p><span class="synopsis-text">${esc(synopsis.short)}</span>${synopsis.truncated ? ` <button class="read-more" type="button" data-synopsis data-short="${esc(synopsis.short)}" data-full="${esc(synopsis.full)}">Read more</button>` : ''}</p></section>`;
  const activity = !external && book.overall_status === 'Currently Reading' ? progressSection(book, chapter) : bookActivity(book, now);
  const reviewSection = !external && !partial && review ? `<section class="review-panel"><p class="eyebrow">Your review</p><p>${esc(review)}</p><button class="text-action" type="button" data-review="${esc(book.id)}">Edit rating & review</button></section>` : '';
  const personal = external || partial ? '' : `${quotesSection(detail)}${book.overall_status !== 'Currently Reading' ? actions(book) : ''}${detail.finalReview ? `<section class="review-panel"><p class="eyebrow">Final review summary</p><p>${esc(detail.finalReview)}</p></section>` : ''}${hasReadingStats(book, detail.readingTimeSessions, state.readingActivity) ? readingStats(book, detail.readingTimeSessions, state.readingActivity) : ''}`;
  const content = `<button class="back-btn" data-back><svg viewBox="0 0 24 24" aria-hidden="true"><path d="m14.5 5-7 7 7 7M8 12h9"/></svg><span>${uiCopyHtml('book.back')}</span></button>
    <section class="detail-header" data-book-id="${esc(book.id)}" data-library-detail="${partial ? 'partial' : 'ready'}">${cover(book, now)}
    <div class="detail-copy detail-copy-v4"><p class="eyebrow">${esc(fictionNonfictionLabel)}</p><h1>${esc(book.title)}</h1><div class="hero-author">${esc(book.authors || 'Unknown author')}</div>
    <div class="meta"><span class="status-group">${external ? statusPill('Not in Library') : bookStatusPills(book)}</span>${tags.map(tag => `<span class="badge">${esc(tag)}</span>`).join('')}${availability && (external || recommendation) ? `<span class="badge">${esc(availability)}</span>` : ''}</div>
    ${activity}<div class="rating-strip rating-primary-row">${goodreads ? ratingCard(goodreads) : partial ? '<div class="rating-card" role="status">Loading ratings…</div>' : goodreadsUnavailableCard()}${recommendation || external ? compatibilityCard(recommendation) : ''}${external ? '' : userRatingCard(book)}</div>
    ${external ? acquisition : `${startReadingAction(book)}${recommendation && book.ownership_status === 'Not Owned' ? `<div class="detail-actions recommendation-actions">${findCopy}</div>` : ''}${librarianNoteMarkup(book, detail.latestReadingNote)}`}
    ${!partial || book.synopsis ? synopsisSection : ''}${partial ? '<p role="status" class="collection-state" data-book-supplement-status>Loading more book information…</p>' : ''}${recommendationPanel(recommendation)}${readingOrder(detail)}${awardsSection(detail.accolades)}${personal}${journeysSection(detail.journeys, state.books)}${partial ? '' : visibleMetadata(book, external)}${reviewSection}${external || partial ? '' : `${metadata(detail)}${relatedBooksMarkup(book,state)}`}</div></section>`;
  const labelled = content
    .replace('>Synopsis<', `>${uiCopyHtml('book.synopsis')}<`)
    .replace('>Your review<', `>${uiCopyHtml('book.yourReview')}<`);
  const active = ['home','wishlist','profile'].includes(state.route.returnTo) ? state.route.returnTo : 'library';
  return chrome(labelled, active, { route: 'book', title: book.title, book });
}

function recommendationPanel(recommendation) {
  if (!recommendation?.why_recommended && !recommendation?.potential_frustrations) return '';
  return `<section class="recommendation-panel">
    ${recommendation.why_recommended ? `<h2>Why you might like it</h2><p>${esc(recommendation.why_recommended)}</p>` : ''}
    ${recommendation.potential_frustrations ? `<h3>Potential frustrations</h3><p>${esc(recommendation.potential_frustrations)}</p>` : ''}
    ${recommendation.current_relevance_reason && recommendation.current_relevance_score != null ? `<h3>Why now · ${Number(recommendation.current_relevance_score).toFixed(1)}/10 relevance</h3><p>${esc(recommendation.current_relevance_reason)}</p>` : ''}
    ${recommendation.outcome ? `<span class="badge">Prediction · ${esc(recommendation.outcome)}</span>` : ''}
  </section>`;
}

function readingOrder(detail) {
  const warnings = (detail.readingOrder || []).filter(item => item.level !== 'flexible' && !item.completed && !item.overridden);
  return warnings.length ? `<section class="book-journey-context"><h2>Reading order</h2>${warnings.map(item => `<aside class="journey-order-warning"><strong>${esc(item.prerequisite_title)} first · ${esc(item.level.replaceAll('_', ' '))}</strong><p>${esc(item.reason)}</p></aside>`).join('')}</section>` : '';
}

function journeysSection(journeys = [], books = []) {
  if (!journeys.length) return '';
  const library = new Map(books.map(book => [book.id, book]));
  const memberships = journeys.map(journey => {
    const label = journey.association === 'awaiting_approval' ? 'Awaiting approval' : journey.state === 'paused' ? 'Paused journey' : '';
    const cards = (journey.upcoming || []).filter(book => book.book_id || book.work_key).map(book => {
      const id = workRouteId({ book_id: book.book_id, key: book.work_key });
      const libraryBook = library.get(id);
      return bookShelfCard({ ...book, ...libraryBook, id }, `#/book/${encodeURIComponent(id)}`, libraryBook);
    }).join('');
    return `<article class="book-journey">
      <h3><a href="#/journey/${encodeURIComponent(journey.id)}">${esc(journey.title)}</a></h3>
      ${journey.progress ? journeyProgress(journey) : ''}
      ${label ? `<p class="journey-label">${label}</p>` : ''}
      ${cards ? `<div class="shelf" role="region" aria-label="Upcoming books in ${esc(journey.title)}">${cards}</div>` : ''}
    </article>`;
  }).join('');
  return `<section class="book-journeys" aria-labelledby="book-journeys-heading"><h2 id="book-journeys-heading">Journeys</h2>${memberships}</section>`;
}
