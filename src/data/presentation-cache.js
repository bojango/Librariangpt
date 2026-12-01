const PREFIX = 'reading-room-data-v1:';
const MAX_AGE = 7 * 24 * 60 * 60 * 1000;
const MAX_BOOKS = 12;
const PRIVATE_FIELD = /^(?:access_?token|refresh_?token|authorization|cookie|signed_?url|avatar_?url|token_?hash|token_?hint|api_?key|password|secret)$/i;
const CREDENTIAL_URL = /\/storage\/v1\/(?:object|render\/image)\/sign\/|[?&](?:token|access_token|signature|sig|x-amz-signature|x-goog-signature)=|^https?:\/\/[^/]+@/i;

function omitCredentials(key, value) {
  if (PRIVATE_FIELD.test(key)) return undefined;
  if (typeof value === 'string' && /^(?:https?:|\/)/i.test(value) && CREDENTIAL_URL.test(value)) return undefined;
  return value;
}

export function createPresentationCache(userId, storage, now = Date.now) {
  const prefix = `${PREFIX}${encodeURIComponent(userId)}:`;
  const remove = key => { try { storage.removeItem(prefix + key); } catch {} };
  const keys = () => {
    try { return Array.from({ length: storage.length }, (_, index) => storage.key(index))
      .filter(key => key?.startsWith(prefix)).map(key => key.slice(prefix.length)); }
    catch { return []; }
  };
  const read = (key, valid) => {
    try {
      const raw = storage.getItem(prefix + key);
      if (!raw) return null;
      const entry = JSON.parse(raw);
      const age = now() - entry.savedAt;
      if (entry.userId === userId && Number.isFinite(age) && age >= 0 && age <= MAX_AGE && valid(entry.value)) {
        return { value: entry.value, age, savedAt: entry.savedAt };
      }
    } catch {}
    remove(key);
    return null;
  };
  return {
    read,
    remove,
    clear() { keys().forEach(remove); },
    clearBooks() { keys().filter(key => /^(?:book|related):/.test(key)).forEach(remove); },
    write(key, value) {
      try {
        const book = /^(?:book|related):/.test(key);
        const encoded = JSON.stringify({ userId, savedAt: now(), value }, omitCredentials);
        if (encoded.length > (book ? 96_000 : 600_000)) { remove(key); return; }
        if (book) {
          const category = key.split(':')[0] + ':';
          const existing = keys().filter(candidate => candidate.startsWith(category) && candidate !== key)
            .map(candidate => ({ candidate, savedAt: read(candidate, value => Boolean(value))?.savedAt ?? 0 }))
            .sort((left, right) => right.savedAt - left.savedAt);
          existing.slice(MAX_BOOKS - 1).forEach(({ candidate }) => remove(candidate));
        }
        storage.setItem(prefix + key, encoded);
      } catch { remove(key); }
    }
  };
}
