import { test, expect } from '@playwright/test';
import { mockApp } from '../helpers/nfc-app.js';

const owned = '9780316153409';
const catalogue = '9780307277671';
const missing = '9780802130303';
const conflict = '9780143127741';
const json = (route, value, status = 200) => route.fulfill({ json: value, status });

async function camera(page, { denied = false, delayed = false, native = false, unsupported = false } = {}) {
  await page.addInitScript(({ denied, delayed, native, unsupported }) => {
    const left = ['0001101','0011001','0010011','0111101','0100011','0110001','0101111','0111011','0110111','0001011'];
    const parity = ['LLLLLL','LLGLGG','LLGGLG','LLGGGL','LGLLGG','LGGLLG','LGGGLL','LGLGLG','LGLGGL','LGGLGL'];
    const inverse = value => [...value].map(bit => bit === '0' ? '1' : '0').join('');
    const frame = document.createElement('canvas');
    frame.width = 700; frame.height = 360;
    const ctx = frame.getContext('2d');
    const events = { requested: 0, stopped: 0, formatChecks: 0, nativeReads: 0, value: '' };
    window.scanCamera = events;
    window.showBarcode = value => {
      events.value = value;
      ctx.fillStyle = 'white'; ctx.fillRect(0, 0, 700, 360);
      if (!value) return;
      const start = [...value.slice(1, 7)].map((digit, i) => {
        const bits = left[Number(digit)];
        return parity[Number(value[0])][i] === 'L' ? bits : [...inverse(bits)].reverse().join('');
      }).join('');
      const symbol = `101${start}01010${[...value.slice(7)].map(digit => inverse(left[Number(digit)])).join('')}101`;
      ctx.fillStyle = 'black';
      [...symbol].forEach((bit, i) => { if (bit === '1') ctx.fillRect(113 + i * 5, 105, 5, 150); });
      const preview = document.querySelector('.isbn-camera video');
      if (preview) {
        preview.style.backgroundImage = `url(${frame.toDataURL()})`;
        preview.style.backgroundSize = 'cover';
        preview.style.backgroundPosition = 'center';
      }
    };
    window.showBarcode('');
    class MockNative {
      static async getSupportedFormats() { events.formatChecks++; return ['ean_13']; }
      async detect() { events.nativeReads++; return events.value ? [{ rawValue: events.value }] : []; }
    }
    Object.defineProperty(window, 'BarcodeDetector', { value: native ? MockNative : undefined });
    const media = {};
    Object.defineProperty(navigator, 'mediaDevices', { value: media });
    Object.defineProperty(media, 'getUserMedia', { value: unsupported ? undefined : async constraints => {
      events.requested++;
      events.constraints = constraints;
      if (denied) throw new DOMException('Fixture denied', 'NotAllowedError');
      if (delayed) await new Promise(resolve => { window.releaseCamera = resolve; });
      const track = new EventTarget();
      track.stop = () => { events.stopped++; };
      return { getTracks: () => [track], getVideoTracks: () => [track] };
    } });
    const drawImage = CanvasRenderingContext2D.prototype.drawImage;
    CanvasRenderingContext2D.prototype.drawImage = function (source, ...args) {
      return drawImage.call(this, source instanceof HTMLVideoElement && source.closest('.isbn-camera') ? frame : source, ...args);
    };
  }, { denied, delayed, native, unsupported });
}

async function fakeVideo(page) {
  await page.locator('.isbn-camera video').evaluate(video => {
    Object.defineProperties(video, {
      srcObject: { writable: true, value: null }, readyState: { value: 4 }, videoWidth: { value: 700 }, videoHeight: { value: 360 },
      play: { value: async () => {} }
    });
  });
}

async function mockLookups(page) {
  const lookups = [], writes = [], provider = [];
  await page.route('**/rpc/resolve_scanned_isbn', route => {
    const args = route.request().postDataJSON(); lookups.push(args);
    if (args.p_isbn === owned) {
      if (args.p_target) return json(route, { state: 'wrong_work' });
      return json(route, { state: 'match', owned: true, title: 'NFC Test Book', edition_id: 'edition-1', isbn: owned, snapshot: ['owned'], warnings: [] });
    }
    if (args.p_isbn === conflict) return json(route, { state: 'match', owned: true, title: 'NFC Test Book', publisher: 'Example Press', edition_id: 'edition-2', isbn: conflict, page_count: 356, snapshot: ['conflict'], warnings: ['An active reading session uses a different edition.'] });
    if (!args.p_result) return json(route, { state: 'lookup' });
    return json(route, { state: 'match', owned: false, title: 'Wishlist Title', isbn: catalogue, snapshot: ['wishlist'], warnings: [] });
  });
  await page.route('**/functions/v1/book-search', route => {
    const { query } = route.request().postDataJSON(); provider.push(query);
    return json(route, { results: query === catalogue ? [{ isbn13: catalogue, title: 'Wishlist Title', authors: ['Example Author'], publisher: 'Example Press', page_count: 200 }] : [] });
  });
  await page.route('**/rpc/save_scanned_isbn', route => {
    const args = route.request().postDataJSON(); writes.push(args);
    return json(route, { state: 'saved', verified: args.p_action !== 'wishlist', corrected: args.p_isbn === conflict, added: args.p_action !== 'verify', title: args.p_isbn === catalogue ? 'Wishlist Title' : 'NFC Test Book' });
  });
  return { lookups, writes, provider };
}

async function menuScanner(page) {
  await page.getByRole('button', { name: 'Open menu' }).click();
  await page.getByRole('button', { name: 'Scan ISBN', exact: true }).click();
  return page.getByRole('dialog', { name: 'Scan library books' });
}

async function enter(dialog, isbn) {
  await dialog.getByLabel('Enter ISBN-10 or ISBN-13').fill(isbn);
  await dialog.getByRole('button', { name: 'Find' }).click();
}

test('camera decodes EAN-13 locally and keeps a continuous session across an interruption', async ({ page }, testInfo) => {
  await mockApp(page);
  await camera(page);
  const { lookups, writes, provider } = await mockLookups(page);
  const assets = [];
  page.on('request', request => { if (/isbn-(?:scanner|decoder)|zxing_reader/.test(request.url())) assets.push(request.url()); });
  await page.goto('/#/library');
  await expect(page.getByRole('button', { name: 'Add book' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Library Accuracy' })).toHaveCount(0);
  expect(assets).toEqual([]);
  const dialog = await menuScanner(page);
  await expect(dialog).toBeVisible();
  expect(assets.some(url => url.includes('isbn-decoder'))).toBe(false);
  await fakeVideo(page);
  await dialog.getByRole('button', { name: 'Start camera' }).click();
  await page.evaluate(code => window.showBarcode(code), owned);
  await expect(dialog.getByRole('status')).toHaveText('NFC Test Book: ISBN confirmed.');
  expect(await page.evaluate(() => window.scanCamera.constraints.video.facingMode.ideal)).toBe('environment');
  expect(assets.some(url => url.endsWith('.wasm'))).toBe(true);
  expect(assets.every(url => url.startsWith('http://127.0.0.1:4173/'))).toBe(true);
  await expect(dialog.getByLabel('Scan session')).toContainText('1 Verified');
  if (testInfo.project.name === 'iphone') await dialog.screenshot({ path: 'output/playwright/isbn/continuous-scanner.png', animations: 'disabled' });
  await enter(dialog, '0-316-15340-0');
  await expect(dialog.getByRole('status')).toHaveText('This ISBN was already handled in this session.');
  expect(writes).toHaveLength(1);
  expect(lookups).toHaveLength(1);
  expect(provider).toEqual([]);

  await page.evaluate(() => window.dispatchEvent(new Event('pagehide')));
  await expect.poll(() => page.evaluate(() => window.scanCamera.stopped)).toBe(1);
  await expect(dialog.getByRole('button', { name: 'Start camera' })).toBeVisible();
  await dialog.getByRole('button', { name: 'Done' }).click();
  await expect(dialog).not.toBeVisible();
  const resumed = await menuScanner(page);
  await expect(resumed.getByLabel('Scan session')).toContainText('1 Verified');
  await enter(resumed, catalogue);
  await expect(resumed.getByRole('heading', { name: 'Wishlist Title' })).toBeVisible();
  if (testInfo.project.name === 'iphone') await resumed.screenshot({ path: 'output/playwright/isbn/wishlist-match.png', animations: 'disabled' });
  await resumed.getByRole('button', { name: 'Done' }).click();
  const restored = await menuScanner(page);
  await restored.getByRole('button', { name: 'Resume last ISBN' }).click();
  await restored.getByRole('button', { name: 'Add to Wishlist' }).click();
  await expect(restored.getByLabel('Scan session')).toContainText('1 Added');
  await expect(restored.getByLabel('Scan session')).toContainText('2 Scanned');
  expect(writes[1].p_action).toBe('wishlist');
  await enter(restored, '9780316153408');
  await expect(restored.getByRole('status')).toContainText('valid book ISBN');
  await enter(restored, missing);
  await expect(restored.getByRole('status')).toContainText('No edition was found');
  await expect(restored.getByLabel('Scan session')).toContainText('1 Unmatched');
});

test('book scanner blocks another work and confirms an active-session edition switch', async ({ page }, testInfo) => {
  await mockApp(page);
  await camera(page, { denied: true });
  const { writes } = await mockLookups(page);
  await page.goto('/#/book/book-1');
  await page.getByText('Book & edition details', { exact: true }).click();
  await page.getByRole('button', { name: 'Scan ISBN', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Scan ISBN' });
  await dialog.getByRole('button', { name: 'Start camera' }).click();
  await expect(dialog.getByRole('status')).toContainText('Camera access was denied');
  await enter(dialog, owned);
  await expect(dialog.getByRole('status')).toContainText('could not be linked');
  expect(writes).toHaveLength(0);
  await enter(dialog, conflict);
  await expect(dialog.getByText('An active reading session uses a different edition.')).toBeVisible();
  expect(writes).toHaveLength(0);
  if (testInfo.project.name === 'iphone') await dialog.screenshot({ path: 'output/playwright/isbn/edition-conflict.png', animations: 'disabled' });
  await dialog.getByRole('button', { name: 'Confirm edition' }).click();
  await expect(dialog).not.toBeVisible();
  await expect(page).toHaveURL(/#\/book\/book-1$/);
  expect(writes[0]).toMatchObject({ p_target: 'book-1', p_action: 'verify', p_confirmed: true });
});

test('closing while permission is pending stops a late-resolving camera stream', async ({ page }) => {
  await mockApp(page);
  await camera(page, { delayed: true });
  await page.goto('/');
  const dialog = await menuScanner(page);
  await dialog.getByRole('button', { name: 'Start camera' }).click();
  await expect(dialog.getByRole('status')).toContainText('Starting camera');
  await dialog.getByRole('button', { name: 'Done' }).click();
  await page.evaluate(() => window.releaseCamera());
  await expect.poll(() => page.evaluate(() => window.scanCamera.stopped)).toBe(1);
});

test('native EAN support skips the fallback and foregrounding requires a new camera start', async ({ page }) => {
  await mockApp(page);
  await camera(page, { native: true });
  await mockLookups(page);
  const requests = [];
  page.on('request', request => requests.push(request.url()));
  await page.goto('/');
  const dialog = await menuScanner(page);
  await fakeVideo(page);
  await dialog.getByRole('button', { name: 'Start camera' }).click();
  await page.evaluate(code => window.showBarcode(code), owned);
  await expect(dialog.getByRole('status')).toContainText('ISBN confirmed');
  expect(requests.some(url => /isbn-decoder|zxing_reader/.test(url))).toBe(false);
  expect(await page.evaluate(() => window.scanCamera.formatChecks)).toBe(1);
  await page.evaluate(() => {
    Object.defineProperty(document, 'hidden', { configurable: true, value: true });
    document.dispatchEvent(new Event('visibilitychange'));
    Object.defineProperty(document, 'hidden', { configurable: true, value: false });
    document.dispatchEvent(new Event('visibilitychange'));
  });
  await expect(dialog.getByRole('button', { name: 'Start camera' })).toBeVisible();
  expect(await page.evaluate(() => [window.scanCamera.requested, window.scanCamera.stopped])).toEqual([1, 1]);
});

test('Library Accuracy filters and resolves gaps through the scanner and edition pages form', async ({ page }, testInfo) => {
  await mockApp(page, { bookOverrides: { display_edition_id: 'edition-1', edition_page_count: 336, reading_total_pages: 302 } });
  await camera(page, { unsupported: true });
  await page.route('**/rpc/library_accuracy', route => json(route, [
    { book_id: 'book-1', title: 'NFC Test Book', isbn: owned, confirmed: false, edition_pages: 336, edition_pages_verified: false, reviewed_mapping: false },
    { book_id: 'book-2', title: 'Next Main Read', isbn: catalogue, confirmed: true, edition_pages: 200, edition_pages_verified: true, reviewed_mapping: true }
  ]));
  await page.goto('/#/library');
  await page.getByRole('button', { name: 'Open menu' }).click();
  await page.getByRole('button', { name: 'Library Accuracy' }).click();
  const accuracy = page.getByRole('dialog', { name: 'Library Accuracy' });
  await expect(accuracy).toContainText('Reviewed mapping');
  if (testInfo.project.name === 'iphone') await accuracy.screenshot({ path: 'output/playwright/isbn/library-accuracy.png', animations: 'disabled' });
  await accuracy.getByRole('combobox').selectOption('narrative');
  await expect(accuracy).not.toContainText('NFC Test Book');
  await accuracy.getByRole('combobox').selectOption('isbn');
  await accuracy.getByRole('button', { name: 'Check edition pages' }).click();
  await expect(page.getByLabel('Edition pages', { exact: true })).toHaveValue('336');
  await page.getByRole('button', { name: 'Cancel' }).click();
  await page.getByRole('button', { name: 'Open menu' }).click();
  await page.getByRole('button', { name: 'Library Accuracy' }).click();
  await accuracy.getByRole('button', { name: 'Scan ISBN', exact: true }).click();
  const scanner = page.getByRole('dialog', { name: 'Scan ISBN' });
  await scanner.getByRole('button', { name: 'Start camera' }).click();
  await expect(scanner.getByRole('status')).toContainText('unavailable here');
  await expect(scanner.getByLabel('Enter ISBN-10 or ISBN-13')).toBeVisible();
});

test('cover reset requires explicit confirmation and then requests enrichment', async ({ page }) => {
  await mockApp(page);
  const reset = [], enrichment = [];
  await page.route('**/functions/v1/cover-options', route => json(route, { candidates: [] }));
  await page.route('**/rpc/reset_automatic_cover', route => { reset.push(route.request().postDataJSON()); return json(route, null); });
  await page.route('**/functions/v1/book-background-enrich', route => {
    const body = route.request().postDataJSON();
    if (body.force) enrichment.push(body);
    return json(route, { ok: true });
  });
  await page.goto('/#/book/book-1');
  await page.locator('[data-cover-picker]').click();
  await page.getByRole('button', { name: 'Reset to Automatic Cover' }).click();
  await page.getByRole('button', { name: 'Cancel', exact: true }).click();
  expect(reset).toEqual([]);
  await page.locator('[data-cover-picker]').click();
  await page.getByRole('button', { name: 'Reset to Automatic Cover' }).click();
  await page.getByRole('button', { name: 'Reset cover', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Reset to Automatic Cover?' })).not.toBeVisible();
  expect(reset).toEqual([{ p_book_id: 'book-1' }]);
  await expect.poll(() => enrichment).toEqual([{ book_id: 'book-1', force: true }]);
});
