import { chrome } from '../ui/chrome.js';
import { ORDERED_STATUSES, wishlistBook } from '../utils/book-status.js';
import { homeJourney } from './thematic-paths.js';
import { readingActivitySection } from './reading-activity.js';
import { cover, esc, progressPct, progressText, readingAgeText } from '../ui/format.js';
import { currentTitlePresentation } from '../utils/text.js';
import { uiCopyHtml } from '../ui/copy.js';
import { upNextMetadata, upNextReason, upNextSource } from '../features/up-next-metadata.js';
import { currentlyReadingBooks } from '../utils/currently-reading.js';
import { rankRecommendations, recommendationAssessment, recommendationAssessmentMeta } from '../features/recommendation-presentation.js';
import { confirmedSectionLabel } from '../features/chapter-map.js';

export { currentlyReadingBooks } from '../utils/currently-reading.js';

export const VISIBLE_UP_NEXT_COUNT = 5;

export function homeRecommendations(items) {
  const picks = [];
  const recommendationIds = new Set();
  const bookIds = new Set();
  const append = item => {
    const recommendationId = item.recommendation_id == null ? '' : String(item.recommendation_id);
    const bookId = item.book_id ?? item.id;
    const normalisedBookId = bookId == null ? '' : String(bookId);
    if ((recommendationId && recommendationIds.has(recommendationId)) || (normalisedBookId && bookIds.has(normalisedBookId))) return;
    if (recommendationId) recommendationIds.add(recommendationId);
    if (normalisedBookId) bookIds.add(normalisedBookId);
    picks.push(item);
  };
  rankRecommendations(items, { featuredFirst: true }).forEach(append);
  return picks.slice(0, 5);
}

export function horizontalBookCard(book, { context, note = '', now } = {}) {
  return `<article class="book-card" data-open-book="${book.id}" tabindex="0" role="button" aria-label="Open ${esc(book.title)}">${cover(book, '', { context, now })}<div class="book-title">${esc(book.title)}</div><div class="book-author">${esc(book.authors || 'Unknown author')}</div>${note ? `<div class="shelf-book-date">${esc(note)}</div>` : ''}</article>`;
}

function shelf(title, books, route = '', context = 'mixed') {
  return `<section class="section"><div class="section-header"><h2>${esc(title)}</h2>${route ? `<button data-route="${route}">View all</button>` : ''}</div>${books.length ? `<div class="shelf">${books.map(book => horizontalBookCard(book, { context })).join('')}</div>` : '<div class="empty-shelf">Nothing here yet.</div>'}</section>`;
}

function currentCard(book, state, index) {
  const pct = progressPct(book);
  const chapter = confirmedSectionLabel(book, state.chapters);
  const title = currentTitlePresentation(book.title);
  const readingAge = readingAgeText(book.started_at);
  return `<section class="hero current-reading-card-v36" data-current-card="${book.id}" data-open-book="${book.id}">${cover(book, '', { eager: index === 0, high: index === 0, context: 'reading' })}<div class="hero-copy"><div class="current-reading-top"><p class="eyebrow current-reading-label">${uiCopyHtml('home.currentlyReading')}</p><h1${title.className ? ` class="${title.className}" data-title-variant="${title.className.replace('current-title-', '').replace('-v37', '')}" style="${title.style}"` : ''}>${esc(book.title)}</h1><div class="hero-author"><span>${esc(book.authors || '')}</span>${readingAge ? `<small class="current-reading-age"><svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.25" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M1.5 3.25h4A2.5 2.5 0 0 1 8 5.75v7a2.5 2.5 0 0 0-2.5-2.5h-4z"/><path d="M14.5 3.25h-4A2.5 2.5 0 0 0 8 5.75v7a2.5 2.5 0 0 1 2.5-2.5h4z"/></svg>${esc(readingAge)}</small>` : ''}</div></div><div class="current-reading-bottom"><div class="progress-block"><div class="progress-meta"><span>${esc(progressText(book))}</span><span>${book.total_pages ? `${Math.round(pct)}%` : ''}</span></div>${chapter ? `<div class="chapter-progress-line">${esc(chapter)}</div>` : ''}<div class="progress-track"><div class="progress-fill" data-progress-book="${book.id}" data-progress-value="${pct}" style="--progress:${pct}%"></div></div></div><div class="hero-actions"><button class="btn btn-primary" data-progress="${book.id}">${uiCopyHtml('home.updateProgress')}</button><button class="btn" data-open-book="${book.id}">${uiCopyHtml('home.openBook')}</button></div></div></div></section>`;
}

function currentReading(state) {
  const books = currentlyReadingBooks(state.books);
  if (!books.length) return `<section class="hero empty-reading-hero"><div class="hero-copy"><p class="eyebrow">Reading terminal</p><h1>Nothing currently open.</h1><div class="hero-author">Your owned-unread shelf is sitting there, judging with remarkable restraint.</div><div class="hero-actions"><button class="btn btn-primary" data-route="library">Browse library</button></div></div></section>`;
  const cards = books.map((book, index) => currentCard(book, state, index)).join('');
  return `<div class="current-reading-carousel-v36" data-carousel><div class="current-reading-track-v36" aria-label="Currently reading books">${cards}</div><div class="current-reading-dots-v36"><div class="current-reading-dot-rail-v36">${books.map((book, index) => `<button class="current-reading-dot-v36" data-carousel-dot="${index}" aria-label="Show ${esc(book.title)}"></button>`).join('')}<span class="current-reading-indicator-v36" aria-hidden="true"></span></div></div></div>`;
}

function upNextCard(item, libraryBook) {
  return `<article class="upnext-card" data-upnext-id="${item.queue_id || item.id}" tabindex="0" role="button">${cover(item, 'upnext-cover', { context: 'upNext', libraryBook })}<div class="upnext-copy"><div class="upnext-card-top"><span class="upnext-position">${item.position}</span><p class="upnext-source ${item.locked || item.source === 'Manual' ? 'manual' : 'ai'}">${upNextSource(item)}</p></div><h3>${esc(item.title)}</h3><p class="upnext-author">${esc(item.authors || 'Unknown author')}</p>${upNextMetadata(item, { libraryBook })}<p class="upnext-reason">${esc(upNextReason(item))}</p></div></article>`;
}

export function upNextShelf(queue, status = 'ready', books = []) {
  if (status == null) return '<div class="empty-shelf" role="status" data-initial-pending>Loading Up Next…</div>';
  if (status === 'unavailable') return '<div class="empty-shelf" role="status">Up Next is temporarily unavailable.</div>';
  const visible = queue.slice(0, VISIBLE_UP_NEXT_COUNT);
  return visible.length ? `<div class="upnext-row">${visible.map(item => upNextCard(item, books.find(book => book.id === item.id))).join('')}</div>` : `<div class="empty-shelf">${status === 'cached' ? 'The saved queue is empty.' : 'Nothing queued yet.'}</div>`;
}

function upNext(state) {
  return `<section class="section up-next-section" id="up-next-section"><div class="section-header"><h2>${uiCopyHtml('home.upNext')}</h2><button class="upnext-manage" data-manage-upnext type="button">${uiCopyHtml('home.manage')}</button></div>${upNextShelf(state.upNext, state.queueStatus, state.books)}</section>`;
}

function recommendationCard(item, libraryBook) {
  const assessment = recommendationAssessment(item);
  const fit = assessment.compatibility
    ? `<span class="recommended-badge">${item.assessment_id ? 'Long-term fit ' : ''}${assessment.compatibility}${item.assessment_id ? '/10' : ''}</span>` : '';
  const timely = assessment.relevance ? `<span class="recommended-badge recommendation-timely">Now ${assessment.relevance}/10</span>` : '';
  const badges = fit || timely ? `<div class="recommended-card-top">${fit}${timely}</div>` : '';
  const reason = assessment.whyNow || assessment.why;
  return `<a class="recommended-card ${item.recommendation_strength === 'Wildcard' ? 'is-wildcard' : ''}" href="#/book/${encodeURIComponent(item.id)}" data-open-book="${esc(item.id)}" aria-label="Open recommendation for ${esc(item.title)}">${cover({ ...item, ...libraryBook }, 'recommended-cover', { libraryBook })}<div class="recommended-copy">${badges}<h3>${esc(item.title)}</h3><p class="recommended-author">${esc(item.authors || 'Unknown author')}</p>${reason ? `<p class="recommended-reason">${esc(reason)}</p>` : ''}${recommendationAssessmentMeta(assessment)}</div></a>`;
}

export function homeRecommendationsSection(state) {
  const picks = homeRecommendations(state.aiRecommendations);
  const library = new Map((state.books || []).map(book => [book.id, book]));
  const status = state.recommendationsStatus;
  const empty = status === 'unavailable' ? 'Recommendations are temporarily unavailable.'
    : status === 'cached' ? 'No recommendations in the saved library.'
    : status === 'ready' || status === undefined ? 'No active recommendations right now.' : 'Loading recommendations…';
  return `<section class="section ai-recommended-section" id="ai-recommended-section"><div class="section-header"><h2>${uiCopyHtml('home.recommended')}</h2><button class="recommended-more" data-route="recommendations" type="button" ${state.aiRecommendations.length ? '' : 'disabled'}>${uiCopyHtml('home.seeMore')}</button></div>${picks.length ? `<div class="recommended-row">${picks.map(item => recommendationCard(item, library.get(item.book_id ?? item.id))).join('')}</div>` : `<div class="empty-shelf" role="status" ${status === null ? 'data-initial-pending' : ''}>${empty}</div>`}</section>`;
}

export function homeView(state) {
  const unread = state.books.filter(book => book.overall_status === 'Owned - Unread').slice(0, 12);
  const onOrder = state.books.filter(book => ORDERED_STATUSES.includes(book.ownership_status)).slice(0, 12);
  const wishlist = state.books.filter(book => wishlistBook(book) && !ORDERED_STATUSES.includes(book.ownership_status)).slice(0, 12);
  const recent = state.books.filter(book => book.overall_status === 'Read').sort((a, b) => new Date(b.completed_at || 0) - new Date(a.completed_at || 0)).slice(0, 12);
  return chrome(`${currentReading(state)}${upNext(state)}${homeJourney(state.collectionData?.thematicPaths, state.books)}${homeRecommendationsSection(state)}${onOrder.length ? shelf('On order', onOrder) : ''}${shelf('Owned & unread', unread, 'library', 'owned')}${shelf('Wishlist', wishlist, 'wishlist', 'wishlist')}${shelf('Recently finished', recent, 'library', 'history')}${readingActivitySection(state.readingActivity)}<p class="library-sync-status" role="status" data-library-sync ${state.librarySync ? '' : 'hidden'}>${esc(state.librarySync || '')}</p>`, 'home');
}
