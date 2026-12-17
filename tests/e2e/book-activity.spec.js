import { test, expect } from '@playwright/test';
import { join } from 'node:path';
import { api, mockApp } from '../helpers/nfc-app.js';

const future = { overall_status: 'Wishlist', ownership_status: 'Not Owned', edition_date: '2095-04-17', edition_year: 2095 };
const complete = { overall_status: 'Read', ownership_status: 'Owned', started_at: '2026-10-14', completed_at: '2026-10-20' };
const fixtureCover = '<svg xmlns="http://www.w3.org/2000/svg" width="400" height="600"><rect width="400" height="600" fill="#545b50"/></svg>';

async function bookFixture(page, overrides = {}) {
  const result = await mockApp(page, { bookOverrides: { ...future, current_page: null, total_pages: null, cover_url: '/activity-test-cover.svg', ...overrides } });
  await page.route('**/activity-test-cover.svg', route => route.fulfill({ contentType: 'image/svg+xml', body: fixtureCover }));
  return result;
}

function json(route, value) {
  return route.fulfill({ status: 200, json: value, headers: { 'access-control-allow-origin': '*' } });
}

test('Home suppresses redundant bookmarks while Library, details and journeys show the primary status', async ({ page }) => {
  const codex = { ...complete, title: 'The Codex' };
  const riptide = { title: 'Riptide', overall_status: 'Currently Reading', ownership_status: 'Owned' };
  await mockApp(page, { bookOverrides: codex, otherBookOverrides: riptide });
  const path = {
    id: '40000000-0000-0000-0000-000000000001', title: 'Expedition reads', state: 'accepted',
    progress: { read: 1, total: 2 },
    entries: [
      { id: 'first', book: { book_id: 'book-1', title: codex.title, reading_state: 'current' } },
      { id: 'second', book: { book_id: 'book-2', title: riptide.title, reading_state: 'completed', completed: true } }
    ]
  };
  await page.route(/\/rpc\/read_thematic_paths(?:\?|$)/, route => json(route,
    new URL(route.request().url()).searchParams.has('p_path') ? path : [{ ...path, timeline: { entries: path.entries } }]));

  await page.goto('/#/home');
  const finished = page.locator('section').filter({ has: page.getByRole('heading', { name: 'Recently finished', exact: true }) });
  await expect(finished.getByRole('button', { name: 'Open The Codex' })).toBeVisible();
  await expect(finished.locator('.book-bookmark')).toHaveCount(0);
  const current = page.locator('[data-current-card="book-2"]');
  await expect(current).toBeVisible();
  await expect(current.locator('.book-bookmark')).toHaveCount(0);
  const timeline = page.getByRole('region', { name: 'Browse reading journey' });
  await expect(timeline.locator('.book-bookmark')).toHaveCount(2);
  await expect(timeline.locator('[data-cover-book-id="book-1"] .book-bookmark')).toHaveAttribute('aria-label', 'Completed');
  await expect(timeline.locator('[data-cover-book-id="book-2"] .book-bookmark')).toHaveAttribute('aria-label', 'Currently reading');

  await page.getByRole('link', { name: /View journey/ }).click();
  await expect(page.getByRole('heading', { name: path.title })).toBeVisible();
  await expect(page.locator('[data-cover-book-id="book-2"] .book-bookmark')).toHaveAttribute('aria-label', 'Currently reading');

  await page.goto('/#/library');
  const readingCard = page.getByRole('button', { name: 'Open Riptide' });
  const finishedCard = page.getByRole('button', { name: 'Open The Codex' });
  await expect(readingCard.locator('.book-bookmark')).toHaveAttribute('aria-label', 'Currently reading');
  await expect(finishedCard.locator('.book-bookmark')).toHaveAttribute('aria-label', 'Completed');
  await page.getByRole('button', { name: 'Read', exact: true }).click();
  await expect(finishedCard).toBeVisible();
  await expect(finishedCard.locator('.book-bookmark')).toHaveCount(0);
  await finishedCard.click();
  await expect(page.locator('.detail-header > .cover .book-bookmark')).toHaveAttribute('aria-label', 'Completed');
});

test('changing ownership updates bookmarks without reloading the page', async ({ page }) => {
  const book = { ...future, title: 'Future Fixture' };
  await mockApp(page, { bookOverrides: book });
  await page.route('**/rpc/set_library_status', async route => {
    const { p_status, p_ownership } = route.request().postDataJSON();
    Object.assign(book, { overall_status: p_status, ownership_status: p_ownership });
    await json(route, {});
  });
  await page.goto('/#/book/book-1');
  const bookmark = page.locator('.detail-header > .cover .book-bookmark');
  await expect(bookmark).toHaveAttribute('aria-label', 'Upcoming release');
  await page.getByRole('button', { name: 'Change library status from Wishlist' }).click();
  await page.getByRole('button', { name: 'Pre-ordered', exact: true }).click();
  await expect(bookmark).toHaveAttribute('aria-label', 'Pre-ordered');
  await page.locator('.bottom-nav [data-route="wishlist"]').click();
  await expect(page.locator('.wishlist-upcoming .book-bookmark')).toHaveAttribute('aria-label', 'Pre-ordered');
});

test('activity and bookmark render once between pills and ratings at narrow sizes', async ({ page }) => {
  await bookFixture(page, { ownership_status: 'Pre-ordered' });
  for (const width of [320, 375, 390]) {
    await page.setViewportSize({ width, height: 850 });
    await page.goto('/#/book/book-1');
    const detail = page.locator('[data-library-detail="ready"]');
    await expect(detail.locator('.book-bookmark')).toHaveAttribute('aria-label', 'Pre-ordered');
    await expect(detail.locator('.meta + .book-activity + .rating-primary-row')).toBeVisible();
    await expect(detail.locator('.book-activity-label')).toHaveText(/Upcoming release • Pre-ordered/i);
    await expect(detail.locator('.book-activity-date')).toHaveText('17th April 2095');
    expect(await detail.locator('.book-activity-date > span').evaluate(node => node.getClientRects().length)).toBe(1);
    await expect(detail.locator('.reading-stats')).toHaveCount(0);
    const cover = detail.locator('.cover').first();
    const ribbon = await cover.locator('.book-bookmark').boundingBox();
    const art = await cover.boundingBox();
    expect(Math.abs(ribbon.y - art.y)).toBeLessThan(1);
    expect((art.x + art.width - ribbon.x - ribbon.width) / art.width).toBeCloseTo(.07, 2);
    expect(await detail.locator('.book-activity-label').evaluate(element =>
      element.scrollWidth <= element.clientWidth && document.documentElement.scrollWidth <= document.documentElement.clientWidth
    )).toBe(true);
  }
});

test('Wishlist separates unreleased editions, keeps released pre-orders and preserves card navigation', async ({ page }) => {
  await mockApp(page);
  const books = [
    { ...future, id: 'unknown', title: 'Unknown', authors: 'Test Author', ownership_status: 'Pre-ordered' },
    { ...future, id: 'second', title: 'Second', authors: 'Test Author', edition_date: '2095-05-18' },
    { ...future, id: 'first', title: 'First', authors: 'Test Author', ownership_status: 'Pre-ordered' },
    { ...future, id: 'released', title: 'Released', authors: 'Test Author', ownership_status: 'Pre-ordered', edition_date: '2020-01-01' },
    { ...future, id: 'published', title: 'Published', authors: 'Test Author', edition_date: '2020-01-01' }
  ];
  books[0].edition_date = null;
  books[0].edition_year = null;
  await page.route(api + '/rest/v1/v_library?*', route => {
    const id = new URL(route.request().url()).searchParams.get('id')?.slice(3);
    return json(route, id ? books.find(book => book.id === id) : books);
  });
  await page.goto('/#/wishlist');
  const upcoming = page.locator('.wishlist-upcoming');
  await expect(upcoming.locator('.book-title')).toHaveText(['First', 'Second', 'Unknown']);
  await expect(upcoming.locator('.book-bookmark')).toHaveCount(2);
  await expect(page.locator('.library-grid .book-title')).toHaveText(['Published', 'Released']);
  await upcoming.getByRole('button', { name: 'Open First', exact: true }).click();
  await expect(page.locator('.book-activity')).toContainText(/Pre-ordered/i);
  await page.goBack();
  await expect(upcoming).toBeVisible();
  await page.locator('[data-library-search]').fill('Released');
  await expect(upcoming).toHaveCount(0);
  await page.getByRole('button', { name: 'Open Released' }).click();
  await expect(page.locator('.book-bookmark')).toHaveAttribute('aria-label', 'Pre-ordered');
  await expect(page.locator('.book-activity')).toHaveCount(0);
});

test('Progress moves above ratings and keeps the existing editing controls', async ({ page }) => {
  await mockApp(page);
  await page.goto('/#/book/book-1');
  await expect(page.locator('.progress-section')).toHaveCount(1);
  await expect(page.locator('.meta + .progress-section + .rating-primary-row')).toBeVisible();
  const progress = page.locator('.progress-section');
  await expect(progress.locator('.progress-meta')).toContainText('Page 273 of 364');
  await progress.getByRole('button', { name: 'Update progress' }).click();
  await expect(page.locator('#modal-root').getByRole('button', { name: 'Save progress' })).toBeVisible();
});

test('completed, missing history, and published unread activities render with appropriate stats', async ({ page }) => {
  await mockApp(page);
  let book = { ...complete, id: 'book-1', title: 'Completed Fixture' };
  await page.route(api + '/rest/v1/v_library?*', route => {
    const id = new URL(route.request().url()).searchParams.get('id');
    return json(route, id ? book : [book]);
  });
  await page.goto('/#/book/book-1');
  await expect(page.locator('.book-activity')).toContainText('6 days reading');
  await expect(page.locator('.book-bookmark')).toHaveAttribute('aria-label', 'Completed');
  await expect(page.locator('.reading-stats')).toBeVisible();
  book = { ...book, started_at: null, completed_at: null };
  await page.reload();
  await expect(page.locator('.book-activity')).toContainText('Completion date unavailable');
  book = { id: 'book-1', title: 'Owned Unread', overall_status: 'Owned - Unread', ownership_status: 'Owned' };
  await page.reload();
  await expect(page.locator('[data-library-detail="ready"] h1')).toHaveText('Owned Unread');
  await expect(page.locator('.book-activity, .reading-stats, .book-bookmark')).toHaveCount(0);
});

test('edition date override persists and clearing uses the current automatic date', async ({ page }) => {
  await bookFixture(page);
  const edition = { id: 'edition-1', publication_date: future.edition_date, publication_year: future.edition_year };
  const writes = [];
  await page.route(api + '/rest/v1/**', route => {
    const request = route.request();
    const url = new URL(request.url());
    if (url.pathname.endsWith('/editions')) return json(route, [edition]);
    if (url.pathname.endsWith('/admin_edit_book')) {
      const payload = request.postDataJSON();
      writes.push(payload.p_edition);
      edition.publication_date_override = payload.p_edition.publication_date_override || null;
      return json(route, {});
    }
    if (url.pathname.endsWith('/v_library')) {
      const book = { ...future, id: 'book-1', title: 'Editions Fixture', display_edition_id: edition.id,
        edition_date: edition.publication_date, edition_date_override: edition.publication_date_override };
      return json(route, url.searchParams.has('id') ? book : [book]);
    }
    return route.fallback();
  });
  await page.goto('/#/book/book-1');
  const openEditor = async () => {
    await page.locator('.metadata-accordion > summary').click();
    await page.getByRole('button', { name: 'Edit book settings' }).click();
    await page.locator('#book-admin-form summary').getByText('Book & edition details').click();
  };
  await openEditor();
  const date = page.locator('[name="edition_publication_date"]');
  await date.fill('2095-05-01');
  await page.getByRole('button', { name: 'Save changes' }).click();
  await expect(page.locator('.book-activity-date')).toHaveText('1st May 2095');
  await page.reload();
  await expect(page.locator('.book-activity-date')).toHaveText('1st May 2095');
  edition.publication_date = '2095-04-19';
  await page.reload();
  await expect(page.locator('.book-activity-date')).toHaveText('1st May 2095');
  await openEditor();
  await expect(date).toHaveValue('2095-05-01');
  await date.fill('');
  await page.getByRole('button', { name: 'Save changes' }).click();
  await expect(page.locator('.book-activity-date')).toHaveText('19th April 2095');
  expect(writes).toEqual([{ publication_date_override: '2095-05-01' }, { publication_date_override: '' }]);
});

test('capture approved activity states using an isolated fixture', async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== 'iphone' || !process.env.BOOK_ACTIVITY_SCREENSHOTS, 'Explicit iPhone screenshot run');
  await page.setViewportSize({ width: 390, height: 820 });
  const visual = JSON.parse(process.env.BOOK_ACTIVITY_SCREENSHOTS_DATA);
  for (const [filename, book] of Object.entries(visual)) {
    await mockApp(page, { bookOverrides: { ...book, current_page: book.current_page ?? null, total_pages: book.total_pages ?? null } });
    if (book.cover_url?.startsWith(api)) await page.route(book.cover_url, route => route.continue());
    if (book.public_rating_5) {
      await page.route(api + '/rest/v1/public_ratings?*', route => json(route, [{
        provider: 'Goodreads', rating_5: book.public_rating_5, rating_count: book.public_rating_count
      }]));
    }
    await page.goto('/#/book/book-1');
    await expect(page.locator('[data-library-detail="ready"] h1')).toHaveText(book.title);
    if (book.ownership_status === 'Pre-ordered') await expect(page.locator('.book-activity-label')).toHaveText(/Pre-ordered/i);
    if (book.overall_status === 'Currently Reading') await expect(page.locator('.progress-section')).toBeVisible();
    await expect(page.locator('.rating-primary-row')).toBeVisible();
    await expect.poll(() => page.locator('.detail-header > .cover img').evaluate(img => img.naturalWidth)).toBeGreaterThan(0);
    await page.screenshot({ path: join(process.env.BOOK_ACTIVITY_SCREENSHOTS, filename + '.png'), animations: 'disabled' });
  }
});
