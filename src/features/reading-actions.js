import { supabase } from '../data/supabase.js';
import { addManualCover, invoke, rpc } from '../data/library.js';
import { esc, progressText } from '../ui/format.js';
import { closeModal, showModal, toast } from '../ui/feedback.js';
import { recordedReadingPageCount } from '../utils/reading-pages.js';

const refresh = bookId => window.dispatchEvent(new CustomEvent('reading-room:refresh', { detail: { scope: 'book', bookId } }));

export function openProgress(book) {
  const recorded = recordedReadingPageCount(book);
  const root = showModal(`<h2>Update ${esc(book.title)}</h2><p>${book.printed_position_needs_confirmation ? 'Enter the current printed page in the new edition.' : esc(progressText(book))}</p><form id="progress-form" class="form-stack"><div class="field"><label for="page">Current page</label><input class="input" id="page" name="page" type="number" min="0" value="${book.printed_position_needs_confirmation ? '' : book.current_page ?? ''}" required></div><div class="field"><label for="total-pages">Reading target (pages)</label><input class="input" id="total-pages" name="total" type="number" min="1" value="${recorded ?? ''}"></div><div class="modal-actions"><button class="btn" type="button" data-close>Cancel</button><button class="btn btn-primary" type="submit">Save progress</button></div></form>`);
  const form = root.querySelector('#progress-form');
  const { page, total } = form.elements;
  const syncPageLimit = () => { page.max = total.value || (recorded ?? ''); };
  total.addEventListener('input', syncPageLimit);
  syncPageLimit();
  form.addEventListener('submit', async event => {
    event.preventDefault();
    const button = form.querySelector('[type="submit"]');
    if (button.disabled) return;
    button.disabled = true;
    try {
      await rpc('save_reading_progress', {
        p_book_id: book.id, p_page: page.valueAsNumber,
        p_total_pages: total.value && total.valueAsNumber !== recorded ? total.valueAsNumber : null
      });
      if (form.isConnected) closeModal();
      toast('Progress updated.'); refresh(book.id);
    } catch (error) { toast(error.message || 'Could not update progress', true); button.disabled = false; }
  });
}

export function openStart(book) {
  const resuming = book.overall_status === 'Paused';
  const previousTarget = recordedReadingPageCount(book);
  const target = resuming ? previousTarget ?? book.edition_page_count : book.edition_page_count ?? previousTarget;
  const root = showModal(`<h2>${resuming ? 'Resume' : 'Start'} ${esc(book.title)}</h2><p>Choose the printed page where you plan to finish. You can exclude back matter.</p><form id="start-form" class="form-stack"><div class="field"><label for="total-pages">Reading target (pages)</label><input class="input" id="total-pages" name="total" type="number" min="1" value="${target ?? ''}" ${resuming && previousTarget ? 'readonly' : ''} placeholder="Optional if not known yet"></div><div class="modal-actions"><button class="btn" type="button" data-close>Cancel</button><button class="btn btn-primary" type="submit">${resuming ? 'Resume reading' : 'Start reading'}</button></div></form>`);
  root.querySelector('#start-form').addEventListener('submit', event => submitAction(event, 'start_reading', { p_book_id: book.id, p_edition_id: book.current_edition_id || book.display_edition_id || null, p_total_pages: event.currentTarget.total.value ? Number(event.currentTarget.total.value) : null }, 'Reading started.'));
}

export function openFinish(book) {
  const root = showModal(`<h2>Finish ${esc(book.title)}</h2><p>The completion time is recorded automatically.</p><form id="finish-form" class="form-stack"><div class="field"><label for="rating">Rating / 5</label><input class="input" id="rating" name="rating" type="number" min="0" max="5" step="0.01" value="${book.user_rating_5 ?? ''}"></div><div class="field"><label for="review">Review notes</label><textarea class="input" id="review" name="review" rows="4">${esc(book.review_notes || book.user_review || '')}</textarea></div><div class="modal-actions"><button class="btn" type="button" data-close>Cancel</button><button class="btn btn-primary" type="submit">Mark finished</button></div></form>`);
  root.querySelector('#finish-form').addEventListener('submit', event => submitAction(event, 'finish_reading', { p_book_id: book.id, p_rating: event.currentTarget.rating.value ? Number(event.currentTarget.rating.value) : null, p_review: event.currentTarget.review.value.trim() || null, p_source: 'frontend' }, 'Book finished.'));
}

export function openDnf(book) {
  const root = showModal(`<h2>Stop reading?</h2><p>${esc(book.title)} will be marked DNF. Existing progress stays in reading history.</p><form id="dnf-form" class="form-stack"><div class="field"><label for="notes">Optional note</label><textarea class="input" id="notes" name="notes" rows="3"></textarea></div><div class="modal-actions"><button class="btn" type="button" data-close>Cancel</button><button class="btn btn-danger" type="submit">Mark DNF</button></div></form>`);
  root.querySelector('#dnf-form').addEventListener('submit', event => submitAction(event, 'dnf_reading', { p_book_id: book.id, p_notes: event.currentTarget.notes.value.trim() || null, p_source: 'frontend' }, 'Marked DNF.'));
}

export function confirmPause(book) {
  const root = showModal(`<h2>Pause reading?</h2><p>This keeps your reading session and progress, but marks it paused.</p><div class="modal-actions"><button class="btn" data-close>Cancel</button><button class="btn btn-primary" data-confirm>Pause</button></div>`);
  root.querySelector('[data-confirm]').addEventListener('click', async () => { try { await rpc('pause_reading', { p_book_id: book.id, p_source: 'frontend' }); closeModal(); toast('Reading paused.'); refresh(book.id); } catch (error) { toast(error.message || 'Could not pause reading', true); } });
}

async function submitAction(event, name, args, message) {
  event.preventDefault(); const button = event.currentTarget.querySelector('[type="submit"]'); button.disabled = true;
  try { await rpc(name, args); closeModal(); toast(message); refresh(args.p_book_id); }
  catch (error) { toast(error.message || 'Action failed', true); button.disabled = false; }
}

export async function addToWishlist(book, button = null) {
  button?.classList.add('wishlist-changing');
  try { await rpc('set_library_status', { p_book_id: book.id, p_status: 'Wishlist', p_ownership: null, p_priority: null, p_source: 'frontend' }); button?.classList.add('is-wishlisted'); toast('Added to wishlist.'); refresh(book.id); }
  catch (error) { button?.classList.remove('wishlist-changing'); toast(error.message || 'Could not update wishlist', true); }
}

const READING_LIFECYCLE_STATUSES = new Set(['Currently Reading', 'Read', 'Paused', 'DNF']);

function collectionStatusTarget(book, choice) {
  const lifecycle = READING_LIFECYCLE_STATUSES.has(book.overall_status);
  if (choice === 'Owned') return { status: lifecycle ? book.overall_status : 'Owned - Unread', ownership: 'Owned' };
  if (choice === 'On Order') return { status: lifecycle ? book.overall_status : 'Wishlist', ownership: 'On Order' };
  if (choice === 'Wishlist') return { status: 'Wishlist', ownership: 'Not Owned' };
  if (choice === 'Borrowed') return { status: lifecycle ? book.overall_status : 'Owned - Unread', ownership: 'Borrowed' };
  const retained = ['Wishlist', 'Recommended', 'Not Interested'].includes(book.overall_status) ? book.overall_status : 'Recommended';
  return { status: lifecycle ? book.overall_status : retained, ownership: 'Not Owned' };
}

export function openCollectionStatus(book) {
  const lifecycle = READING_LIFECYCLE_STATUSES.has(book.overall_status);
  const options = ['Owned', 'On Order', ...(lifecycle ? [] : ['Wishlist']), 'Borrowed', 'Not Owned'];
  const current = book.ownership_status === 'On Order'
    ? 'On Order'
    : book.ownership_status === 'Owned'
      ? 'Owned'
      : book.ownership_status === 'Borrowed'
        ? 'Borrowed'
        : book.overall_status === 'Wishlist'
          ? 'Wishlist'
          : 'Not Owned';
  const root = showModal(`<h2>Library status</h2><p>Update how this book sits in your library. Reading progress and completed history are kept separate.</p><div class="collection-status-options">${options.map(option => `<button class="btn collection-status-option ${option === current ? 'is-current' : ''}" type="button" data-collection-choice="${esc(option)}" ${option === current ? 'aria-current="true"' : ''}>${esc(option)}</button>`).join('')}</div><div class="modal-actions"><button class="btn" type="button" data-close>Cancel</button></div>`);
  root.querySelectorAll('[data-collection-choice]').forEach(button => button.addEventListener('click', async () => {
    const choice = button.dataset.collectionChoice;
    const target = collectionStatusTarget(book, choice);
    root.querySelectorAll('[data-collection-choice]').forEach(option => { option.disabled = true; });
    try {
      await rpc('set_library_status', {
        p_book_id: book.id,
        p_status: target.status,
        p_ownership: target.ownership,
        p_priority: null,
        p_source: 'frontend'
      });
      closeModal();
      toast(`Library status updated to ${choice}.`);
      refresh(book.id);
    } catch (error) {
      root.querySelectorAll('[data-collection-choice]').forEach(option => { option.disabled = false; });
      toast(error.message || 'Could not update library status', true);
    }
  }));
}

export function openReview(book) {
  const root = showModal(`<h2>${book.user_rating_5 != null ? 'Edit' : 'Add'} your rating</h2><form id="review-form" class="form-stack"><div class="quick-stars">${[1,2,3,4,5].map(value => `<button type="button" data-star="${value}" aria-label="${value} star${value === 1 ? '' : 's'}" aria-pressed="false">★</button>`).join('')}</div><div class="field"><label for="rating">Your rating / 5</label><input class="input rating-input" id="rating" name="rating" type="number" min="0" max="5" step="0.01" value="${book.user_rating_5 ?? ''}" required></div><div class="field"><label for="notes">Review notes</label><textarea class="input" id="notes" name="notes" rows="7">${esc(book.review_notes || book.user_review || '')}</textarea></div><div class="modal-actions"><button class="btn" type="button" data-close>Cancel</button><button class="btn btn-primary" type="submit">Save</button></div></form>`);
  const input = root.querySelector('#rating');
  const stars = [...root.querySelectorAll('[data-star]')];
  const selectStars = value => stars.forEach(button => {
    const selected = Number(button.dataset.star) <= Number(value);
    button.classList.toggle('active', selected);
    button.setAttribute('aria-pressed', String(selected));
  });
  selectStars(input.value);
  stars.forEach(button => button.addEventListener('click', () => { input.value = button.dataset.star; selectStars(button.dataset.star); }));
  root.querySelector('#review-form').addEventListener('submit', event => submitAction(event, 'save_book_review', { p_book_id: book.id, p_rating: Number(event.currentTarget.rating.value), p_notes: event.currentTarget.notes.value.trim() || null, p_source: 'frontend' }, 'Rating saved.'));
}

export function openPageCount(book) {
  const root = showModal(`<h2>Edition pages</h2><p>Use the printed page count for this edition. Your reading target is set in reading progress.</p><form id="pages-form" class="form-stack"><div class="field"><label for="pages">Edition pages</label><input class="input" id="pages" name="pages" type="number" min="1" value="${book.edition_page_count ?? ''}" required></div><label><input type="checkbox" name="physical"> I checked the printed pagination of this copy</label><div class="modal-actions"><button class="btn" type="button" data-close>Cancel</button><button class="btn btn-primary" type="submit">Save edition pages</button></div></form>`);
  root.querySelector('#pages-form').addEventListener('submit', event => submitAction(event, 'set_book_page_count', {
    p_book_id: book.id, p_total_pages: Number(event.currentTarget.pages.value),
    p_source: event.currentTarget.physical.checked ? 'physical copy confirmation' : 'frontend'
  }, 'Edition pages saved.'));
}

export async function openCoverPicker(book) {
  const root = showModal('<h2>Edit cover</h2><p>Loading saved and available artwork…</p>');
  const modal = root.querySelector('.modal');
  try {
    const result = await invoke('cover-options', { book_id: book.id }).catch(() => null);
    if (!modal.isConnected) return;
    const candidates = result?.candidates || [];
    root.querySelector('.modal').innerHTML = `<h2>Edit cover</h2><p>${book.ownership_status === 'Owned' ? 'Exact-edition artwork is prioritised.' : 'Reference artwork is used until you own a specific edition.'}</p><div class="cover-picker-grid">${candidates.map(candidate => `<button class="cover-option ${candidate.selected ? 'selected' : ''}" data-cover-candidate="${candidate.id}" type="button"><img src="${esc(candidate.source_url)}" alt="${esc(candidate.provider)} cover" loading="lazy"><span>${esc(candidate.provider)}${candidate.exact_edition ? ' · exact ISBN' : ''}</span></button>`).join('') || '<p>No saved artwork yet.</p>'}</div><form id="custom-cover" class="form-stack"><div class="field"><label for="cover-url">Or use an image URL</label><input class="input" id="cover-url" name="url" type="url" placeholder="https://…"></div><div class="field"><label>Upload image<input class="input" name="file" type="file" accept="image/*,.heic,.heif"></label></div><div class="modal-actions"><button class="btn" type="button" data-cover-reset>Reset to Automatic Cover</button><button class="btn" type="button" data-close>Cancel</button><button class="btn btn-primary" type="submit">Save cover</button></div></form>`;
    root.querySelector('[data-close]').addEventListener('click', closeModal);
    root.querySelectorAll('[data-cover-candidate]').forEach(button => button.addEventListener('click', () => selectCover(book, button.dataset.coverCandidate, button)));
    root.querySelector('[data-cover-reset]').addEventListener('click', () => confirmAutomaticCover(book));
    root.querySelector('#custom-cover').addEventListener('submit', event => saveCustomCover(event, book));
  } catch (error) { closeModal(); toast(error.message || 'Could not load covers', true); }
}

async function selectCover(book, candidateId, button) {
  button.disabled = true;
  try { await invoke('select-cover', { book_id: book.id, candidate_id: candidateId, lock: true }); closeModal(); toast('Cover saved.'); refresh(book.id); }
  catch (error) { toast(error.message || 'Could not save cover', true); button.disabled = false; }
}

function confirmAutomaticCover(book) {
  const root = showModal('<h2>Reset to Automatic Cover?</h2><p>Reading Room will choose available catalogue artwork. You can select your saved cover again from the cover picker.</p><div class="modal-actions"><button class="btn" type="button" data-close>Cancel</button><button class="btn btn-primary" type="button" data-confirm-cover-reset>Reset cover</button></div>');
  root.querySelector('[data-confirm-cover-reset]').addEventListener('click', async event => {
    const button = event.currentTarget;
    button.disabled = true;
    try {
      await rpc('reset_automatic_cover', { p_book_id: book.id });
      closeModal(); toast('Automatic cover selection restored.'); refresh(book.id);
      void invoke('book-background-enrich', { book_id: book.id, force: true }).then(() => refresh(book.id)).catch(() => {});
    } catch (error) { button.disabled = false; toast(error.message || 'Could not reset the cover', true); }
  });
}

async function saveCustomCover(event, book) {
  event.preventDefault(); const form = event.currentTarget; const button = form.querySelector('[type="submit"]'); button.disabled = true; button.textContent = 'Saving…';
  try {
    const file = form.elements.file.files?.[0];
    if (file) return await uploadCover(book, file, button);
    const url = form.elements.url.value.trim();
    if (!url) throw new Error('Choose an image or enter an image URL.');
    if (!/^https?:\/\//i.test(url)) throw new Error('Use an HTTP or HTTPS image URL.');
    const image = new Image(); image.src = url;
    await image.decode().catch(() => { throw new Error('The URL did not load a valid image.'); });
    const row = await addManualCover({ book_id: book.id, edition_id: book.display_edition_id || null, provider: 'Manual URL', source_label: 'Custom URL', source_url: url, exact_edition: book.ownership_status === 'Owned' });
    await selectCover(book, row.id, button);
  } catch (error) { toast(error.message || 'Could not save cover', true); }
  finally { button.disabled = false; button.textContent = 'Save cover'; }
}

async function uploadCover(book, file, button) {
  const image = new Image(); const url = URL.createObjectURL(file);
  try {
    button.textContent = 'Processing…';
    image.src = url; await image.decode().catch(() => { throw new Error('Choose a valid image your browser can open.'); }); const max = 2000; const scale = Math.min(1, max / Math.max(image.naturalWidth, image.naturalHeight));
    const canvas = document.createElement('canvas'); canvas.width = Math.round(image.naturalWidth * scale); canvas.height = Math.round(image.naturalHeight * scale);
    const context = canvas.getContext('2d'); context.fillStyle = '#fff'; context.fillRect(0, 0, canvas.width, canvas.height); context.drawImage(image, 0, 0, canvas.width, canvas.height);
    const dataUrl = canvas.toDataURL('image/jpeg', .91); const editionId = book.display_edition_id || book.current_edition_id || book.reference_edition_id;
    button.textContent = 'Uploading…';
    await invoke('upload-cover-photo', { book_id: book.id, edition_id: editionId || null, image_base64: dataUrl.split(',')[1], mime_type: 'image/jpeg', width: canvas.width, height: canvas.height, processing: 'Manual image upload' });
    closeModal(); toast('Cover image uploaded and saved.'); refresh(book.id);
  } finally { URL.revokeObjectURL(url); button.disabled = false; }
}

export async function refreshMetadata(book, button) {
  button.disabled = true;
  try { await invoke('book-background-enrich', { book_id: book.id, force: true }); toast('Book data refresh started.'); refresh(book.id); }
  finally { button.disabled = false; }
}
