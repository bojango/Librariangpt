import { canQueueBook } from '../features/up-next.js';
import { workRouteId } from '../features/collections.js';
import { chrome } from '../ui/chrome.js';
import { collectionStatusLabel, cover, esc, findBookUrl, fmtDate, statusPill } from '../ui/format.js';

const href = id => `#/journey/${encodeURIComponent(id)}`;
const stateLabel = { proposed: 'For review', paused: 'Paused', archived: 'Archived' };
const readingLabel = { completed: 'Completed', current: 'Currently reading', paused: 'Reading paused', stopped: 'Did not finish', upcoming: 'Upcoming' };
const orderLabel = { essential: 'Essential', strongly_advised: 'Strongly advised', beneficial: 'Beneficial' };
const pendingLabel = count => `${count} ${count === 1 ? 'addition' : 'additions'} to review`;

export function journeyProgress(path) {
  const {read,total} = path.progress;
  return `<div class="journey-progress"><span>${read} of ${total} read</span><progress class="collection-progress" value="${read}" max="${total || 1}" aria-label="${esc(path.title)} reading progress"></progress></div>`;
}

function pathCard(path) {
  const label = path.pending_addition_count ? pendingLabel(path.pending_addition_count)
    : stateLabel[path.state] || (path.current_focus ? 'Current focus' : path.pending_id ? 'Changes to review' : 'Open');
  return `<article class="journey-card"><div><h3><a href="${href(path.id)}">${esc(path.title)}</a></h3><p>${esc(path.description)}</p></div>${label ? `<span class="journey-label">${esc(label)}</span>` : ''}${path.state !== 'proposed' && path.progress.total ? journeyProgress(path) : ''}</article>`;
}

export function thematicPathsSection(data) {
  if (!data?.thematicPaths && !data?.thematicPathsError) return '';
  const paths = data.thematicPaths || [];
  const open = paths.filter(path => path.state !== 'archived');
  const archived = paths.filter(path => path.state === 'archived');
  return `<section class="thematic-paths" aria-labelledby="thematic-paths-title"><h2 id="thematic-paths-title">Thematic reading paths</h2>${data.thematicPathsError ? '<p role="status">Your journeys could not be loaded. <button class="text-action" data-collections-retry>Try again</button></p>' : open.length ? open.map(pathCard).join('') : '<p>Journeys curated by the Librarian will appear here for your review.</p>'}${archived.length ? `<details><summary>Archived journeys (${archived.length})</summary>${archived.map(pathCard).join('')}</details>` : ''}</section>`;
}

export function homeJourney(paths = [], library = []) {
  const active = (paths || []).filter(path => path.state === 'accepted');
  if (!active.length) return '';
  const path = active.find(item => item.timeline) || active[0];
  const pending = path.pending_addition_count ? `<a class="journey-pending-link" href="${href(path.id)}">${pendingLabel(path.pending_addition_count)}</a>`
    : path.pending_id ? `<a class="journey-pending-link" href="${href(path.id)}">Changes to review</a>` : '';
  if (!path.timeline?.entries.length) {
    return `<p class="home-journey-link"><a href="${href(path.id)}">${esc(path.title)} <span aria-hidden="true">→</span></a> ${pending}</p>`;
  }
  const { entries, order_warnings: warnings, outside_current: outside } = path.timeline;
  const focal = entries.find(item => item.book.reading_state === 'current')
    || entries.find(item => !item.book.completed);
  const cards = entries.map(entry => {
    const {book} = entry;
    const live = library.find(item => item.id === book.book_id);
    const isFocal = entry.id === focal?.id;
    const isCurrent = book.reading_state === 'current';
    const past = book.completed && !isCurrent;
    const page = live?.current_page ?? book.current_page;
    const total = live?.total_pages ?? book.total_pages;
    const warning = (warnings || []).find(item => item.dependent_id === book.book_id);
    const link = live ? `#/book/${encodeURIComponent(book.book_id)}` : href(path.id);
    const ownership = journeyOwnership(book);
    const role = past ? 'Completed' : isCurrent ? 'Currently reading' : isFocal ? 'Next in journey' : ownership;
    return `<li class="journey-stop${past ? ' is-completed' : ''}${isFocal ? ' is-focal' : ''}"${isFocal ? ` data-timeline-focal="${esc(entry.id)}"` : ''}>
      <div class="journey-stop-art"><a href="${link}" tabindex="-1" aria-hidden="true"${live ? ` data-open-book="${esc(book.book_id)}"` : ''}>${cover({ ...book, ...live, id: book.book_id || book.work_key }, '', { libraryBook: live })}</a></div>
      <div class="journey-stop-rail" aria-hidden="true"><span>${past ? '✓' : isFocal ? '●' : '›'}</span></div>
      <div class="journey-stop-copy"><span class="journey-stop-state">${esc(role)}</span><a href="${link}"${live ? ` data-open-book="${esc(book.book_id)}"` : ''}>${esc(book.title)}</a>
      ${isFocal ? `<span>${esc(book.authors)}</span>` : ''}
      ${isFocal && !isCurrent ? `<span>${esc(ownership)}</span>` : ''}
      ${!past && !isCurrent && book.publication_state === 'forthcoming' ? '<span>Forthcoming</span>' : ''}
      ${isCurrent && total ? `<span>${Number(page || 0)} of ${Number(total)} pages</span><progress value="${Number(page || 0)}" max="${Number(total)}" aria-label="Reading progress"></progress>` : ''}
      ${past && book.personal_rating != null ? `<span>Your rating ${esc(book.personal_rating)}/5</span>` : ''}
      ${!past && !isCurrent ? `<span>${compatibilityLabel(book)}</span>` : ''}
      ${!past && !isCurrent && book.discovered ? '<span class="journey-new">Librarian discovery</span>' : ''}
      ${warning ? `<span class="journey-stop-warning">${esc(orderLabel[warning.level])} reading order</span>` : ''}</div>
    </li>`;
  }).join('');
  return `<section class="home-journey" aria-labelledby="home-journey-title">
    <header class="home-journey-head"><div><h2 id="home-journey-title">Reading Journey</h2><p>${esc(path.title)}</p></div>
    <a class="home-journey-link" href="${href(path.id)}">View journey <span aria-hidden="true">→</span></a></header>
    <div class="home-journey-meta">${journeyProgress(path)}${pending}${outside ? '<span>You’re currently reading outside this journey.</span>' : ''}</div>
    <div class="journey-film" tabindex="0" data-journey-timeline="${esc(path.id)}" role="region" aria-label="Browse reading journey"><ol>${cards}</ol></div>
  </section>`;
}

function journeyOwnership(book) {
  return book.ownership_status || book.overall_status ? collectionStatusLabel(book) : 'Not in Library';
}

function compatibilityLabel(book) {
  return book.compatibility == null ? 'Assessment pending' : `${esc(book.compatibility)}/10 compatibility`;
}

function bookLink(book) {
  if (!book.book_id && !book.work_key) return '';
  const id = workRouteId({ book_id: book.book_id, key: book.work_key });
  return `href="#/book/${encodeURIComponent(id)}" data-open-book="${esc(id)}"`;
}

function journeyBook(entry, state, {editable = false, first = false, last = false, actions = true, warnings = []} = {}) {
  const {book} = entry;
  if (!book) return '<li class="journey-missing">This book is unavailable. Ask the Librarian to review its records.</li>';
  const libraryBook = state.books.find(item => item.id === book.book_id);
  const inQueue = state.upNext.some(item => item.id === book.book_id);
  const skipped = entry.selection === 'skipped' && !book.completed;
  const ownership = journeyOwnership(book);
  const availability = book.publication_state === 'forthcoming' ? 'Forthcoming'
    : ['On Order', 'Pre-ordered'].includes(ownership) ? book.available_on ? `Expected ${fmtDate(book.available_on)}` : 'Arrival date unknown'
    : ['Owned','Borrowed'].includes(ownership) ? 'Available to read' : '';
  const link = bookLink(book);
  const title = link ? `<a ${link}>${esc(book.title)}</a>` : esc(book.title);
  const key = book.book_id || book.work_key;
  const controls = editable && !book.completed && book.reading_state === 'upcoming' ? `<div class="path-edit-controls">
    ${skipped ? '' : `<button type="button" class="text-action" data-journey-entry="${esc(entry.id)}" data-journey-direction="-1" ${first ? 'disabled' : ''} aria-label="Move ${esc(book.title)} earlier">↑ Earlier</button>
    <button type="button" class="text-action" data-journey-entry="${esc(entry.id)}" data-journey-direction="1" ${last ? 'disabled' : ''} aria-label="Move ${esc(book.title)} later">↓ Later</button>
    <button type="button" class="text-action" data-journey-entry="${esc(entry.id)}" data-journey-pin="${!entry.reader_pinned}" aria-label="${entry.reader_pinned ? 'Unpin' : 'Pin'} ${esc(book.title)}">${entry.reader_pinned ? 'Unpin' : 'Pin position'}</button>`}
    <button type="button" class="text-action" data-journey-entry="${esc(entry.id)}" data-journey-skip="${!skipped}" aria-label="${skipped ? 'Restore' : 'Skip'} ${esc(book.title)}">${skipped ? 'Restore' : 'Skip'}</button></div>` : '';
  const bookWarnings = warnings.filter(warning => warning.dependent_id === book.book_id);
  const order = bookWarnings.map(warning => `<aside class="journey-order-warning"><strong>${esc(orderLabel[warning.level])} · ${esc(warning.prerequisite_title)} first</strong><p>${esc(warning.reason)}</p>${editable ? `<button type="button" class="text-action" data-journey-override="${esc(warning.id)}">Acknowledge reading order</button>` : ''}</aside>`).join('');
  const bookAction = !actions || skipped || book.completed || book.reading_state === 'current' ? ''
    : !book.overall_status ? `<button class="text-action" type="button" data-journey-wishlist="${esc(key)}" aria-label="Add ${esc(book.title)} to Wishlist">Add to Wishlist</button>`
    : canQueueBook(book) && !bookWarnings.some(item => item.level === 'essential') ? inQueue ? '<span class="muted">In Up Next</span>' : `<button class="text-action" type="button" data-journey-queue="${esc(book.book_id)}" aria-label="Add ${esc(book.title)} to Up Next">Add to Up Next</button>` : '';
  const acquire = actions && !skipped && !book.completed && (!book.ownership_status || book.ownership_status === 'Not Owned')
    ? `<a class="text-action" href="${esc(findBookUrl(book))}" target="_blank" rel="noopener noreferrer">Find a copy ↗</a>` : '';
  const research = book.discovery ? `<details class="journey-research"><summary>Discovery assessment</summary>
    <dl>${[['Narrative','narrative'],['Compatibility','compatibility'],['Current appetite','appetite'],['Journey fit','journey_fit'],['Possible frustrations','potential_frustrations'],['Reading order','reading_order'],['Evidence quality','evidence_quality']].map(([label,key]) => `<dt>${label}</dt><dd>${esc(book.discovery[key])}</dd>`).join('')}</dl>
    <ul>${(book.discovery.sources || []).filter(source => /^https:\/\//i.test(source.url)).map(source => `<li><a href="${esc(source.url)}" target="_blank" rel="noopener noreferrer">${esc(source.fact)} ↗</a></li>`).join('')}</ul></details>` : '';

  const lifecycle = skipped && book.reading_state === 'upcoming' ? 'Skipped' : readingLabel[book.reading_state] || 'Upcoming';
  const compatibility = book.compatibility != null || (!book.completed && book.reading_state === 'upcoming')
    ? `<span class="journey-availability">${compatibilityLabel(book)}</span>` : '';
  const image = cover({...book,...libraryBook,id:key}, '', { libraryBook });
  return `<li class="collection-book${skipped ? ' is-skipped' : ''}"><div class="collection-book-cover">${link ? `<a ${link} tabindex="-1" aria-hidden="true">${image}</a>` : image}</div><div class="collection-book-copy"><h3>${title}</h3><p class="collection-author">${esc([book.authors,book.fiction_nonfiction].filter(Boolean).join(' · '))}</p><div class="collection-statuses"><span class="status-pill">${lifecycle}</span>${skipped && lifecycle !== 'Skipped' ? statusPill('Skipped') : ''}${book.completed && book.reading_state !== 'completed' ? statusPill('Previously completed') : ''}${statusPill(ownership)}${availability ? `<span class="journey-availability">${esc(availability)}</span>` : ''}${entry.reader_pinned ? '<span class="status-pill">Reader-pinned</span>' : ''}${book.discovered ? '<span class="status-pill">Librarian discovery</span>' : ''}${compatibility}</div><p class="journey-book-reason">${esc(entry.reasoning)}</p>${order}${research}<div class="path-edit-controls">${bookAction}${acquire}</div>${controls}</div></li>`;
}

function proposalReview(path,state) {
  const proposal = path.proposal;
  if (!proposal) return '';
  const initial = path.state === 'proposed';
  const changes = proposal.updates?.length;
  const heading = initial ? 'Proposed journey' : changes ? 'Proposed changes' : 'Proposed additions';
  const action = initial ? 'Accept journey' : changes ? 'Accept changes' : 'Accept additions';
  const entries = proposal.entries.length ? `<ol class="collection-book-list">${proposal.entries.map(entry => journeyBook(entry,state)).join('')}</ol>` : '';
  const updates = changes ? `<ul class="journey-reason-updates">${proposal.updates.map(update=>`<li><h3>${esc(update.book?.title)}</h3><p><strong>Current reason</strong> ${esc(update.previous_reasoning)}</p><p><strong>${update.skip ? 'Proposed skip' : 'Proposed reason'}</strong> ${esc(update.reasoning)}</p></li>`).join('')}</ul>` : '';
  return `<section class="journey-review" aria-labelledby="journey-review-title"><h2 id="journey-review-title">${heading}</h2>${proposal.reason === path.origin_reason ? '' : `<p>${esc(proposal.reason)}</p>`}${proposal.before_title ? `<p>Proposed position · Before <strong>${esc(proposal.before_title)}</strong></p>` : ''}${entries}${updates}<div class="path-actions"><button class="btn btn-primary" data-journey-decision="accept">${action}</button><button class="btn btn-quiet" data-journey-decision="decline">Decline</button></div></section>`;
}

function pendingAdditionReview(path, books) {
  const additions = path.pending_additions || [];
  if (!additions.length) return '';
  const rows = additions.map(({ id, book, reasoning, before_title: beforeTitle }) => {
    const bookTitle = book?.title || 'Unavailable book';
    const link = book ? bookLink(book) : '';
    const libraryBook = books.find(item => item.id === book?.book_id);
    const image = book ? cover({ ...book, id: book.book_id || book.work_key }, '', { libraryBook }) : '';
    const title = link ? `<a ${link}>${esc(bookTitle)}</a>` : esc(bookTitle);
    const controls = `<div class="path-actions"><button type="button" class="btn btn-primary" data-journey-addition="${esc(id)}" data-journey-addition-decision="accept" aria-label="Accept ${esc(bookTitle)}" ${path.state === 'paused' || !book ? 'disabled' : ''}>Accept</button>
      <button type="button" class="btn btn-quiet" data-journey-addition="${esc(id)}" data-journey-addition-decision="reject" aria-label="Reject ${esc(bookTitle)}">Reject</button></div>`;
    return `<li class="collection-book journey-addition">
      <div class="collection-book-cover">${link ? `<a ${link} tabindex="-1" aria-hidden="true">${image}</a>` : image}</div>
      <div class="collection-book-copy"><h3>${title}</h3><p class="collection-author">${esc(book?.authors)}</p>
      <div class="journey-addition-facts"><span>${compatibilityLabel(book || {})}</span><span>${book?.goodreads_rating == null ? 'Goodreads rating unavailable' : `Goodreads ${Number(book.goodreads_rating).toFixed(2)}/5`}</span></div>
      <p class="journey-book-reason">${esc(reasoning)}</p>${beforeTitle ? `<p class="journey-availability">Suggested before ${esc(beforeTitle)}</p>` : ''}${controls}</div></li>`;
  }).join('');
  return `<section class="journey-review journey-additions" aria-labelledby="journey-additions-title"><header><h2 id="journey-additions-title">Proposed additions</h2><span>${additions.length} awaiting approval</span></header><ul class="collection-book-list">${rows}</ul></section>`;
}

export function thematicPathView(state, path, {loading = false, error = false} = {}) {
  const back = '<a class="back-btn" href="#/collections">← Collections</a>';
  const shell = content => chrome(`<div class="collection-detail journey-detail">${back}${content}</div>`, 'library', {route:'collection',title:path?.title || 'Thematic reading path'});
  if (!path) return shell(`<p class="collection-state" role="status">${loading ? 'Loading your reading path…' : error ? 'The reading path could not be loaded.' : 'Reading path unavailable.'}</p>${error ? '<button class="btn" data-journey-retry>Try again</button>' : ''}`);

  const editable = ['accepted','paused'].includes(path.state);
  const edit = editable ? `<details class="journey-editor" data-journey-edit><summary>Edit journey</summary><form data-journey-form><label>Title<input class="input" name="title" value="${esc(path.title)}" maxlength="100" required></label><label>Description<textarea class="input" name="description" maxlength="800" rows="3" required>${esc(path.description)}</textarea></label><button class="btn" type="submit">Save details</button></form></details>` : '';
  const management = path.state === 'archived' ? '' : `<div class="path-actions">${path.state === 'accepted' && !path.current_focus ? '<button class="btn btn-primary" data-journey-decision="focus">Make current focus</button>' : ''}${editable ? `<button class="btn btn-quiet" data-journey-decision="${path.state === 'paused' ? 'resume' : 'pause'}">${path.state === 'paused' ? 'Resume journey' : 'Pause journey'}</button>` : ''}<button class="btn btn-quiet" data-journey-decision="archive">Archive</button></div>`;
  const revisions = path.history?.filter(item => item.action === 'reorder' && item.reason) || [];
  const history = revisions.length ? `<details class="journey-revisions"><summary>Automatic ordering history</summary><ul>${revisions.map(item => `<li><time datetime="${esc(item.recorded_at)}">${fmtDate(item.recorded_at)}</time><p>${esc(item.reason)}</p></li>`).join('')}</ul></details>` : '';
  const decisions = path.history?.filter(item => ['accept_addition','reject_addition'].includes(item.action)) || [];
  const reviewHistory = decisions.length ? `<details class="journey-revisions"><summary>Addition decisions</summary><ul>${decisions.map(item => `<li><p><strong>${item.action === 'accept_addition' ? 'Accepted' : 'Rejected'}</strong> ${esc(item.title)} · ${fmtDate(item.recorded_at)}</p></li>`).join('')}</ul></details>` : '';
  const warnings = path.reading_order?.filter(item => orderLabel[item.level] && !item.completed && !item.overridden) || path.order_warnings;
  const moveable = entry => entry?.book?.reading_state === 'upcoming' && !entry.book.completed && !entry.reader_pinned && entry.selection !== 'skipped';
  return shell(`<header class="collection-heading"><p class="eyebrow">Librarian journey · ${path.current_focus ? 'Current focus' : stateLabel[path.state] || 'Open'}</p><h1 tabindex="-1">${esc(path.title)}</h1><p>${esc(path.description)}</p><div class="journey-origin"><h2>Why the Librarian created it</h2><p>${esc(path.origin_reason)}</p></div>${path.progress.total ? journeyProgress(path) : ''}</header>${management}${edit}${pendingAdditionReview(path, state.books)}${proposalReview(path,state)}${path.entries.length ? `<section><h2>Reading order</h2>${editable ? '<p class="journey-book-reason">The Librarian can reorder upcoming books. Pinned positions stay where you put them.</p>' : ''}${history}<ol class="collection-book-list">${path.entries.map((entry,index) => journeyBook(entry,state,{editable,first:!moveable(path.entries[index-1]),last:!moveable(path.entries[index+1]),actions:path.state!=='archived',warnings})).join('')}</ol></section>` : ''}${reviewHistory}`);
}
