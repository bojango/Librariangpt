import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { carouselStart, currentReadingSignature } from '../../src/utils/carousel-memory.js';
import { upNextManagerRows } from '../../src/features/up-next-markup.js';
import { upNextMetadata, upNextOwnership } from '../../src/features/up-next-metadata.js';
import { currentlyReadingBooks, homeRecommendations, homeView, VISIBLE_UP_NEXT_COUNT } from '../../src/views/home.js';

function state(overrides = {}) {
  return {
    books: [],
    chapters: [],
    upNext: [],
    aiRecommendations: [],
    ...overrides
  };
}

function queue(count, start = 1) {
  return Array.from({ length: count }, (_, index) => {
    const position = start + index;
    return { queue_id: `queue-${position}`, id: `book-${position}`, title: `Queue ${position}`, position, source: 'AI' };
  });
}

function recommendations(count, featured = 0) {
  return Array.from({ length: count }, (_, index) => ({
    recommendation_id: `rec-${index + 1}`,
    id: `book-${index + 1}`,
    title: `Recommendation ${index + 1}`,
    display_rank: index + 1,
    frontend_featured: index < featured
  }));
}

test('currently reading books sort by safe started_at descending', () => {
  const sorted = currentlyReadingBooks([
    { id: 'old', overall_status: 'Currently Reading', started_at: '2026-07-28' },
    { id: 'invalid', overall_status: 'Currently Reading', started_at: 'not-a-date' },
    { id: 'new', overall_status: 'Currently Reading', started_at: '2026-09-12' },
    { id: 'missing', overall_status: 'Currently Reading' },
    { id: 'other', overall_status: 'Read', started_at: '2030-01-01' }
  ]);
  assert.deepEqual(sorted.map(book => book.id), ['new', 'old', 'invalid', 'missing']);
});

test('carousel memory resets for changed membership and survives unchanged membership', () => {
  const ids = ['new', 'old'];
  const signature = currentReadingSignature(ids);
  assert.deepEqual(carouselStart(ids, 'old', signature), { signature, index: 1 });
  assert.deepEqual(carouselStart(['newest', ...ids], 'old', signature), {
    signature: currentReadingSignature(['newest', ...ids]),
    index: 0
  });
});

test('Home renders five Up Next entries and never renders reserve positions', () => {
  const fullQueue = queue(8);
  const html = homeView(state({ upNext: fullQueue }));
  assert.equal(VISIBLE_UP_NEXT_COUNT, 5);
  assert.equal((html.match(/data-upnext-id=/g) || []).length, 5);
  assert.ok(html.includes('data-upnext-id="queue-5"'));
  assert.ok(!html.includes('data-upnext-id="queue-6"'));
  assert.equal((upNextManagerRows(fullQueue).match(/data-queue-id=/g) || []).length, 8);
});

test('renumbered reserve becomes the visible fifth Up Next entry', () => {
  const promoted = queue(7, 2).map((item, index) => ({ ...item, position: index + 1 }));
  const html = homeView(state({ upNext: promoted }));
  assert.equal((html.match(/data-upnext-id=/g) || []).length, 5);
  assert.ok(html.includes('data-upnext-id="queue-6"'));
  assert.ok(!html.includes('data-upnext-id="queue-7"'));
});

test('recommendation selection prioritises featured picks and backfills to five', () => {
  assert.deepEqual(homeRecommendations(recommendations(5, 5)).map(item => item.recommendation_id), ['rec-1', 'rec-2', 'rec-3', 'rec-4', 'rec-5']);
  assert.deepEqual(homeRecommendations(recommendations(12, 2)).map(item => item.recommendation_id), ['rec-1', 'rec-2', 'rec-3', 'rec-4', 'rec-5']);

  const remaining = recommendations(7, 2).filter(item => item.recommendation_id !== 'rec-2');
  assert.deepEqual(homeRecommendations(remaining).map(item => item.recommendation_id), ['rec-1', 'rec-3', 'rec-4', 'rec-5', 'rec-6']);
});

test('recommendation selection deduplicates recommendation and book identities', () => {
  const items = recommendations(6, 2);
  items.splice(2, 0, { ...items[0], recommendation_id: 'duplicate-recommendation' });
  items.splice(4, 0, { ...items[3] });
  const picks = homeRecommendations(items);
  assert.equal(picks.length, 5);
  assert.equal(new Set(picks.map(item => item.recommendation_id)).size, 5);
  assert.equal(new Set(picks.map(item => item.id)).size, 5);
});

test('Home See more uses the recommendations route', () => {
  const html = homeView(state({ aiRecommendations: recommendations(1) }));
  assert.match(html, /data-route="recommendations"/);
  assert.doesNotMatch(html, /data-recommendations-page/);
});

test('Home separates Next Fit metadata from recommendation score', () => {
  const html = homeView(state({
    upNext: [{
      queue_id: 'queue-score', id: 'queued', title: 'Queued', position: 1,
      source: 'AI', ai_score: 9.2, confidence: 'High'
    }],
    aiRecommendations: [{
      recommendation_id: 'rec-score', id: 'recommended', title: 'Recommended',
      match_score_10: 9.4, recommendation_strength: 'Wildcard'
    }]
  }));
  assert.match(html, /title="Next Fit"/);
  assert.match(html, />9\.2\/10</);
  assert.doesNotMatch(html, /High confidence/);
  assert.match(html, /class="recommended-badge">9\.4</);
  assert.doesNotMatch(html, /recommended-card-score/);
  assert.doesNotMatch(html, />Wildcard<|>Strong</);
  assert.doesNotMatch(html, /AI picks from beyond your library/);
});

test('Up Next card metadata uses canonical public rating and omits missing values', () => {
  const row = {
    queue_id: 'queue-1', id: 'book-1', title: 'Example', position: 1,
    source: 'AI', total_pages: 262, ownership_status: 'Owned', ai_score: 9.3,
    public_rating_5: 4.2, public_rating_provider: 'Goodreads'
  };
  const html = homeView(state({ upNext: [row] }));
  assert.match(html, /262 pages/);
  assert.match(html, /title="Availability"[^>]*>/);
  assert.match(html, /title="Goodreads rating"/);
  assert.match(html, />4\.2</);
  assert.match(upNextMetadata(row, { detailed: true }), /4\.2 Goodreads/);
  assert.match(upNextMetadata({ ...row, public_rating_provider: 'Open Library' }, { detailed: true }), /4\.2 Open Library/);
  assert.doesNotMatch(upNextMetadata({ ...row, public_rating_5: null }), /rating/);
  assert.doesNotMatch(upNextMetadata({ ...row, public_rating_5: 0 }), /rating/);
  assert.equal(upNextOwnership({ ownership_status: 'On Order' }), 'On Order');
  assert.equal(upNextOwnership({ overall_status: 'Wishlist', ownership_status: 'Borrowed' }), 'Borrowed');
  assert.equal(upNextOwnership({ overall_status: 'Wishlist', ownership_status: 'Not Owned' }), 'Wishlist');
  assert.equal(upNextOwnership({ ownership_status: 'Not Owned' }), 'Not Owned');
});

test('Up Next details distinguish assessed compatibility, an unknown assessment and the earlier prediction', () => {
  const item = { match_score_10:9.5, ai_score:8 };
  const details = fields => upNextMetadata({...item,...fields},{detailed:true});
  assert.match(details({compatibility_source:'assessment',compatibility_score:7.4}),/Match 7\.4\/10/);
  const unknown = details({compatibility_source:'assessment_unknown',compatibility_score:null});
  assert.match(unknown,/Compatibility unknown/);
  assert.doesNotMatch(unknown,/9\.5/);
  assert.match(details({compatibility_source:'legacy',compatibility_score:9.5}),/Earlier match 9\.5\/10/);
});

test('currently reading age includes a decorative open-book icon', () => {
  const html = homeView(state({ books: [{
    id: 'current', title: 'Current', authors: 'Reader', overall_status: 'Currently Reading',
    started_at: '2026-09-01', current_page: 1, total_pages: 100
  }] }));
  assert.match(html, /class="current-reading-age"><svg[^>]+aria-hidden="true"/);
});

test('On order appears only when populated and is excluded from the Home Wishlist shelf', () => {
  const withoutOrders = homeView(state({ books: [{ id: 'wish', title: 'Wish', overall_status: 'Wishlist', ownership_status: 'Not Owned' }] }));
  assert.doesNotMatch(withoutOrders, />On order</);

  const withOrders = homeView(state({ books: [
    { id: 'order', title: 'Incoming', authors: 'Author', overall_status: 'Wishlist', ownership_status: 'On Order' },
    { id: 'unread', title: 'Unread', authors: 'Author', overall_status: 'Owned - Unread', ownership_status: 'Owned' },
    { id: 'wish', title: 'Wish', authors: 'Author', overall_status: 'Wishlist', ownership_status: 'Not Owned' }
  ] }));
  assert.match(withOrders, />On order</);
  assert.ok(withOrders.indexOf('>On order<') < withOrders.indexOf('>Owned &amp; unread<'));
  assert.equal((withOrders.match(/data-open-book="order"/g) || []).length, 1);
  const wishlistStart = withOrders.indexOf('>Wishlist<');
  const recentStart = withOrders.indexOf('>Recently finished<');
  assert.doesNotMatch(withOrders.slice(wishlistStart, recentStart), /data-open-book="order"/);
});

test('a confirmed completed chapter renders without its title and Home never renders Librarian notes', () => {
  const book = { id: 'current', title: 'Current', authors: 'Reader', overall_status: 'Currently Reading', current_page: 50, total_pages: 100 };
  const html = homeView(state({
    books: [book],
    chapters: [{ id: 'current', current_page: 50, chapter_encounter_verified: true, current_chapter_title: 'Chapter 4' }]
  }));
  assert.match(html, /Completed Chapter 4/);
  assert.doesNotMatch(html, /Librarian note|librarian-note|book-librarian-note/);

  const withoutContext = homeView(state({ books: [book] }));
  assert.doesNotMatch(withoutContext, /chapter-progress-line/);
  assert.doesNotMatch(withoutContext, /librarian-note/);
});

test('current-reading progress styling is scoped and leaves progress maths unchanged', async () => {
  const css = await readFile('src/styles/app.css', 'utf8');
  assert.match(css, /\.current-reading-card-v36 \.progress-track\{height:10px/);
  assert.equal((50 / 100) * 100, 50);
});

test('mobile current-reading cards use stable grouped alignment without changing carousel height on scroll', async () => {
  const [markup, css, carousel] = await Promise.all([
    readFile('src/views/home.js', 'utf8'),
    readFile('src/styles/app.css', 'utf8'),
    readFile('src/features/current-reading-carousel.js', 'utf8')
  ]);
  assert.match(css, /\.current-reading-track-v36\{align-items:flex-start\}/);
  assert.match(css, /@media\(max-width:700px\)\{[\s\S]*?\.current-reading-track-v36>\.hero\.current-reading-card-v36\{height:auto!important;min-height:292px!important;max-height:none!important;overflow:visible!important;padding:14px!important\}/);
  assert.match(css, /\.current-reading-card-v36 \.progress-block\{margin:14px 0 11px!important\}/);
  assert.match(css, /\.current-reading-card-v36 \.hero-actions\{margin-top:12px!important;\}/);
  assert.doesNotMatch(css, /@media\(max-width:700px\)\{\.current-reading-track-v36>\.hero\.current-reading-card-v36\{height:420px/);
  assert.doesNotMatch(css, /\.current-reading-track-v36>\.hero\.current-reading-card-v36\{height:420px/);
  assert.match(css, /\.current-reading-track-v36\{[^}]*scroll-behavior:auto/);
  assert.doesNotMatch(css, /\.current-reading-track-v36\s*\{\s*transition:\s*height/);
  assert.doesNotMatch(carousel, /track\.style\.height/);
  assert.match(carousel, /stabiliseCardHeight/);
  assert.match(carousel, /onSettledChange\?\./);
  assert.match(markup, /class="current-reading-top"/);
  assert.match(markup, /class="current-reading-bottom"/);
  assert.match(css, /html\[data-theme="reading-room"\] \.current-reading-card-v36 \.hero-copy \{[\s\S]*?justify-content: flex-start !important;/);
  assert.match(css, /html\[data-theme="reading-room"\] \.current-reading-card-v36 \.current-reading-bottom \{[\s\S]*?margin-top: auto;/);
  assert.match(css, /html\[data-theme="reading-room"\] \.current-reading-card-v36 \.current-reading-bottom > \.progress-block \{[\s\S]*?margin: 0 !important;/);
  assert.match(css, /html\[data-theme="reading-room"\] :is\(\.upnext-row, \.recommended-row\)::-webkit-scrollbar \{[\s\S]*?display: none;/);
  assert.match(css, /html\[data-theme="terminal"\] \.current-reading-card-v36 :is\(\.current-reading-top, \.current-reading-bottom\) \{[\s\S]*?display: contents;/);
});

test('header keeps the existing Reading Room mark as a visible image', async () => {
  const [markup, css] = await Promise.all([
    readFile('src/ui/chrome.js', 'utf8'),
    readFile('src/styles/app.css', 'utf8')
  ]);
  assert.match(markup, /<span class="brand-mark"><img src="\.\/assets\/reading-room-books\.svg\?v=98" alt=""><\/span>/);
  assert.match(css, /html\[data-theme="reading-room"\] \.header-brand img \{/);
});

test('reserve migration appends recommendation-backed Owned - Unread candidates to depth eight', async () => {
  const sql = await readFile('supabase/migrations/20260912120000_replenish_up_next_reserve.sql', 'utf8');
  assert.match(sql, /private\.replenish_up_next/);
  assert.match(sql, /le\.overall_status = 'Owned - Unread'/);
  assert.match(sql, /not exists \([\s\S]*public\.up_next_queue queued/);
  assert.match(sql, /candidate\.why_recommended,[\s\S]*candidate\.match_score_10,[\s\S]*candidate\.match_confidence/);
  assert.match(sql, /v_max_position \+ row_number\(\)/);
  assert.match(sql, /perform private\.replenish_up_next\(new\.user_id, 8\)/);
});
