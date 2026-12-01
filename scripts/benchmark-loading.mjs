import { chromium, webkit, devices } from 'playwright';
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { setTimeout as delay } from 'node:timers/promises';
import { extname, relative, resolve } from 'node:path';

const logo = await readFile('icons/icon-192.png');
const worker = process.env.READING_ROOM_BENCH_WORKER === '1';
const account = { id: 'f1000000-0000-0000-0000-000000000001', aud: 'authenticated', role: 'authenticated' };
const expires = Math.floor(Date.now() / 1000) + 3600;
const token = [{ alg: 'HS256' }, { sub: account.id, exp: expires }].map(value => Buffer.from(JSON.stringify(value)).toString('base64url')).join('.') + '.fixture';
const sample = Array.from({ length: 94 }, (_, i) => {
  const id = `fixture-${i}`;
  return { id, title: i ? `Fixture Book ${String(i).padStart(2, '0')}` : 'Current Benchmark Book', authors: 'Benchmark Author',
    overall_status: i === 0 ? 'Currently Reading' : i < 32 ? 'Owned - Unread' : i < 63 ? 'Wishlist' : 'Read',
    ownership_status: i > 31 && i < 63 ? 'Not Owned' : 'Owned', current_page: i ? 0 : 80, total_pages: 320,
    synopsis: 'An isolated benchmark record. '.repeat(12), cover_url: `/benchmark-cover/${id}.png`, metadata_status: 'complete' };
});
const root = resolve(process.env.READING_ROOM_BENCH_ROOT || '.');
const media = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png', '.webmanifest': 'application/manifest+json' };

async function startFixture(latency, counts) {
  const server = createServer(async (request, response) => {
    const url = new URL(request.url, 'http://fixture.test');
    if (url.pathname.startsWith('/benchmark-api/')) {
      const endpoint = url.pathname.split('/').at(-1);
      const book = sample.find(item => `eq.${item.id}` === url.searchParams.get('id'));
      const columns = url.searchParams.get('select')?.split(',') || [];
      const project = row => columns.length && !columns.includes('*')
        ? Object.fromEntries(Object.entries(row).filter(([key]) => columns.includes(key))) : row;
      const body = endpoint === 'v_library' ? (book ? project(book) : sample.map(project))
        : endpoint === 'user' ? account
        : endpoint === 'refresh_up_next' ? {}
        : endpoint === 'v_up_next_contextual' ? sample.slice(1, 6).map((item, i) => project({ ...item, position: i + 1 }))
        : endpoint === 'reader_profiles' || endpoint === 'nfc_app_destination' || endpoint === 'read_recommendation_book' ? null : [];
      const payload = JSON.stringify(body);
      counts.push({ endpoint, bytes: Buffer.byteLength(payload) });
      await delay(latency);
      response.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
      response.end(payload);
      return;
    }
    if (url.pathname.startsWith('/benchmark-cover/')) {
      await delay(Math.round(latency / 2));
      response.writeHead(200, { 'Content-Type': 'image/png' });
      response.end(logo);
      return;
    }
    try {
      const pathname = url.pathname === '/' ? '/index.html' : url.pathname;
      const path = resolve(root, '.' + pathname);
      if (relative(root, path).startsWith('..')) throw new Error('Invalid fixture path');
      let body = await readFile(path);
      if (pathname === '/dist/app.js') body = body.toString().replaceAll('https://fbbpovieqfsjunmqtxvf.supabase.co', `${base}/benchmark-api`);
      if (pathname === '/sw.js') body = body.toString().replace("  if (event.request.method !== 'GET') return;",
        "  if (event.request.url.includes('/benchmark-api/')) return;\n  if (event.request.method !== 'GET') return;");
      response.writeHead(200, { 'Content-Type': media[extname(path)] || 'application/octet-stream', 'Cache-Control': 'no-store' });
      response.end(body);
    } catch {
      response.writeHead(404);
      response.end();
    }
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  return { base, close: () => new Promise(resolve => server.close(resolve)) };
}

async function observe(page, selector, { fromNavigation = false, book = false } = {}) {
  return page.evaluate(async ({ selector, fromNavigation, book }) => {
    let first, cover, viewport, usable, full;
    const start = fromNavigation ? 0 : window.operationStart;
    const visible = element => {
      const box = element.getBoundingClientRect();
      const shelf = element.closest('.shelf,.upnext-row,.recommended-row,.current-reading-track-v36');
      const clip = shelf?.getBoundingClientRect();
      return box.height > 0 && box.width > 0 && box.bottom > 0 && box.top < innerHeight &&
        box.right > Math.max(0, clip?.left ?? 0) && box.left < Math.min(innerWidth, clip?.right ?? innerWidth);
    };
    let frames = 0;
    while (performance.now() - start < 9000) {
      await new Promise(requestAnimationFrame);
      const content = document.querySelector(selector);
      if (!content || !visible(content) || document.querySelector('.boot-screen:not([aria-hidden]),body > .boot-screen')) { frames = 0; continue; }
      if (++frames < 2) continue;
      const now = Math.round(performance.now() - start);
      first ??= now;
      if (!usable && document.querySelector('.bottom-nav')) usable = now;
      const covers = [...document.querySelectorAll('main .cover-image')].filter(visible);
      if (covers.some(image => image.complete && image.naturalWidth > 0)) cover ??= now;
      if (covers.length && covers.every(image => image.complete && image.naturalWidth > 0)) viewport ??= now;
      if (book && content.closest('.detail-header').dataset.libraryDetail === 'ready') full ??= now;
      if (viewport != null && (!book || full != null)) break;
    }
    return { first, usable, cover, viewport, full };
  }, { selector, fromNavigation, book });
}

for (const browserType of [chromium, webkit]) {
  const browser = await browserType.launch();
  try {
    for (const latency of [80, 350]) {
      for (let iteration = 0; iteration < Number(process.env.READING_ROOM_BENCH_RUNS || 3); iteration++) {
        const context = await browser.newContext({ ...devices['iPhone 13'], serviceWorkers: worker ? 'allow' : 'block' });
        await context.addInitScript(({ account, token, expires }) => {
          Object.defineProperty(navigator, 'standalone', { value: true });
          localStorage.setItem('sb-127-auth-token', JSON.stringify({ user: account, access_token: token, refresh_token: 'fixture', expires_at: expires }));
        }, { account, token, expires });
        const counts = [];
        const fixture = await startFixture(latency, counts);
        let page;
        const row = { engine: browserType.name(), latency, worker, iteration };
        try {
          for (const launch of ['cold', 'repeat']) {
            if (page) await page.close();
            counts.length = 0;
            page = await context.newPage();
            await page.goto(fixture.base, { waitUntil: 'commit' });
            const metric = await observe(page, '.current-reading-card-v36 h1', { fromNavigation: true });
            row[launch] = { ...metric, requests: counts.length, bytes: counts.reduce((total, entry) => total + entry.bytes, 0) };
            await page.waitForLoadState('networkidle');
            row[launch].settledRequests = counts.length;
            row[launch].settledBytes = counts.reduce((total, entry) => total + entry.bytes, 0);
            if (worker && launch === 'cold') await page.waitForFunction(() => Boolean(navigator.serviceWorker.controller));
          }
          for (const round of ['book', 'returnHome', 'cachedBook']) {
            await page.evaluate(round => {
              window.operationStart = performance.now();
              location.hash = round === 'returnHome' ? '#/home' : '#/book/fixture-0';
            }, round);
            row[round] = await observe(page, round === 'returnHome' ? '.current-reading-card-v36 h1' : '.detail-header h1', { book: round !== 'returnHome' });
            await page.waitForLoadState('networkidle');
          }
          console.log(JSON.stringify(row));
        } finally {
          await context.close();
          await fixture.close();
        }
      }
    }
  } finally { await browser.close(); }
}
