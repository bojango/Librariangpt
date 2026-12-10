import { test, expect } from '@playwright/test';
import { createServer } from 'node:http';
import { api, mockApp } from '../helpers/nfc-app.js';

function json(route, value, status = 200) {
  return route.fulfill({ status, json: value, headers: { 'access-control-allow-origin': '*' } });
}

test('password sign-in releases the auth lock and loads the private library', async ({ page }) => {
  await mockApp(page, { authenticated: false });
  const user = { id: '10000000-0000-0000-0000-000000000001', aud: 'authenticated', role: 'authenticated', email: 'fixture@example.test' };
  await page.addInitScript(email => {
    const forms = new Set();
    const observer = new MutationObserver(() => {
      const form = document.querySelector('#auth-form');
      if (!form || forms.has(form)) return;
      forms.add(form);
      // Enter a value as soon as the first form is rendered, before deferred auth notifications.
      if (forms.size === 1) form.querySelector('input[type=email]').value = email;
    });
    observer.observe(document, { childList: true, subtree: true });
  }, user.email);
  const expires_at = Math.floor(Date.now() / 1000) + 3600;
  const encode = value => Buffer.from(JSON.stringify(value)).toString('base64url');
  const access_token = `${encode({ alg: 'HS256' })}.${encode({ sub: user.id, exp: expires_at })}.fixture`;
  await page.route('**/auth/v1/token?grant_type=password', route => json(route, {
    user, access_token, expires_at, expires_in: 3600, refresh_token: 'fixture', token_type: 'bearer'
  }));
  await page.goto('/');
  await page.getByLabel('Password').fill('fixture-password');
  await expect(page.getByLabel('Email')).toHaveValue(user.email);
  const tokenRequest = page.waitForRequest('**/auth/v1/token?grant_type=password');
  await page.locator('#auth-form').getByRole('button', { name: 'Sign in' }).click();
  expect((await tokenRequest).postDataJSON().email).toBe(user.email);
  await expect(page.locator('#app')).toHaveAttribute('data-route-view', 'home');
  await expect(page.getByRole('heading', { name: 'NFC Test Book', exact: true })).toBeVisible();
  await page.reload();
  await expect(page.getByRole('heading', { name: 'NFC Test Book', exact: true })).toBeVisible();
});

test('Home and the committed queue render before a slow planner, then reconcile', async ({ page }) => {
  await mockApp(page);
  let releasePlanner;
  const planner = new Promise(resolve => { releasePlanner = resolve; });
  const requested = [];
  await page.route(`${api}/rest/v1/**`, async route => {
    const key = new URL(route.request().url()).pathname.split('/').at(-1);
    requested.push(key);
    if (key === 'refresh_up_next') await planner;
    await route.fallback();
  });
  await page.goto('/', { waitUntil: 'domcontentloaded' });
  try {
    await expect.poll(() => requested.includes('refresh_up_next') && requested.includes('v_library')).toBe(true);
    expect(requested).toContain('v_up_next_contextual');
    await expect(page.getByRole('heading', { name: 'NFC Test Book' })).toBeVisible();
    expect(requested.filter(key => key === 'v_up_next_contextual')).toHaveLength(1);
    expect(requested.indexOf('v_up_next_contextual')).toBeLessThan(requested.indexOf('refresh_up_next'));
  } finally {
    releasePlanner();
  }
  await expect(page.locator('#app')).toHaveAttribute('data-route-view', 'home');
  await expect.poll(() => requested.filter(key => key === 'v_up_next_contextual')).toHaveLength(2);
  expect(requested.filter(key => key === 'refresh_up_next' || key === 'v_library' || key === 'v_up_next_contextual').sort())
    .toEqual(['refresh_up_next', 'v_library', 'v_up_next_contextual', 'v_up_next_contextual']);
});

test('a failed startup read offers retry and never presents the claim form', async ({ page }) => {
  await mockApp(page);
  let libraryReads = 0;
  let releaseRecovery;
  const recovery = new Promise(resolve => { releaseRecovery = resolve; });
  await page.route('**/rest/v1/v_library?*', async route => {
    libraryReads += 1;
    if (libraryReads === 2) await recovery;
    return libraryReads <= 3 ? json(route, { message: 'Library temporarily unavailable' }, 503) : route.fallback();
  });
  await page.goto('/');
  try {
    await expect.poll(() => libraryReads).toBe(2);
    await expect(page.getByRole('button', { name: 'Retry', exact: true })).toHaveCount(0);
    await expect(page.getByRole('heading', { name: 'Claim your library.' })).toHaveCount(0);
  } finally {
    releaseRecovery();
  }
  await expect(page.getByRole('heading', { name: 'Could not load library' })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Claim your library.' })).toHaveCount(0);
  await expect.poll(() => libraryReads).toBe(2);
  await page.getByRole('button', { name: 'Retry', exact: true }).click();
  await expect.poll(() => libraryReads).toBe(3);
  await expect(page.getByRole('button', { name: 'Retry', exact: true })).toBeEnabled();
  await page.getByRole('button', { name: 'Retry', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'NFC Test Book' })).toBeVisible();
  expect(libraryReads).toBe(4);
});

test('startup retries a failed signed-in bootstrap once before offering manual retry', async ({ page }) => {
  await mockApp(page);
  let libraryReads = 0;
  await page.route('**/rest/v1/v_library?*', route => {
    libraryReads += 1;
    return libraryReads === 1 ? json(route, { message: 'First request failed' }, 503) : route.fallback();
  });
  await page.goto('/');
  await expect(page.getByRole('heading', { name: 'NFC Test Book' })).toBeVisible();
  expect(libraryReads).toBe(2);
});

test('invalid progress is blocked and a failed atomic save can be retried with the same values', async ({ page }) => {
  await mockApp(page, { bookOverrides: { title: 'The Codex', current_page: 87, total_pages: 423, reading_total_pages: 423, edition_page_count: 432, country: 'nyu', language: 'eng' } });
  const saves = [];
  await page.route('**/rpc/save_reading_progress', route => {
    saves.push(route.request().postDataJSON());
    if (saves.length === 1) return json(route, { message: 'Offline fixture' }, 503);
    return json(route, { page: 430, total_pages: 432 });
  });
  await page.goto('/#/book/book-1');
  const details = page.locator('.visible-metadata');
  await expect(details).toContainText('Reading pages423');
  await expect(details).toContainText('Edition pages (unverified)432');
  await expect(details).toContainText('New York, United States');
  await details.screenshot({ path: test.info().outputPath('codex-book-details.png') });
  await page.locator('[data-progress]').first().click();
  const current = page.getByLabel('Current page', { exact: true });
  const total = page.getByLabel('Reading target (pages)', { exact: true });
  const save = page.getByRole('button', { name: 'Save progress', exact: true });
  await current.fill('430');
  await save.click();
  expect(saves).toHaveLength(0);
  await total.fill('432');
  await save.click();
  await expect(page.locator('#toast')).toHaveText('Offline fixture');
  await expect(save).toBeEnabled();
  await save.click();
  await expect(page.locator('#toast')).toHaveText('Progress updated.');
  expect(saves).toEqual(Array(2).fill({ p_book_id: 'book-1', p_page: 430, p_total_pages: 432 }));
});

test('Profile reloads canonical totals after a book-scoped progress update', async ({ page }) => {
  await mockApp(page);
  let progress = 273;
  await page.route('**/rest/v1/reading_sessions?*', route => {
    const url = new URL(route.request().url());
    return json(route, url.searchParams.has('status') ? [] : [
      { id: 'reading', book_id: 'book-1', status: 'Reading', current_page: progress, total_pages: 364 }
    ]);
  });
  await page.route('**/rpc/save_reading_progress', route => {
    progress = route.request().postDataJSON().p_page;
    return json(route, { page: progress });
  });
  await page.goto('/#/book/book-1');
  await page.locator('[data-progress]').first().click();
  await page.getByLabel('Current page', { exact: true }).fill('290');
  await page.getByRole('button', { name: 'Save progress', exact: true }).click();
  await expect(page.locator('#toast')).toHaveText('Progress updated.');
  await page.locator('.bottom-nav [data-route="profile"]').click();
  await expect(page.locator('.profile-card-stats div').filter({ hasText: 'Total Pages Read' }).locator('strong')).toHaveText('290');
});

test('changing edition filters cannot revive a stale search spinner', async ({ page }) => {
  await mockApp(page);
  await page.route('**/rest/v1/books?*', async route => {
    if (!new URL(route.request().url()).searchParams.has('id')) return route.fallback();
    return json(route, { metadata_status: 'complete', editions_status: 'refreshing', editions_last_refreshed_at: '2026-01-01T00:00:00Z' });
  });
  await page.route('**/rest/v1/editions?*', route => json(route, [
    { id: 'edition-a', format: 'Hardcover', language: 'eng' },
    { id: 'edition-b', format: 'Paperback', language: 'fre' },
    { id: 'edition-c', format: 'Hardcover' }
  ]));
  await page.goto('/#/book/book-1');
  await page.locator('.metadata-accordion summary').click();
  await page.getByRole('button', { name: 'Browse editions' }).click();
  const modal = page.getByRole('dialog', { name: 'NFC Test Book' });
  await expect(modal.getByRole('button', { name: 'Refresh editions' })).toBeVisible();
  await expect(modal.locator('[data-edition-row="edition-b"]')).toContainText('French');
  await expect(modal).toContainText('3 editions · 1 English');
  await modal.getByRole('button', { name: 'Hardcover', exact: true }).click();
  await expect(modal.getByRole('button', { name: 'Refresh editions' })).toBeVisible();
  await expect(modal.getByText('Finding editions…')).toHaveCount(0);
});

test.describe('installed app shell', () => {
  test.use({ serviceWorkers: 'allow' });

  test('the active worker serves its shell after network loss', async ({ page, baseURL }) => {
    let online = true;
    const proxy = createServer(async (request, response) => {
      if (!online) {
        request.socket.destroy();
        return;
      }
      try {
        const asset = await fetch(`${baseURL}${request.url}`);
        response.writeHead(asset.status, { 'Content-Type': asset.headers.get('content-type'), 'Cache-Control': 'no-store' });
        response.end(Buffer.from(await asset.arrayBuffer()));
      } catch {
        response.writeHead(502).end();
      }
    });
    await new Promise(resolve => proxy.listen(0, '127.0.0.1', resolve));
    try {
      const url = `http://127.0.0.1:${proxy.address().port}/`;
      await page.goto(url);
      await expect(page.getByLabel('Email')).toBeVisible();
      await expect.poll(() => page.evaluate(() => Boolean(navigator.serviceWorker?.controller))).toBe(true);
      online = false;
      await page.goto(`${url}?after-network-loss`);
      await expect(page.getByLabel('Email')).toBeVisible();
      await expect(page.locator('meta[name="reading-room-generation"]')).toHaveAttribute('content', '139');
    } finally {
      await new Promise(resolve => proxy.close(resolve));
    }
  });
});
