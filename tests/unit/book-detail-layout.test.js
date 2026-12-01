import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
globalThis.document = { querySelector: () => ({ innerHTML: '', querySelectorAll: () => [], querySelector: () => null }) };
globalThis.window = { setTimeout, clearTimeout };
globalThis.HTMLElement = class {};
globalThis.customElements = { get: () => undefined, define: () => {} };
const { bookDetailView } = await import('../../src/views/book-detail.js');

function state(book = {}, accolades = []) {
  return { detail: { book: { id: 'book-1', title: 'Into the Wild', authors: 'Jon Krakauer', overall_status: 'Currently Reading', ownership_status: 'Owned', current_page: 44, total_pages: 100, fiction_nonfiction: 'Nonfiction', ...book }, ratings: [], recommendation: null, quotes: [{ id: 'q1', quote_text: 'First paragraph\n\nSecond paragraph', page_start: 4, note: 'Keep this' }], editions: [], latestReadingNote: { note_text: 'A small note' }, accolades }, chapters: [], route: { name: 'book' } };
}

test('book detail maps fiction label, preserves quote newlines, and groups reading controls under Progress', () => {
  const html = bookDetailView(state());
  assert.match(html, />Nonfiction</);
  assert.match(html, /<h2>Progress<\/h2>[\s\S]*data-progress=/);
  assert.match(html, /First paragraph\n\nSecond paragraph/);
  assert.match(html, /class="detail-actions progress-actions"/);
  assert.equal((html.match(/class="btn/g) || []).filter(x => x).length >= 5, true);
  assert.match(html, /class="visible-metadata"[\s\S]*Reading pages/);
  assert.ok(html.indexOf('class="metadata-accordion"') > html.indexOf('class="visible-metadata"'));
  assert.doesNotMatch(html,/Series & Collections|book-collections/);
  assert.equal((html.match(/<related-books /g)||[]).length,1);
});

test('Nonfiction comes from detail data and Awards is placed after Synopsis before quotes', () => {
  const html = bookDetailView(state({}, [{ id: 'a1', accolade_id: 'nebula', year: 2024, result: 'Winner', verified: true, source_url: 'https://example.test/nebula', accolade: { id: 'nebula', name: 'Nebula Award', type: 'Award' } }]));
  assert.match(html, /<p class="eyebrow">Nonfiction<\/p>/);
  assert.ok(html.indexOf('class="book-synopsis"') < html.indexOf('data-detail-slot="awards"'));
  assert.ok(html.indexOf('data-detail-slot="awards"') < html.indexOf('data-detail-slot="quotes"'));
});

test('the Book eyebrow uses the original year only when present', () => {
  assert.match(bookDetailView(state({ fiction_nonfiction: 'Fiction', original_publication_year: 2004, edition_year: 2021 })),
    /<p class="eyebrow">Fiction • 2004<\/p>/);
  assert.match(bookDetailView(state({ original_publication_year: null, edition_year: 2021 })),
    /<p class="eyebrow">Nonfiction<\/p>/);
});

test('reading length, verified copy metadata and provider estimates have independent labels', () => {
  const input = { country: 'nyu', language: 'eng', total_pages: 423, reading_total_pages: 423, edition_page_count: 432 };
  const html = bookDetailView(state(input));
  assert.match(html, /Length<\/small><strong>423 pages/);
  assert.match(html, /Reading pages<\/span><strong>423/);
  assert.match(html, /Edition pages \(unverified\)<\/span><strong>432/);
  assert.match(html, /Publication place<\/span><strong>New York, United States/);
  assert.match(html, /Language<\/span><strong>English/);
  assert.match(html, /≈105,750 words/);
  const verified = bookDetailView(state({ ...input, total_pages: 432, reading_total_pages: null, page_count_verified: true }));
  assert.match(verified, /Length<\/small><strong>Not recorded/);
  assert.match(verified, /Edition pages \(verified\)<\/span><strong>432/);
});

test('the queue button follows Start or Resume reading and respects queue eligibility', () => {
  for (const [overall_status, ownership_status, start, queue] of [
    ['Owned - Unread', 'Owned', 'Start reading', true],
    ['Paused', 'Borrowed', 'Resume reading', true],
    ['Wishlist', 'Not Owned', null, true],
    ['Recommended', 'On Order', null, true],
    ['Currently Reading', 'Owned', null, false],
    ['Read', 'Owned', null, false],
    ['DNF', 'Owned', 'Start reading', false],
    ['Not Interested', 'Not Owned', null, false],
    ['Not in Library', 'Not Owned', null, false]
  ]) {
    const html = bookDetailView(state({ overall_status, ownership_status }));
    assert.equal(html.includes('data-add-up-next'), queue, overall_status);
    assert.equal(html.includes('data-start='), Boolean(start), overall_status);
    if (start && queue) assert.match(html, new RegExp(`>${start}</button><button class="btn"[^>]*data-add-up-next`));
  }
});

test('detail source keeps BOOK as fallback and loads fiction_nonfiction through v_library', async () => {
  const [detail, library, css, metadata] = await Promise.all([readFile('src/views/book-detail.js', 'utf8'), readFile('src/data/library.js', 'utf8'), readFile('src/styles/app.css', 'utf8'), readFile('supabase/functions/book-metadata/index.ts', 'utf8')]);
  assert.match(detail, /book\.fiction_nonfiction/);
  assert.match(library, /v_library.*\.select\('\*'\)/s);
  assert.match(css, /\.saved-quote-v40 blockquote\{[^}]*white-space:pre-line/);
  assert.match(css, /\.progress-actions\{[^}]*flex-wrap:nowrap/);
  assert.match(metadata, /fictionNonfiction\(body\?\.fiction_nonfiction\)/);
  assert.match(metadata, /update\(\{ fiction_nonfiction: requestedFictionNonfiction \}\)/);
});

test('Terminal skins Book Detail without restoring a separate detail grid or SVG controls', async () => {
  const css = await readFile('src/styles/app.css', 'utf8');
  assert.doesNotMatch(css, /html\[data-theme="terminal"\]\s+\.detail-header\[data-library-detail="ready"\]/);
  assert.match(css, /\.back-btn \{ display: inline-flex; align-items: center; gap: 5px; \}/);
  assert.match(css, /\.icon-btn svg,\s*\.back-btn svg/s);
});
