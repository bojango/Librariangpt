import { cleanIsbn, isValidIsbn } from './text.js';

export function scannedIsbn(value, camera = false) {
  const raw = String(value ?? '').trim();
  if (!/^[\dXx\s-]+$/.test(raw)) return null;
  const isbn = cleanIsbn(raw);
  if (!isValidIsbn(isbn)) return null;
  if (isbn.length === 13) return /^(978|979)/.test(isbn) && !isbn.startsWith('9790') ? isbn : null;
  if (camera) return null;
  const body = `978${isbn.slice(0, 9)}`;
  const sum = [...body].reduce((total, digit, index) => total + Number(digit) * (index % 2 ? 3 : 1), 0);
  return body + ((10 - sum % 10) % 10);
}
