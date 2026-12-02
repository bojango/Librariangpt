import test from 'node:test';
import assert from 'node:assert/strict';
import { createPresentationCache } from '../../src/data/presentation-cache.js';

function storage() {
  const data = new Map();
  return {
    get length() { return data.size; },
    key: index => [...data.keys()][index],
    getItem: key => data.get(key) ?? null,
    setItem: (key, value) => data.set(key, value),
    removeItem: key => data.delete(key)
  };
}

test('presentation data is versioned, owner-scoped, expires and discards corrupt rows', () => {
  const disk = storage();
  let now = 100;
  const first = createPresentationCache('first', disk, () => now);
  const second = createPresentationCache('second', disk, () => now);
  first.write('library', [{ id: 'a' }]);
  assert.deepEqual(first.read('library', Array.isArray), { value: [{ id: 'a' }], savedAt: 100, age: 0 });
  assert.equal(second.read('library', Array.isArray), null);
  second.write('library', [{ id: 'b' }]);
  first.clear();
  assert.equal(first.read('library', Array.isArray), null);
  assert.deepEqual(second.read('library', Array.isArray).value, [{ id: 'b' }]);
  now += 8 * 24 * 60 * 60 * 1000;
  assert.equal(second.read('library', Array.isArray), null);
  disk.setItem('reading-room-data-v1:second:library', '{');
  assert.equal(second.read('library', Array.isArray), null);
  assert.equal(disk.length, 0);
});

test('book cache evicts old records and omits credential fields and signed resource URLs', () => {
  const disk = storage();
  let now = 100;
  const cache = createPresentationCache('owner', disk, () => now);
  for (let index = 0; index < 14; index++) {
    now += 1;
    cache.write(`book:${index}`, { book: { title: String(index), cover_url: 'https://covers.example.test/book.jpg' },
      resources: { avatarUrl: 'https://private.example.test/image', access_token: 'private',
        preview: 'https://project.supabase.co/storage/v1/object/sign/private/abc?token=private' } });
  }
  assert.equal(disk.length, 12);
  assert.equal(cache.read('book:1', Boolean), null);
  assert.deepEqual(cache.read('book:13', Boolean).value, {
    book: { title: '13', cover_url: 'https://covers.example.test/book.jpg' }, resources: {}
  });
  cache.clearBooks();
  assert.equal(disk.length, 0);
});
