import { createIsbnCamera } from './isbn-camera.js';
import { scannedIsbn } from '../utils/scanned-isbn.js';
import { escapeHtml as esc, normaliseText } from '../utils/text.js';

const summaryLabels = { scanned: 'Scanned', verified: 'Verified', corrected: 'Corrected', added: 'Added', skipped: 'Skipped', unmatched: 'Unmatched' };
const inputStatus = 'Enter the ISBN printed on the book.';
const noMatch = {
  unmatched: 'No edition was found for this ISBN.',
  ambiguous: 'Several records may match this ISBN. Check the book and its edition before making changes.',
  wrong_work: 'This ISBN could not be linked to the book on this page. Check the title and the printed ISBN.'
};

function emptySession() {
  return { counts: Object.fromEntries(Object.keys(summaryLabels).map(key => [key, 0])), finished: [], pending: null };
}

function scannerSession(storageKey) {
  try {
    const previous = JSON.parse(sessionStorage.getItem(storageKey));
    if (previous?.counts && Array.isArray(previous.finished)) return previous;
  } catch { /* The session can continue without browser storage. */ }
  return emptySession();
}

function sameWork(first, second) {
  const labels = book => [book.title, [book.title, book.subtitle].filter(Boolean).join(' ')].map(normaliseText);
  const names = book => (book.authors || []).map(normaliseText).filter(Boolean);
  const workId = first.open_library_work_id && first.open_library_work_id === second.open_library_work_id;
  return workId || (labels(first).some(label => labels(second).includes(label)) &&
    (!names(first).length || !names(second).length || names(first).some(name => names(second).includes(name))));
}

async function checkArtwork(url) {
  if (!/^https:\/\/(covers\.openlibrary\.org|books\.google\.com|[a-z0-9.-]+\.googleusercontent\.com)\//i.test(url || '')) return false;
  return new Promise(resolve => {
    const image = new Image();
    const timeout = setTimeout(() => finish(false), 2200);
    function finish(value) {
      clearTimeout(timeout);
      image.onload = image.onerror = null;
      resolve(value);
    }
    image.onload = () => finish(image.naturalWidth >= 85 && image.naturalHeight >= 120);
    image.onerror = () => finish(false);
    image.src = url;
  });
}

async function providerEdition(invoke, isbn, local) {
  const response = await invoke('book-search', { query: isbn, isbn_scan: true });
  const rows = (response?.results || []).filter(row => [row.isbn13, row.isbn10].some(value => scannedIsbn(value) === isbn));
  if (!rows.length && response?.diagnostics?.isbn_providers_unavailable) throw new Error('ISBN catalogue lookup is unavailable.');
  if (!rows.length) return null;
  if (rows.some(row => !sameWork(rows[0], row)) || (local?.exact && rows.some(row => !sameWork(local, row)))) return { conflict: true };
  const result = { ...rows[0] };
  for (const field of ['publisher', 'publication_year', 'language', 'format', 'binding', 'page_count', 'open_library_work_id']) {
    result[field] ||= rows.find(row => row[field])?.[field] || null;
  }
  result.authors = rows.find(row => row.authors?.length)?.authors || [];
  result.open_library_edition_id = rows.find(row => row.provider === 'Open Library')?.provider_id || null;
  result.google_books_volume_id = rows.find(row => row.provider === 'Google Books')?.provider_id || null;
  const art = [...new Set(rows.map(row => row.cover_url).filter(Boolean))];
  const checks = await Promise.all(art.map(checkArtwork));
  result.cover_url = art.find((_url, index) => checks[index]) || null;
  return result;
}

function editionPreview(book, provider) {
  const image = book.cover_url || provider?.cover_url;
  const facts = [book.isbn, book.publisher || provider?.publisher, book.publication_year || provider?.publication_year,
    book.binding || provider?.binding || provider?.format, book.language || provider?.language,
    (book.page_count || provider?.page_count) && `${book.page_count || provider.page_count} edition pages`];
  return `<article class="scan-match">${image ? `<img src="${esc(image)}" alt="">` : ''}<div><h3>${esc(book.title)}</h3><p>${esc((book.authors || []).join(', '))}</p><p>${facts.filter(Boolean).map(esc).join(' · ')}</p></div></article>`;
}

function dialogIn(root, title, markup) {
  const dialog = document.createElement('dialog');
  dialog.className = 'modal isbn-dialog';
  dialog.setAttribute('aria-labelledby', 'scan-heading');
  dialog.innerHTML = `<header class="isbn-head"><h2 id="scan-heading">${esc(title)}</h2><button type="button" class="btn" data-scan-close>Done</button></header>${markup}`;
  root.querySelector('dialog[open]')?.close();
  root.replaceChildren(dialog);
  dialog.querySelector('[data-scan-close]').addEventListener('click', () => dialog.close());
  dialog.addEventListener('close', () => dialog.remove(), { once: true });
  dialog.showModal();
  return dialog;
}

export function openIsbnScanner({ root, book, rpc, invoke, toast, changed, ownerId, onClose }) {
  const continuous = !book;
  const storageKey = `reading-room:isbn-session:${ownerId || 'reader'}`;
  let session = continuous ? scannerSession(storageKey) : null;
  let finished = new Set(session?.finished);
  const dialog = dialogIn(root, continuous ? 'Scan library books' : 'Scan ISBN', `
    ${book ? `<p class="isbn-target">${esc(book.title)}</p>` : '<div class="isbn-summary" aria-label="Scan session"></div>'}
    <div class="isbn-camera"><video autoplay muted playsinline aria-label="Barcode camera preview"></video><div class="isbn-frame" aria-hidden="true"></div></div>
    <div class="isbn-status" role="status" aria-live="polite"></div>
    <button type="button" class="btn btn-primary" data-camera-start>Start camera</button>
    <div class="isbn-result"></div>
    <form class="isbn-manual"><label for="manual-isbn">Enter ISBN-10 or ISBN-13</label><div><input id="manual-isbn" class="input" name="isbn" type="text" maxlength="30" autocapitalize="characters" autocomplete="off" spellcheck="false" enterkeyhint="search" required><button class="btn" type="submit">Find</button></div></form>
    ${continuous ? '<div class="isbn-actions"><button class="btn" type="button" data-scan-resume hidden>Resume last ISBN</button><button class="btn" type="button" data-scan-clear>New scan session</button></div>' : ''}`);
  const video = dialog.querySelector('video');
  const cameraBox = dialog.querySelector('.isbn-camera');
  const cameraButton = dialog.querySelector('[data-camera-start]');
  const resultBox = dialog.querySelector('.isbn-result');
  const status = dialog.querySelector('.isbn-status');
  const form = dialog.querySelector('form');
  const resume = dialog.querySelector('[data-scan-resume]');
  let busy = false;
  let disposed = false;
  let dirty = false;
  let cameraReading = null;
  let candidate = null;

  function remember(key) {
    if (!continuous) return;
    if (key) session.counts[key] += 1;
    session.finished = [...finished];
    resume.hidden = !session.pending || busy;
    dialog.querySelector('.isbn-summary').innerHTML = Object.entries(summaryLabels).map(([id, label]) =>
      `<span><strong>${session.counts[id]}</strong> ${label}</span>`).join('');
    try { sessionStorage.setItem(storageKey, JSON.stringify(session)); } catch { /* Storage can be disabled. */ }
  }

  function setStatus(message, state = '') {
    status.textContent = message;
    cameraBox.dataset.state = state;
  }

  const camera = createIsbnCamera(video, {
    onState: message => {
      cameraButton.hidden = message.startsWith('Starting') || Boolean(video.srcObject);
      if (!busy) setStatus(message);
    },
    onFrame: values => {
      const code = values.map(value => scannedIsbn(value, true)).find(Boolean);
      if (!code) { cameraReading = null; return; }
      if (code === cameraReading) return;
      cameraReading = code;
      void lookup(code, true);
    }
  });

  function foregroundEnded() {
    camera.stop();
    cameraReading = null;
    cameraButton.hidden = false;
    if (!busy) setStatus('Camera paused. Start it again when you’re ready.');
  }

  const visibility = () => { if (document.hidden) foregroundEnded(); };
  const routeChanged = () => { if (dialog.open) dialog.close(); };
  function dispose() {
    if (disposed) return;
    disposed = true;
    camera.stop();
    document.removeEventListener('visibilitychange', visibility);
    window.removeEventListener('pagehide', foregroundEnded);
    window.removeEventListener('hashchange', routeChanged);
    if (dirty) changed();
    onClose?.();
  }
  const alive = () => !disposed && dialog.isConnected && dialog.open;
  document.addEventListener('visibilitychange', visibility);
  window.addEventListener('pagehide', foregroundEnded);
  window.addEventListener('hashchange', routeChanged);
  dialog.addEventListener('close', dispose, { once: true });

  function ready(message, state = '') {
    setStatus(message, state);
    resultBox.replaceChildren();
    form.hidden = false;
    candidate = null;
    busy = false;
    camera.pause(false);
  }

  function complete(isbn, label, message) {
    finished.add(isbn);
    if (session) session.pending = null;
    remember(label);
    form.reset();
    ready(message, label === 'unmatched' ? 'warning' : 'success');
  }

  function showChoice() {
    const { resolution, provider, isbn, warnings } = candidate;
    const matchingBook = resolution.state === 'new' ? { ...provider, isbn } : resolution;
    const canVerify = book || resolution.owned;
    resultBox.innerHTML = `${editionPreview(matchingBook, provider)}${warnings.map(warning => `<p class="isbn-warning">${esc(warning)}</p>`).join('')}
      <div class="isbn-actions">${canVerify ? '<button class="btn btn-primary" type="button" data-scan-action="verify">Confirm edition</button>' :
        '<button class="btn btn-primary" type="button" data-scan-action="library">Add to Library</button><button class="btn" type="button" data-scan-action="wishlist">Add to Wishlist</button>'}
      <button class="btn" type="button" data-scan-skip>${continuous ? 'Skip' : 'Scan again'}</button></div>`;
    const skip = () => continuous ? complete(isbn, 'skipped', 'Skipped. Ready for another book.') : ready(inputStatus);
    resultBox.querySelector('[data-scan-skip]').addEventListener('click', skip);
    resultBox.querySelectorAll('[data-scan-action]').forEach(button => button.addEventListener('click', () => void save(button.dataset.scanAction, true)));
  }

  function retry(isbn, message) {
    setStatus(message, 'warning');
    resultBox.innerHTML = '<div class="isbn-actions"><button class="btn btn-primary" type="button" data-scan-retry>Retry ISBN</button><button class="btn" type="button" data-scan-skip>Scan again</button></div>';
    resultBox.querySelector('[data-scan-retry]').addEventListener('click', () => { ready(inputStatus); void lookup(isbn, false, true); });
    resultBox.querySelector('[data-scan-skip]').addEventListener('click', () => continuous ? complete(isbn, 'skipped', 'Skipped. Ready for another book.') : ready(inputStatus));
  }

  async function save(action, confirmed = false) {
    const { isbn, resolution, provider } = candidate;
    resultBox.querySelectorAll('button').forEach(button => { button.disabled = true; });
    dialog.querySelector('[data-scan-close]').disabled = true;
    setStatus('Saving edition…', 'success');
    try {
      const result = await rpc('save_scanned_isbn', {
        p_isbn: isbn, p_target: book?.id || null, p_result: provider, p_action: action,
        p_snapshot: resolution.snapshot || null, p_confirmed: confirmed
      });
      if (result?.state !== 'saved') throw new Error('The library changed. Look up this ISBN again to review the latest edition.');
      if (result.background_enrichment) void invoke('book-background-enrich', { book_id: result.book_id }).catch(() => {});
      if (!alive()) { changed(); return; }
      dirty = true;
      if (result.verified) remember('verified');
      if (result.corrected) remember('corrected');
      const updated = result.changes?.length ? ` Updated ${result.changes.join(', ')}.` : '';
      const message = result.added ? `${result.title} added to ${action === 'wishlist' ? 'Wishlist' : 'Library'}.` :
        result.verified ? `${result.title}: ISBN confirmed.${updated}` : `${result.title} is already on your Wishlist.`;
      if (!continuous) { dialog.close(); toast(message); return; }
      complete(isbn, result.added ? 'added' : null, message);
    } catch (error) {
      if (alive()) retry(isbn, error?.message || 'Could not save this edition.');
    } finally {
      if (alive()) dialog.querySelector('[data-scan-close]').disabled = false;
    }
  }

  async function lookup(value, fromCamera = false, retrying = false) {
    if (busy || !alive()) return;
    const isbn = scannedIsbn(value, fromCamera);
    if (!isbn) { setStatus('Enter a valid book ISBN, including its final check digit.', 'warning'); return; }
    if (finished.has(isbn)) { if (!fromCamera) setStatus('This ISBN was already handled in this session.'); return; }
    busy = true;
    camera.pause(true);
    form.hidden = true;
    const isPending = session?.pending === isbn;
    if (session) session.pending = isbn;
    remember(retrying || isPending ? null : 'scanned');
    setStatus(`ISBN ${isbn} captured. Checking editions…`, 'success');
    if (fromCamera && typeof navigator.vibrate === 'function') navigator.vibrate(45);
    try {
      const query = { p_isbn: isbn, p_target: book?.id || null };
      let resolution = await rpc('resolve_scanned_isbn', query);
      let provider = null;
      let providerConflict = false;
      if (resolution.state === 'lookup' || resolution.needs_metadata) {
        try { provider = await providerEdition(invoke, isbn, resolution); }
        catch (error) { if (!resolution.exact) throw error; }
        if (provider?.conflict) {
          provider = null;
          providerConflict = true;
          if (!resolution.exact) resolution = { state: 'ambiguous' };
        } else if (provider) resolution = await rpc('resolve_scanned_isbn', { ...query, p_result: provider });
        else if (!resolution.exact) resolution = { state: 'unmatched' };
      }
      if (!alive()) return;
      if (noMatch[resolution.state]) {
        if (continuous) complete(isbn, 'unmatched', noMatch[resolution.state]);
        else ready(noMatch[resolution.state], 'warning');
        return;
      }
      if (!['match', 'new'].includes(resolution.state)) throw new Error('ISBN lookup returned an unexpected response.');
      const warnings = [...(resolution.warnings || [])];
      if (providerConflict) warnings.push('Catalogue results disagree with the library. Review the saved edition before confirming.');
      candidate = { isbn, resolution, provider, warnings };
      if ((book || resolution.owned) && !warnings.length) await save('verify');
      else { setStatus('ISBN captured. Review the edition below.', 'success'); showChoice(); }
    } catch {
      if (alive()) retry(isbn, 'Could not check this ISBN. Check your connection and retry.');
    }
  }

  form.addEventListener('submit', event => { event.preventDefault(); void lookup(form.elements.isbn.value); });
  cameraButton.addEventListener('click', () => void camera.start());
  resume?.addEventListener('click', () => { if (session.pending) void lookup(session.pending, false, true); });
  dialog.querySelector('[data-scan-clear]')?.addEventListener('click', () => {
    if (busy) return;
    try { sessionStorage.removeItem(storageKey); } catch { /* Storage can be disabled. */ }
    session = emptySession();
    finished = new Set();
    remember();
    ready(video.srcObject ? 'Centre the book barcode in the frame.' : inputStatus);
  });
  remember();
  setStatus(inputStatus);
}

const accuracyFilters = {
  all: ['All owned', () => true], confirmed: ['Confirmed edition', row => row.confirmed],
  isbn: ['ISBN to check', row => !row.confirmed], pages: ['Edition pages to verify', row => !row.edition_pages_verified],
  narrative: ['Reviewed mapping', row => row.reviewed_mapping]
};

export function openLibraryAccuracy({ root, rpc, scan, openBook, checkPages }) {
  const dialog = dialogIn(root, 'Library Accuracy', `<div class="isbn-actions"><button type="button" class="btn btn-primary" data-accuracy-bulk>Scan library books</button></div>
    <label for="accuracy-filter">Show</label><select id="accuracy-filter" class="input"></select><div class="isbn-accuracy-list" aria-live="polite">Loading owned editions…</div>`);
  const filter = dialog.querySelector('select');
  const list = dialog.querySelector('.isbn-accuracy-list');
  const onRoute = () => dialog.close();
  window.addEventListener('hashchange', onRoute);
  dialog.addEventListener('close', () => window.removeEventListener('hashchange', onRoute), { once: true });
  dialog.querySelector('[data-accuracy-bulk]').addEventListener('click', () => { dialog.close(); scan(); });
  async function load() {
    try {
      const rows = await rpc('library_accuracy');
      if (!dialog.open) return;
      filter.innerHTML = Object.entries(accuracyFilters).map(([key, [label, match]]) =>
        `<option value="${key}">${label} (${rows.filter(match).length})</option>`).join('');
      const render = () => {
        list.innerHTML = rows.filter(accuracyFilters[filter.value][1]).map(row => `<article class="accuracy-row">
          <div><strong>${esc(row.title)}</strong><p>${esc(row.isbn || 'No ISBN')} · ${row.confirmed ? 'Confirmed' : 'ISBN to check'}</p>
          <p>${row.edition_pages ? `${esc(row.edition_pages)} edition pages` : 'No edition page count'} · ${row.edition_pages_verified ? 'Verified' : 'Unverified'}${row.reviewed_mapping ? ' · Reviewed mapping' : ''}</p></div>
          <div class="isbn-actions">${!row.confirmed ? `<button class="btn" data-accuracy-scan="${esc(row.book_id)}" type="button">Scan ISBN</button>` : ''}
          <button class="btn" data-accuracy-book="${esc(row.book_id)}" ${row.edition_pages_verified ? '' : 'data-accuracy-pages'} type="button">${row.edition_pages_verified ? 'Open book' : 'Check edition pages'}</button></div></article>`).join('') || '<p>No owned books match this filter.</p>';
      };
      filter.addEventListener('change', render);
      render();
    } catch {
      if (!dialog.open) return;
      list.innerHTML = '<p>Could not load Library Accuracy.</p><button type="button" class="btn">Retry</button>';
      list.querySelector('button').addEventListener('click', load);
    }
  }
  list.addEventListener('click', event => {
    const row = event.target.closest('[data-accuracy-scan],[data-accuracy-book]');
    if (!row) return;
    const id = row.dataset.accuracyScan || row.dataset.accuracyBook;
    dialog.close();
    if (row.dataset.accuracyScan) scan(id);
    else if (row.hasAttribute('data-accuracy-pages')) checkPages(id);
    else openBook(id);
  });
  void load();
}
