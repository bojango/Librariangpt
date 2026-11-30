import { canQueueBook } from '../features/up-next.js';
import { chrome } from '../ui/chrome.js';
import { cover, esc, fmtDate, statusPill } from '../ui/format.js';

const href = id => `#/journey/${encodeURIComponent(id)}`;
const stateLabel = { proposed: 'For review', paused: 'Paused', archived: 'Archived' };
const readingLabel = { completed: 'Completed', current: 'Currently reading', paused: 'Reading paused', stopped: 'Did not finish', upcoming: 'Upcoming' };

function progress(path) {
  const {read,total} = path.progress;
  return `<div class="journey-progress"><span>${read} of ${total} read</span><progress class="collection-progress" value="${read}" max="${total || 1}" aria-label="${esc(path.title)} reading progress"></progress></div>`;
}

function pathCard(path) {
  const label = stateLabel[path.state] || (path.pending_id ? 'Changes to review' : '');
  return `<article class="journey-card"><div><h3><a href="${href(path.id)}">${esc(path.title)}</a></h3><p>${esc(path.description)}</p></div>${label ? `<span class="journey-label">${esc(label)}</span>` : ''}${path.state !== 'proposed' && path.progress.total ? progress(path) : ''}</article>`;
}

export function thematicPathsSection(data) {
  if (!data?.thematicPaths && !data?.thematicPathsError) return '';
  const paths = data.thematicPaths || [];
  const open = paths.filter(path => path.state !== 'archived');
  const archived = paths.filter(path => path.state === 'archived');
  return `<section class="thematic-paths" aria-labelledby="thematic-paths-title"><h2 id="thematic-paths-title">Thematic reading paths</h2>${data.thematicPathsError ? '<p role="status">Your journeys could not be loaded. <button class="text-action" data-collections-retry>Try again</button></p>' : open.length ? open.map(pathCard).join('') : '<p>Journeys curated by the Librarian will appear here for your review.</p>'}${archived.length ? `<details><summary>Archived journeys (${archived.length})</summary>${archived.map(pathCard).join('')}</details>` : ''}</section>`;
}

export function homeJourneyLink(paths = []) {
  const active = (paths || []).filter(path => path.state === 'accepted');
  if (!active.length) return '';
  return `<p class="home-journey-link"><a href="${active.length === 1 ? href(active[0].id) : '#/collections'}">${active.length === 1 ? esc(active[0].title) : `${active.length} active reading journeys`} <span aria-hidden="true">→</span></a></p>`;
}

function journeyBook(entry, state, {editable = false, first = false, last = false, actions = true} = {}) {
  const {book} = entry;
  if (!book) return '<li class="journey-missing">This book is unavailable. Ask the Librarian to review its records.</li>';
  const libraryBook = state.books.find(item => item.id === book.book_id);
  const inQueue = state.upNext.some(item => item.id === book.book_id);
  const skipped = entry.selection === 'skipped' && !book.completed;
  const ownership = book.ownership_status || 'Not in Library';
  const availability = book.publication_state === 'forthcoming' ? 'Forthcoming'
    : ownership === 'On Order' ? book.available_on ? `Expected ${fmtDate(book.available_on)}` : 'Arrival date unknown'
    : ['Owned','Borrowed'].includes(ownership) ? 'Available to read' : '';
  const title = libraryBook ? `<a href="#/book/${encodeURIComponent(book.book_id)}" data-open-book="${esc(book.book_id)}">${esc(book.title)}</a>` : esc(book.title);
  const key = book.book_id || book.work_key;
  const controls = editable ? `<div class="path-edit-controls"><button type="button" class="text-action" data-journey-entry="${esc(entry.id)}" data-journey-direction="-1" ${first ? 'disabled' : ''} aria-label="Move ${esc(book.title)} earlier">↑ Earlier</button><button type="button" class="text-action" data-journey-entry="${esc(entry.id)}" data-journey-direction="1" ${last ? 'disabled' : ''} aria-label="Move ${esc(book.title)} later">↓ Later</button>${book.completed ? '' : `<button type="button" class="text-action" data-journey-entry="${esc(entry.id)}" data-journey-skip="${!skipped}" aria-label="${skipped ? 'Restore' : 'Skip'} ${esc(book.title)}">${skipped ? 'Restore' : 'Skip'}</button>`}</div>` : '';
  const bookAction = !actions || skipped || book.completed || book.reading_state === 'current' ? ''
    : !book.overall_status ? `<button class="text-action" type="button" data-journey-wishlist="${esc(key)}" aria-label="Add ${esc(book.title)} to Wishlist">Add to Wishlist</button>`
    : canQueueBook(book) ? inQueue ? '<span class="muted">In Up Next</span>' : `<button class="text-action" type="button" data-journey-queue="${esc(book.book_id)}" aria-label="Add ${esc(book.title)} to Up Next">Add to Up Next</button>` : '';

  const lifecycle = skipped && book.reading_state === 'upcoming' ? 'Skipped' : readingLabel[book.reading_state] || 'Upcoming';
  return `<li class="collection-book${skipped ? ' is-skipped' : ''}"><div class="collection-book-cover">${cover({...book,id:key})}</div><div class="collection-book-copy"><h3>${title}</h3><p class="collection-author">${esc([book.authors,book.fiction_nonfiction].filter(Boolean).join(' · '))}</p><div class="collection-statuses"><span class="status-pill">${lifecycle}</span>${skipped && lifecycle !== 'Skipped' ? statusPill('Skipped') : ''}${book.completed && book.reading_state !== 'completed' ? statusPill('Previously completed') : ''}${statusPill(ownership)}${book.overall_status === 'Wishlist' && ownership !== 'On Order' ? statusPill('Wishlist') : ''}${availability ? `<span class="journey-availability">${esc(availability)}</span>` : ''}</div><p class="journey-book-reason">${esc(entry.reasoning)}</p>${bookAction}${controls}</div></li>`;
}

function proposalReview(path,state) {
  const proposal = path.proposal;
  if (!proposal) return '';
  const initial = path.state === 'proposed';
  const changes = proposal.updates?.length;
  const heading = initial ? 'Proposed journey' : changes ? 'Proposed changes' : 'Proposed additions';
  const action = initial ? 'Accept journey' : changes ? 'Accept changes' : 'Accept additions';
  const entries = proposal.entries.length ? `<ol class="collection-book-list">${proposal.entries.map(entry => journeyBook(entry,state)).join('')}</ol>` : '';
  const updates = changes ? `<ul class="journey-reason-updates">${proposal.updates.map(update=>`<li><h3>${esc(update.book?.title)}</h3><p><strong>Current reason</strong> ${esc(update.previous_reasoning)}</p><p><strong>Proposed reason</strong> ${esc(update.reasoning)}</p></li>`).join('')}</ul>` : '';
  return `<section class="journey-review" aria-labelledby="journey-review-title"><h2 id="journey-review-title">${heading}</h2>${proposal.reason === path.origin_reason ? '' : `<p>${esc(proposal.reason)}</p>`}${entries}${updates}<div class="path-actions"><button class="btn btn-primary" data-journey-decision="accept">${action}</button><button class="btn btn-quiet" data-journey-decision="decline">Decline</button></div></section>`;
}

export function thematicPathView(state, path, {loading = false, error = false} = {}) {
  const back = '<a class="back-btn" href="#/collections">← Collections</a>';
  const shell = content => chrome(`<div class="collection-detail journey-detail">${back}${content}</div>`, 'library', {route:'collection',title:path?.title || 'Thematic reading path'});
  if (!path) return shell(`<p class="collection-state" role="status">${loading ? 'Loading your reading path…' : error ? 'The reading path could not be loaded.' : 'Reading path unavailable.'}</p>${error ? '<button class="btn" data-journey-retry>Try again</button>' : ''}`);

  const editable = ['accepted','paused'].includes(path.state);
  const edit = editable ? `<details class="journey-editor" data-journey-edit><summary>Edit journey</summary><form data-journey-form><label>Title<input class="input" name="title" value="${esc(path.title)}" maxlength="100" required></label><label>Description<textarea class="input" name="description" maxlength="800" rows="3" required>${esc(path.description)}</textarea></label><button class="btn" type="submit">Save details</button></form></details>` : '';
  const management = path.state === 'archived' ? '' : `<div class="path-actions">${editable ? `<button class="btn btn-quiet" data-journey-decision="${path.state === 'paused' ? 'resume' : 'pause'}">${path.state === 'paused' ? 'Resume journey' : 'Pause journey'}</button>` : ''}<button class="btn btn-quiet" data-journey-decision="archive">Archive</button></div>`;
  return shell(`<header class="collection-heading"><p class="eyebrow">Librarian journey${stateLabel[path.state] ? ` · ${stateLabel[path.state]}` : ''}</p><h1 tabindex="-1">${esc(path.title)}</h1><p>${esc(path.description)}</p><div class="journey-origin"><h2>Why the Librarian created it</h2><p>${esc(path.origin_reason)}</p></div>${path.progress.total ? progress(path) : ''}</header>${edit}${path.entries.length ? `<section><h2>Reading order</h2><ol class="collection-book-list">${path.entries.map((entry,index) => journeyBook(entry,state,{editable,first:index===0,last:index===path.entries.length-1,actions:path.state!=='archived'})).join('')}</ol></section>` : ''}${proposalReview(path,state)}${management}`);
}
