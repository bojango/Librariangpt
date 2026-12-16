import { test, expect } from '@playwright/test';
import { mockApp } from '../helpers/nfc-app.js';

const dark = {
  bg: '#201E1C', surface: '#2B2825', surfaceAlt: '#383430', text: '#F1EEE5',
  muted: '#C0B8AE', border: '#57514A', activeBg: '#F1EEE5', activeText: '#201E1C'
};

for (const appearance of ['light', 'dark']) {
  test(`main menu uses Reading Room controls in ${appearance}`, async ({ page }) => {
    await mockApp(page, { appearance: appearance === 'dark' ? dark : {} });
    await page.route('**/auth/v1/logout?*', route => route.fulfill({ status: 204 }));
    await page.goto('/#/library');
    const open = page.getByRole('button', { name: 'Open menu' });
    await expect(page.getByRole('button', { name: 'Add book' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Library Accuracy' })).toHaveCount(0);
    await open.click();
    const menu = page.getByRole('dialog', { name: 'Reading Room menu' });
    const close = menu.getByRole('button', { name: 'Close menu' });
    const logout = menu.getByRole('button', { name: 'Log out' });
    await expect(menu.getByRole('heading', { level: 3 })).toHaveText(['Appearance', 'Library tools', 'Test Mode', 'Log out']);
    await expect(menu.getByRole('button')).toHaveText([
      '', 'Customise appearance', 'Scan ISBN', 'Configure NFC bookmark', 'Library Accuracy', 'Turn on', 'Log out'
    ]);
    await expect(menu).toHaveCSS('background-color', appearance === 'dark' ? 'rgb(32, 30, 28)' : 'rgb(241, 238, 229)');
    const buttons = menu.locator('.btn');
    const geometry = await buttons.evaluateAll(nodes => nodes.map(node => {
      const css = getComputedStyle(node);
      return { width: node.offsetWidth, height: node.offsetHeight, radius: parseFloat(css.borderRadius), shadow: css.boxShadow, image: css.backgroundImage };
    }));
    for (const button of geometry) {
      expect(button.width).toBe(geometry[0].width);
      expect(button.height).toBeGreaterThanOrEqual(44);
      expect(button.radius).toBeGreaterThanOrEqual(12);
      expect(button.shadow).toBe('none');
      expect(button.image).toBe('none');
    }
    await expect(close).toBeFocused();
    await page.keyboard.press('Shift+Tab');
    await expect(logout).toBeFocused();
    await expect(logout).toHaveCSS('outline-style', 'solid');
    await page.keyboard.press('Escape');
    await expect(open).toBeFocused();
    await expect(menu).toHaveCount(0);

    await open.click();
    await menu.getByRole('button', { name: 'Turn on' }).click();
    await expect(menu.getByRole('heading', { name: 'Test Mode · On' })).toBeVisible();
    const disable = menu.getByRole('button', { name: 'Turn off' });
    await expect(disable).toBeVisible();
    expect(Math.round((await disable.boundingBox()).width)).toBe(geometry[0].width);
    await disable.click();
    await expect(menu.getByRole('button', { name: 'Turn on' })).toBeVisible();
    const request = page.waitForRequest('**/auth/v1/logout?*');
    await logout.click();
    await request;
    await expect(page.getByLabel('Email')).toBeVisible();
  });
}

test('legacy local and synced Terminal selections keep the saved Reading Room appearance', async ({ page }) => {
  await mockApp(page, { theme: 'terminal', appearance: { bg: '#EEE5C4' } });
  await page.route('**/rest/v1/reader_ui_preferences?*', route => route.fulfill({
    json: { selected_theme: 'terminal', appearance_overrides: { terminal: { bg: '#EEE5C4' }, 'reading-room': dark } }
  }));
  await page.goto('/#/library');
  const theme = page.locator('html');
  await expect(theme).toHaveAttribute('data-theme', 'reading-room');
  await expect.poll(() => theme.evaluate(node => node.style.getPropertyValue('--user-bg'))).toBe(dark.bg);
  await expect.poll(() => page.evaluate(() => [
    localStorage.getItem('reading-room-theme'),
    JSON.parse(localStorage.getItem('reading-room-ui-preferences-v1')).selectedTheme
  ])).toEqual(['reading-room', 'reading-room']);
  await page.getByRole('button', { name: 'Open menu' }).click();
  await page.getByRole('button', { name: 'Customise appearance' }).click();
  const editor = page.getByRole('dialog', { name: 'Customise interface' });
  await expect(editor.getByRole('radio', { name: 'Terminal' })).toHaveCount(0);
  await expect(editor.getByRole('textbox', { name: /Page background hex/ })).toHaveValue(dark.bg);
});

test('Library pull-to-refresh still reads a new snapshot', async ({ page }) => {
  await mockApp(page);
  await page.goto('/#/library');
  await expect(page.locator('.library-grid')).toBeVisible();
  const refreshed = page.waitForRequest(request => /\/v_library\?/.test(request.url()));
  await page.locator('main').evaluate(main => {
    for (const [name, y] of [['touchstart', 60], ['touchmove', 210], ['touchend', 210]]) {
      const event = new Event(name, { bubbles: true, cancelable: true });
      Object.defineProperty(event, 'touches', { value: name === 'touchend' ? [] : [{ clientX: 150, clientY: y }] });
      main.dispatchEvent(event);
    }
  });
  await refreshed;
  await expect(page.locator('[data-pull-refresh] .pull-refresh-label')).toHaveText('Pull to refresh');
});

const pathId = index => `40000000-0000-0000-0000-00000000000${index}`;
const journey = (index, title, state = 'accepted') => ({ id: pathId(index), title, state, association: 'member', description: 'An expedition reading journey.' });
const entry = (position, book_id, title, overrides = {}) => ({
  id: `entry-${position}`, position, selection: 'selected',
  book: { book_id, title, authors: 'Author', ownership_status: 'Owned', completed: false, reading_state: 'upcoming', ...overrides }
});
const codex = entry(3, 'book-1', 'The Codex', { reading_state: 'current' });
const earlier = entry(1, 'previous', 'Unfinished earlier book');
const read = entry(4, 'already-read', 'Already read', { completed: true, reading_state: 'completed' });
const riptide = entry(5, 'book-2', 'Riptide', { cover_url: '/assets/reading-room-logo.png' });
const lostCity = entry(6, null, 'The Lost City of Z', { work_key: 'lost-city-z', authors: 'David Grann', ownership_status: 'Not Owned' });
const tyrannosaur = entry(7, 'tyrannosaur', 'Tyrannosaur Canyon');
const skipped = { ...entry(8, 'skipped', 'Skipped book'), selection: 'skipped' };

async function journeyFixture(page, { memberships, summaries, details = new Map() }) {
  await mockApp(page, { bookOverrides: { title: 'The Codex' }, otherBookOverrides: { title: 'Riptide' } });
  await page.addInitScript(() => Object.defineProperty(navigator, 'onLine', { value: false }));
  const detailReads = [];
  await page.route(/\/rpc\/read_thematic_paths(?:\?|$)/, route => {
    const id = new URL(route.request().url()).searchParams.get('p_path');
    if (id) detailReads.push(id);
    return route.fulfill({ json: id ? details.get(id) ?? null : summaries });
  });
  await page.route(/\/rpc\/read_recommendation_book\?/, route => {
    const parameters = new URL(route.request().url()).searchParams;
    if (parameters.get('p_work_key') === 'lost-city-z') return route.fulfill({ json: {
      book: { ...lostCity.book, id: null, has_library_entry: false }, journeys: [memberships[0]]
    } });
    return route.fulfill({ json: { journeys: parameters.get('p_book_id') === 'book-1' ? memberships : [] } });
  });
  return detailReads;
}

test('featured journey reuses the complete Home timeline and preserves stored position and cover navigation', async ({ page }, testInfo) => {
  const path = journey(1, 'Lost Worlds & Explorers');
  const entries = [read, codex, earlier, tyrannosaur, riptide, lostCity];
  const progress = { read: 1, total: 6 };
  const detailReads = await journeyFixture(page, {
    memberships: [path], summaries: [{ ...path, progress, timeline: { entries, order_warnings: [] } }],
    details: new Map([[path.id, { ...path, progress, entries: [earlier, codex, read, riptide, lostCity, tyrannosaur] }]])
  });
  await page.goto('/#/book/book-1');
  const section = page.getByRole('region', { name: 'Journeys', exact: true });
  const title = section.getByRole('heading', { name: 'Journeys' });
  const row = section.getByRole('region', { name: 'Upcoming books in Lost Worlds & Explorers' });
  await expect(section.getByRole('article')).toHaveCount(1);
  await expect(page.locator('.reading-stats + .book-journeys + .visible-metadata')).toHaveCount(1);
  const statsFont = await page.getByRole('heading', { name: 'Reading stats' }).evaluate(heading => getComputedStyle(heading).font);
  await expect(title).toHaveCSS('font', statsFont);
  await expect(section.getByText('1 of 6 read')).toBeVisible();
  await expect(section.getByRole('progressbar')).toHaveAttribute('value', '1');
  await expect(section.getByRole('progressbar')).toHaveAttribute('max', '6');
  await expect(row.locator('.book-title')).toHaveText(['Riptide', 'The Lost City of Z', 'Tyrannosaur Canyon']);
  await expect(row.getByRole('link', { name: 'Open The Lost City of Z' })).toContainText('David Grann');
  await expect(row.getByRole('link', { name: 'Open The Lost City of Z' }).locator('.book-bookmark')).toHaveCount(0);
  await row.scrollIntoViewIfNeeded();
  await expect(row.getByRole('link', { name: 'Open Riptide' }).locator('img')).toHaveJSProperty('complete', true);
  await expect(row.getByRole('link', { name: 'Open Riptide' }).locator('img')).toHaveJSProperty('naturalWidth', 192);
  await expect(row.getByRole('link', { name: 'Open The Lost City of Z' }).locator('.cover-fallback')).toBeVisible();
  if (testInfo.project.name === 'iphone') {
    const shelf = await row.boundingBox();
    const dock = await page.getByRole('navigation', { name: 'Main navigation' }).boundingBox();
    expect(shelf.y + shelf.height).toBeLessThan(dock.y);
    expect(await row.evaluate(node => node.scrollWidth > node.clientWidth)).toBe(true);
    await row.evaluate(node => { node.scrollLeft = node.scrollWidth; });
    await expect.poll(() => row.evaluate(node => node.scrollLeft)).toBeGreaterThan(0);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  }
  expect(detailReads).toEqual([]);
  await row.getByRole('link', { name: 'Open The Lost City of Z' }).press('Enter');
  await expect(page).toHaveURL(/#\/book\/catalogue%3Alost-city-z$/);
  await expect(page.getByRole('heading', { name: 'The Lost City of Z', exact: true })).toBeVisible();
  await expect(page.getByRole('link', { name: 'Open Tyrannosaur Canyon' })).toBeVisible();
  await page.getByRole('link', { name: 'Lost Worlds & Explorers', exact: true }).click();
  await expect(page).toHaveURL(new RegExp(path.id + '$'));
  await expect(page.getByRole('heading', { level: 1, name: path.title })).toBeVisible();
});

test('multiple memberships use full orders where needed and completed or unrelated books have no empty shelves', async ({ page }) => {
  const active = journey(1, 'Lost Worlds & Explorers');
  const paused = journey(2, 'Other Expedition', 'paused');
  const completed = journey(3, 'Completed Expedition');
  const detailReads = await journeyFixture(page, {
    memberships: [active, paused, completed],
    summaries: [
      { ...active, progress: { read: 1, total: 4 }, timeline: { entries: [read, codex, tyrannosaur] } },
      { ...paused, progress: { read: 0, total: 2 } },
      { ...completed, progress: { read: 2, total: 2 } }
    ],
    details: new Map([
      [active.id, { progress: { read: 1, total: 4 }, entries: [codex, read, riptide, tyrannosaur, skipped] }],
      [paused.id, { progress: { read: 0, total: 2 }, entries: [codex, lostCity] }]
    ])
  });
  await page.goto('/#/book/book-1');
  const section = page.getByRole('region', { name: 'Journeys', exact: true });
  await expect(section.getByRole('article')).toHaveCount(3);
  await expect(section.getByRole('progressbar')).toHaveCount(3);
  await expect(section.getByRole('region', { name: `Upcoming books in ${active.title}` }).locator('.book-title'))
    .toHaveText(['Riptide', 'Tyrannosaur Canyon']);
  await expect(section.getByRole('region', { name: `Upcoming books in ${paused.title}` }).locator('.book-title')).toHaveText(['The Lost City of Z']);
  await expect(section.getByText('2 of 2 read')).toBeVisible();
  await expect(section.getByRole('region', { name: `Upcoming books in ${completed.title}` })).toHaveCount(0);
  expect(detailReads.sort()).toEqual([active.id, paused.id]);
  await section.getByRole('link', { name: 'Open Riptide' }).click();
  await expect(page.getByRole('heading', { name: 'Riptide', exact: true })).toBeVisible();
  await expect(section).toHaveCount(0);
  expect(detailReads.sort()).toEqual([active.id, paused.id]);
});
