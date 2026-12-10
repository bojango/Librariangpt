import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { runInNewContext } from 'node:vm';

test('generation 138 document, worker and built app stay on the same generation', async () => {
  const [html, worker, built] = await Promise.all([
    readFile('index.html', 'utf8'),
    readFile('sw.js', 'utf8'),
    readFile('dist/app.js', 'utf8')
  ]);
  assert.match(html, /reading-room-generation" content="138"/);
  assert.match(html, /dist\/app\.js\?v=138/);
  assert.match(worker, /const GENERATION = '138'/);
  assert.match(worker, /reading-room-shell-v\$\{GENERATION\}/);
  assert.match(worker, /jetbrains-mono-regular\.ttf/);
  assert.match(worker, /jetbrains-mono-semibold\.ttf/);
  assert.match(worker, /commit-mono-regular\.woff2/);
  assert.match(worker, /ibm-plex-mono-regular\.woff2/);
  assert.match(worker, /space-mono-regular\.woff2/);
  assert.match(worker, /key\.startsWith\('reading-room-shell-'\) && key !== SHELL/);
  assert.doesNotMatch(`${html}\n${worker}`, /(?:generation|shell|app\.js\?v=)[^\n]{0,20}137/i);
  assert.match(built, /book-librarian-note/);
  assert.match(built, /nfc_app_destination/);
  assert.match(built, /Copy NFC book ID/);
  assert.match(built, /Est\. finish date/);
  assert.match(built, /Reading activity/);
  assert.doesNotMatch(built, /readingCardNotes/);
});

test('worker bypasses signed avatars and API responses and preserves offline cover hits', async () => {
  const handlers = new Map();
  const cachedCover = new Response('cached cover');
  const deleted = [];
  let claimed = false;
  const cover = 'https://covers.openlibrary.org/b/id/1-M.jpg';
  runInNewContext(await readFile('sw.js', 'utf8'), {
    URL, Response,
    fetch: async () => { throw new Error('Offline'); },
    caches: {
      keys: async () => ['reading-room-covers-v3', 'reading-room-covers-v4', 'reading-room-shell-v137', 'reading-room-shell-v138'],
      delete: async key => { deleted.push(key); },
      open: async () => ({ match: async request => request.url === cover ? cachedCover : undefined })
    },
    self: {
      addEventListener: (name, listener) => handlers.set(name, listener),
      clients: { claim: async () => { claimed = true; } },
      location: { origin: 'https://reading-room.example.test' }
    }
  });
  let lifetime;
  handlers.get('activate')({ waitUntil: work => { lifetime = work; } });
  await lifetime;
  assert.deepEqual(deleted, ['reading-room-covers-v3', 'reading-room-shell-v137']);
  assert.equal(claimed, true);

  function request(url, destination) {
    const observed = {};
    handlers.get('fetch')({
      request: { method: 'GET', url, destination },
      respondWith: response => { observed.response = response; },
      waitUntil: work => { observed.background = work; }
    });
    return observed;
  }
  const origin = 'https://project.supabase.co';
  assert.equal(request(`${origin}/storage/v1/object/sign/reader-avatars/photo.jpg?token=fixture`, 'image').response, undefined);
  assert.equal(request(`${origin}/rest/v1/v_library`, '').response, undefined);
  const hit = request(cover, 'image');
  assert.equal(await hit.response, cachedCover);
  assert.equal(hit.background, undefined);
  assert.equal((await request(cover + '?missing', 'image').response).status, 504);
});

test('Pages release stages public runtime assets without including audit or SQL trees', async () => {
  const workflow = await readFile('.github/workflows/deploy-pages.yml', 'utf8');
  const staged = workflow.match(/cp -a (.+) _site\//)?.[1].split(' ');
  assert.deepEqual(staged, ['index.html', 'manifest.webmanifest', 'sw.js', 'supabase-config.js', '.nojekyll', 'assets', 'icons', 'dist', 'widgets']);
  assert.match(workflow, /cp src\/styles\/app\.css _site\/src\/styles\//);
  assert.match(workflow, /path: _site/);
  assert.match(workflow, /branches:\s*\n\s*- main/);
});
