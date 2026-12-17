import test from 'node:test';
import assert from 'node:assert/strict';
import { bookBookmark, completionDate, editorialDate, releaseInfo, upcomingWishlistBooks } from '../../src/utils/book-status.js';
import { bookmarkMarkup } from '../../src/ui/book-bookmark.js';
import { bookActivity, hasReadingStats } from '../../src/ui/book-activity.js';
import { readingDayCount } from '../../src/ui/format.js';
import { editionPublication, preferEditionPublication } from '../../supabase/functions/_shared/edition-publication.js';
import { buildEditionEnrichmentPatch, mergeEditionCandidates } from '../../supabase/functions/_shared/edition-ranking.js';

const now = new Date(2030, 2, 9, 23, 45);
const saved = { id: 'book', title: 'Fixture Edition', overall_status: 'Wishlist', ownership_status: 'Not Owned' };

test('publication countdown uses local calendar days across a daylight-saving weekend', () => {
  assert.equal(releaseInfo({ edition_date: '2030-03-09' }, now).countdown, 'Releases today');
  assert.equal(releaseInfo({ edition_date: '2030-03-10' }, now).countdown, 'Releases tomorrow');
  assert.equal(releaseInfo({ edition_date: '2030-03-11' }, now).countdown, 'Releases in 2 days');
  assert.deepEqual(releaseInfo({ edition_date: '2030-03-08' }, now), {
    upcoming: false, exact: '2030-03-08', label: '8th March 2030', countdown: ''
  });
  assert.equal(releaseInfo({ edition_date: '2029-01-01', edition_date_override: '2030-03-11' }, now).upcoming, true);
  assert.equal(releaseInfo({ edition_date: '2029-01-01', edition_date_override: null }, now).upcoming, false);
});

test('partial and unknown releases stay honest, including known historical editions', () => {
  assert.deepEqual(releaseInfo({ edition_year: 2030, edition_month: 4 }, now), { upcoming: true, label: 'April 2030', countdown: '' });
  assert.equal(releaseInfo({ edition_year: 2031 }, now).label, '2031');
  assert.equal(releaseInfo({ edition_year: 2029, publication_state: 'forthcoming' }, now).upcoming, false);
  assert.equal(releaseInfo({ original_publication_year: 2031 }, now).upcoming, false);
  assert.equal(releaseInfo({ ...saved, edition_year: 2030 }, now).upcoming, false);
  assert.match(bookActivity({ ...saved, publication_state: 'forthcoming' }, now), /Release date to be confirmed/);
  assert.equal(editorialDate('2030-02-30'), '');
  assert.equal(completionDate('2030-03-21'), '21st March 2030');
  assert.equal(completionDate('2030-03-12'), '12th March 2030');
});

test('context can hide the primary bookmark without selecting a lower-priority status', () => {
  const owned = { ...saved, ownership_status: 'Owned' };
  const completed = { ...owned, overall_status: 'Read', reading_state: 'current' };
  const reading = { ...owned, overall_status: 'Currently Reading' };
  const preordered = { ...saved, ownership_status: 'Pre-ordered', edition_date: '2030-03-10' };
  const upcoming = { ...saved, edition_date: '2030-03-10' };
  const cases = [
    [completed, 'completed', ['detail', 'owned', 'upNext'], ['history', 'wishlist', 'upcoming']],
    [reading, 'reading', ['owned', 'upNext'], ['reading', 'detail', 'history', 'wishlist']],
    [preordered, 'preordered', ['detail', 'wishlist', 'upcoming'], ['upNext', 'history']],
    [upcoming, 'upcoming', ['detail', 'wishlist', 'upNext', 'collection'], ['upcoming', 'history']],
    [owned, 'owned', [], ['owned', 'upNext', 'detail', 'history', 'wishlist']],
    [saved, 'wishlist', ['owned'], ['wishlist', 'upNext', 'detail', 'history']]
  ];
  for (const [book, status, visible, hidden] of cases) {
    for (const context of ['mixed', ...visible]) {
      assert.equal(bookBookmark(book, context, now), status, context);
    }
    for (const context of hidden) {
      assert.equal(bookBookmark(book, context, now), null, context);
    }
    assert.equal(bookmarkMarkup(book, 'mixed', now).match(/role="img"/g)?.length, 1);
  }
  assert.equal(bookBookmark({ ...preordered, overall_status: 'Read' }, 'upcoming', now), null);
  assert.equal(bookBookmark({ ...preordered, overall_status: 'Currently Reading' }, 'wishlist', now), null);
  assert.equal(bookBookmark({ ownership_status: 'On Order' }, 'mixed', now), null);
  assert.equal(bookBookmark({ overall_status: 'Owned - Unread' }, 'mixed', now), 'owned');
});

test('pre-ordered remains the primary bookmark after the publication date passes', () => {
  const preordered = { ...saved, ownership_status: 'Pre-ordered', edition_date: '2030-03-10' };
  assert.equal(bookBookmark(preordered, 'detail', now), 'preordered');
  const afterPublication = new Date(2030, 2, 11);
  assert.equal(releaseInfo(preordered, afterPublication).upcoming, false);
  assert.equal(bookBookmark(preordered, 'detail', afterPublication), 'preordered');
  assert.equal(bookBookmark(preordered, 'wishlist', afterPublication), 'preordered');
  assert.equal(bookBookmark({ ...preordered, ownership_status: 'Owned' }, 'mixed', afterPublication), 'owned');
});

test('canonical Library status takes precedence over supplementary snapshots', () => {
  const stale = { ...saved, reading_state: 'completed', completed: true, ownership_status: 'Owned' };
  const current = { ...saved, overall_status: 'Currently Reading', ownership_status: 'Borrowed' };
  assert.equal(bookBookmark(stale, 'mixed', now), 'completed');
  assert.equal(bookBookmark(stale, 'mixed', now, current), 'reading');
  assert.equal(bookBookmark(stale, 'reading', now, current), null);
  assert.equal(bookBookmark(stale, 'mixed', now, saved), 'wishlist');
  assert.equal(bookBookmark(stale, 'mixed', now, { ...saved, overall_status: 'Paused' }), null);
  assert.equal(bookBookmark({ ...stale, ownership_status: 'Pre-ordered', edition_date: '2030-03-10' },
    'wishlist', now, { ...saved, edition_date: '2030-03-08' }), null);
});

test('upcoming Wishlist sorts exact dates first and retains order status independently', () => {
  const books = [
    { ...saved, title: 'Unknown', ownership_status: 'Pre-ordered' },
    { ...saved, title: 'Partial', edition_year: 2031 },
    { ...saved, title: 'Second', edition_date: '2030-03-11' },
    { ...saved, title: 'First', edition_date: '2030-03-10' },
    { ...saved, title: 'Released', edition_date: '2030-03-08', ownership_status: 'Pre-ordered' },
    { ...saved, title: 'Owned', edition_date: '2030-03-11', overall_status: 'Owned - Unread', ownership_status: 'Owned' }
  ];
  assert.deepEqual(upcomingWishlistBooks(books, now).map(({ book }) => book.title), ['First', 'Second', 'Partial', 'Unknown']);
  assert.equal(books[4].ownership_status, 'Pre-ordered');
  assert.equal(bookActivity(books[4], now), '');
});

test('completed activity mirrors reading days and handles gaps without synthetic values', () => {
  const book = { ...saved, overall_status: 'Read', started_at: '2030-02-10', completed_at: '2030-03-04' };
  assert.ok(bookActivity(book, now).includes(readingDayCount(book.started_at, book.completed_at) + ' days reading'));
  assert.doesNotMatch(bookActivity({ ...book, started_at: null }, now), /days reading/);
  assert.match(bookActivity({ ...book, completed_at: null }, now), /Completion date unavailable/);
  assert.equal(bookActivity({ ...saved, edition_date: '2001-01-01' }, now), '');
});

test('reading stats require a recorded reading signal outside active and completed lifecycle states', () => {
  assert.equal(hasReadingStats({ ...saved, total_pages: 550 }), false);
  assert.equal(hasReadingStats({ ...saved, overall_status: 'Paused' }), false);
  assert.equal(hasReadingStats({ ...saved, overall_status: 'DNF', current_page: 17 }), true);
  assert.equal(hasReadingStats({ ...saved, overall_status: 'Currently Reading' }), true);
  assert.equal(hasReadingStats({ ...saved, overall_status: 'Read' }), true);
  assert.equal(hasReadingStats(saved, [{ started_at: '2030-01-01', ended_at: '2030-01-02' }]), true);
  assert.equal(hasReadingStats(saved, [], { logs: [{ book_id: saved.id, page: 15 }] }), true);
});

test('providers keep edition precision and leave the independent manual override untouched', () => {
  const original = { edition: 'A', publication_year: 2030, publication_date_override: '2030-05-26' };
  const month = editionPublication('2030-04', 'Open Library');
  assert.deepEqual(month, { publication_year: 2030, publication_month: 4, publication_date_source: 'Open Library' });
  assert.equal(editionPublication('April 2030', 'Open Library').publication_month, 4);
  assert.equal(editionPublication('22 April 2030', 'Open Library').publication_date, '2030-04-22');
  assert.deepEqual(editionPublication('2030-02-30', 'Google Books'), {});
  const exact = editionPublication('2030-04-02', 'Google Books');
  assert.equal(buildEditionEnrichmentPatch(original, exact, 'now').publication_date, exact.publication_date);
  assert.equal(Object.hasOwn(buildEditionEnrichmentPatch(original, exact, 'now'), 'publication_date_override'), false);
  assert.deepEqual(preferEditionPublication({ ...month, metadata_source: 'https://publisher.example/title', publication_date_source: null }, exact), {});
  const isbn13 = '9781234567897';
  const [merged] = mergeEditionCandidates([{ ...month, isbn13 }, { ...exact, isbn13 }]);
  assert.equal(merged.publication_date_source, 'Google Books');
  assert.equal(merged.publication_month, null);
});
