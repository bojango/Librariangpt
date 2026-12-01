import { test, expect } from '@playwright/test';
import { createServer } from 'node:http';
import { api, mockApp } from '../helpers/nfc-app.js';

const currentTitle = 'NFC Test Book';
const respond = (route, json, status = 200) => route.fulfill({ json, status, headers: { 'access-control-allow-origin': '*' } });
const hold = () => {
  let release;
  const promise = new Promise(resolve => { release = resolve; });
  return { promise, release };
};

test('a repeat launch shows Home and the visited book while Supabase requests are held', async ({ page }) => {
  await mockApp(page, { bookOverrides: { cover_url: '/icons/icon-192.png' } });
  await page.goto('/');
  await expect(page.getByRole('heading', { name: currentTitle })).toBeVisible();
  await expect(page.locator('.current-reading-card-v36 .cover')).toHaveClass(/cover-loaded/);
  await page.evaluate(() => { window.initialCover = document.querySelector('.current-reading-card-v36 img'); });
  await page.getByRole('button', { name: 'Open book', exact: true }).click();
  await expect(page.locator('.detail-header[data-library-detail=ready]')).toBeVisible();
  await page.locator('.bottom-nav [data-route=home]').click();
  await expect.poll(() => page.evaluate(() => window.initialCover === document.querySelector('.current-reading-card-v36 img'))).toBe(true);

  const gate = hold();
  await page.route(`${api}/rest/v1/**`, async route => { await gate.promise; return route.fallback(); });
  try {
    await page.reload({ waitUntil: 'domcontentloaded' });
    await expect(page.getByRole('heading', { name: currentTitle })).toBeVisible();
    await expect(page.locator('[data-library-sync]')).toContainText('Synchronising');
    await page.getByRole('button', { name: 'Open book', exact: true }).click();
    await expect(page.locator('.detail-header[data-library-detail=ready] h1')).toHaveText(currentTitle);
  } finally { gate.release(); }
});

test('Home starts without collection, history or profile traffic and loads history on demand', async ({ page }) => {
  await mockApp(page);
  const calls = [];
  page.on('request', request => {
    const url = new URL(request.url());
    if (url.origin === api) calls.push(url.pathname + url.search);
  });
  await page.goto('/');
  await expect(page.getByRole('heading', { name: currentTitle })).toBeVisible();
  await expect.poll(() => calls.filter(path => path.includes('v_up_next_contextual')).length).toBe(2);
  expect(calls.some(path => /\/collections\?|\/reading_sessions\?|\/reader_profiles\?|\/taste_profile\?/.test(path))).toBe(false);
  await page.locator('.bottom-nav [data-route=profile]').click();
  await expect(page.getByRole('tab', { name: 'History' })).toBeVisible();
  expect(calls.some(path => path.includes('status=eq.Completed'))).toBe(false);
  await page.getByRole('tab', { name: 'History' }).click();
  await expect.poll(() => calls.some(path => path.includes('status=eq.Completed'))).toBe(true);
});

test('an unavailable book supplement leaves the available metadata and a retry status', async ({ page }) => {
  await mockApp(page);
  await page.route('**/rpc/read_recommendation_book?*', route => respond(route, { message: 'Temporarily unavailable' }, 503));
  await page.goto('/#/book/book-1');
  await expect(page.locator('.detail-header h1')).toHaveText(currentTitle);
  await expect(page.locator('[data-book-supplement-status]')).toContainText('temporarily unavailable');
  await page.unroute('**/rpc/read_recommendation_book?*');
  await page.reload();
  await expect(page.locator('.detail-header[data-library-detail=ready] h1')).toHaveText(currentTitle);
});

test('a delayed background snapshot cannot overwrite a successful page update', async ({ page }) => {
  await mockApp(page);
  const gate = hold();
  let delayed = false;
  let holdSnapshot = false;
  let currentPage = 70;
  const row = () => ({ id: 'book-1', title: currentTitle, authors: 'Fixture Author', current_page: currentPage, total_pages: 364,
    overall_status: 'Currently Reading', ownership_status: 'Owned' });
  await page.route(`${api}/rest/v1/v_library?*`, async route => {
    const url = new URL(route.request().url());
    if (url.searchParams.has('id')) return respond(route, row());
    const snapshot = [row()];
    if (holdSnapshot) { delayed = true; await gate.promise; }
    return respond(route, snapshot);
  });
  await page.route('**/rpc/save_reading_progress', route => {
    currentPage = route.request().postDataJSON().p_page;
    return respond(route, { page: currentPage, total_pages: 364 });
  });
  await page.goto('/');
  await expect(page.getByText('Page 70 of 364')).toBeVisible();
  holdSnapshot = true;
  try {
    await page.reload({ waitUntil: 'domcontentloaded' });
    await expect.poll(() => delayed).toBe(true);
    await page.getByRole('button', { name: 'Update progress' }).click();
    await page.getByLabel('Current page', { exact: true }).fill('85');
    await page.getByRole('button', { name: 'Save progress' }).click();
    await expect(page.getByText('Page 85 of 364')).toBeVisible();
  } finally { gate.release(); }
  await page.waitForLoadState('networkidle');
  await expect(page.getByText('Page 85 of 364')).toBeVisible();
  await expect(page.getByText('Page 70 of 364')).toHaveCount(0);
});

test('logout removes saved data and a second account never sees the first library', async ({ page }) => {
  await mockApp(page);
  const gate = hold();
  let signedInAgain = false;
  const nextUser = { id: '10000000-0000-0000-0000-000000000002', aud: 'authenticated', role: 'authenticated', email: 'second@example.test' };
  const expires = Math.floor(Date.now() / 1000) + 3600;
  const token = [{ alg: 'HS256' }, { sub: nextUser.id, exp: expires }].map(value => Buffer.from(JSON.stringify(value)).toString('base64url')).join('.') + '.fixture';
  await page.route('**/auth/v1/logout?*', route => route.fulfill({ status: 204 }));
  await page.route('**/auth/v1/token?grant_type=password', route => {
    signedInAgain = true;
    return respond(route, { user: nextUser, access_token: token, refresh_token: 'fixture', expires_at: expires, expires_in: 3600, token_type: 'bearer' });
  });
  await page.route(`${api}/rest/v1/v_library?*`, async route => {
    if (!signedInAgain) return route.fallback();
    await gate.promise;
    return respond(route, [{ id: 'second-book', title: 'Second account book', overall_status: 'Currently Reading', ownership_status: 'Owned' }]);
  });
  await page.goto('/');
  await expect(page.getByRole('heading', { name: currentTitle })).toBeVisible();
  await page.getByRole('button', { name: 'Open menu' }).click();
  await page.locator('[data-side-logout]').click();
  await expect(page.getByLabel('Email')).toBeVisible();
  await expect.poll(() => page.evaluate(() => Object.keys(localStorage).filter(key => key.startsWith('reading-room-data-v1:')))).toEqual([]);
  try {
    await page.getByLabel('Email').fill(nextUser.email);
    await page.getByLabel('Password').fill('fixture-password');
    await page.locator('#auth-form').getByRole('button', { name: 'Sign in' }).click();
    await expect(page.getByText('Loading your library…')).toBeVisible();
    await expect(page.getByRole('heading', { name: currentTitle })).toHaveCount(0);
  } finally { gate.release(); }
  await expect(page.getByRole('heading', { name: 'Second account book' })).toBeVisible();
});

test.describe('worker-controlled launch', () => {
  test.use({ serviceWorkers: 'allow' });
  test('an offline relaunch retains authenticated Home and reconnects without clearing storage', async ({ page, baseURL }) => {
    const user = { id: '10000000-0000-0000-0000-000000000001', aud: 'authenticated', role: 'authenticated' };
    const expires = Math.floor(Date.now() / 1000) + 3600;
    const token = [{ alg: 'HS256' }, { sub: user.id, exp: expires }].map(value => Buffer.from(JSON.stringify(value)).toString('base64url')).join('.') + '.fixture';
    await page.addInitScript(({ user, token, expires }) => {
      localStorage.setItem('sb-127-auth-token', JSON.stringify({ user, access_token: token, refresh_token: 'fixture', expires_at: expires }));
    }, { user, token, expires });
    const book = { id: 'book-1', title: currentTitle, overall_status: 'Currently Reading', ownership_status: 'Owned', cover_url: '/icons/icon-192.png' };
    let online = true;
    let generation = '136';
    const proxy = createServer(async (request, response) => {
      if (request.url.startsWith('/fixture-api/')) {
        const path = new URL(request.url, 'http://fixture.test').pathname;
        const data = path.endsWith('/v_library') ? [book] : path.endsWith('/user') ? user
          : path.includes('/rpc/') || path.endsWith('/reader_profiles') ? null : [];
        response.writeHead(online ? 200 : 503, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
        response.end(JSON.stringify(online ? data : { message: 'Connection unavailable' }));
        return;
      }
      if (!online) { request.socket.destroy(); return; }
      try {
        const file = await fetch(baseURL + request.url);
        let body;
        if (request.url.startsWith('/sw.js')) {
          body = (await file.text()).replace("const GENERATION = '137'", `const GENERATION = '${generation}'`)
            .replace("  if (event.request.method !== 'GET') return;", "  if (event.request.url.includes('/fixture-api/')) return;\n  if (event.request.method !== 'GET') return;");
        } else if (request.url.startsWith('/dist/app.js?')) {
          body = (await file.text()).replaceAll(api, `${origin}/fixture-api`);
        } else body = Buffer.from(await file.arrayBuffer());
        response.writeHead(file.status, { 'Content-Type': file.headers.get('content-type'), 'Cache-Control': 'no-store' });
        response.end(body);
      } catch { response.writeHead(502).end(); }
    });
    await new Promise(resolve => proxy.listen(0, '127.0.0.1', resolve));
    const origin = `http://127.0.0.1:${proxy.address().port}`;
    try {
      await page.goto(origin);
      await expect(page.getByRole('heading', { name: currentTitle })).toBeVisible();
      await expect.poll(() => page.evaluate(async () => (await caches.keys()).includes('reading-room-shell-v136') && Boolean(navigator.serviceWorker.controller))).toBe(true);
      await page.evaluate(async () => {
        const cache = await caches.open('reading-room-covers-v4');
        await cache.put('https://covers.openlibrary.org/fixture.jpg', new Response('fixture'));
      });
      generation = '137';
      await page.evaluate(async () => (await navigator.serviceWorker.ready).update());
      await expect.poll(() => page.evaluate(async () => !(await caches.keys()).includes('reading-room-shell-v136'))).toBe(true);
      expect(await page.evaluate(async () => Boolean(await (await caches.open('reading-room-covers-v4')).match('https://covers.openlibrary.org/fixture.jpg')))).toBe(true);
      online = false;
      await page.goto(`${origin}/?offline-relaunch`);
      await expect(page.getByRole('heading', { name: currentTitle })).toBeVisible();
      await expect(page.locator('[data-library-sync]')).toContainText('Showing saved');
      online = true;
      await page.evaluate(() => window.dispatchEvent(new Event('online')));
      await expect(page.locator('[data-library-sync]')).toBeHidden();
      await expect(page.getByRole('heading', { name: currentTitle })).toBeVisible();
    } finally { await new Promise(resolve => proxy.close(resolve)); }
  });
});
