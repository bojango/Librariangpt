const LEVEL = { fuzzy: 1, provider: 2, stored: 3, exact: 4, user: 5 };

// MARC place codes observed in the catalogue, plus country-level US/UK/Canada codes.
// MARC and ISO can assign different meanings to the same two-letter code.
const publicationPlaces = {
  cc: 'China', ch: 'Taiwan', fr: 'France', is: 'Israel', it: 'Italy',
  ja: 'Japan', ko: 'South Korea', ne: 'Netherlands', po: 'Portugal',
  ru: 'Russia', sp: 'Spain', sz: 'Switzerland', tu: 'Türkiye',
  enk: 'England, United Kingdom', ilu: 'Illinois, United States',
  mau: 'Massachusetts, United States', meu: 'Maine, United States',
  miu: 'Michigan, United States', nmu: 'New Mexico, United States',
  nyu: 'New York, United States', wiu: 'Wisconsin, United States',
  xxc: 'Canada', xxk: 'United Kingdom', xxu: 'United States',
  uk: 'United Kingdom', usa: 'United States', xx: null
};

const languageNames = new Intl.DisplayNames('en-GB', { type: 'language', fallback: 'none' });
const regionNames = new Intl.DisplayNames('en-GB', { type: 'region', fallback: 'none' });

export function formatPublicationPlace(value) {
  const place = String(value ?? '').trim();
  if (!place) return null;
  if (/^[A-Z]{2}$/.test(place)) return regionNames.of(place) || publicationPlaces[place.toLowerCase()] || null;
  if (/^[a-z]{2,3}$/i.test(place)) return publicationPlaces[place.toLowerCase()] ?? null;
  return place;
}

export function formatMetadataLanguage(value) {
  const language = String(value ?? '').trim();
  if (!language) return null;
  if (/^[a-z]{2,3}(?:-[a-z0-9]{2,8})*$/i.test(language)) {
    try { return languageNames.of(language) ?? null; }
    catch { return null; }
  }
  return language;
}

export function confidenceRank(source) {
  return LEVEL[source] || 0;
}

export function mergeTrustedMetadata(existing, incoming, confidence = {}) {
  const result = { ...(existing || {}) };
  const provenance = { ...(existing?._confidence || {}) };
  for (const [field, value] of Object.entries(incoming || {})) {
    if (field === '_confidence' || value === null || value === undefined || value === '') continue;
    const next = confidence[field] || incoming._confidence?.[field] || 'provider';
    const current = provenance[field] || (result[field] ? 'stored' : 'fuzzy');
    if (!result[field] || confidenceRank(next) >= confidenceRank(current)) {
      result[field] = value;
      provenance[field] = next;
    }
  }
  result._confidence = provenance;
  return result;
}

export function chooseProviderId(storedIds = {}, candidates = []) {
  for (const candidate of candidates) {
    if (candidate.provider && storedIds[candidate.provider]) return storedIds[candidate.provider];
  }
  return null;
}

export function convertProgress(currentPage, oldTotal, newTotal, mode = 'percentage') {
  const page = Math.max(0, Number(currentPage) || 0);
  const nextTotal = Math.max(0, Number(newTotal) || 0);
  if (!nextTotal) return page;
  if (mode === 'page' || !Number(oldTotal)) return Math.min(page, nextTotal);
  return Math.min(nextTotal, Math.max(0, Math.round(page / Number(oldTotal) * nextTotal)));
}

export function selectGoodreadsRating(ratings = []) {
  return ratings.find(rating => /^goodreads$/i.test(String(rating.provider || '').trim())) || null;
}

export function isGoodreadsRefreshDue(ratings = [], refreshState = null, now = Date.now()) {
  const rating = selectGoodreadsRating(ratings);
  const fetchedAt = rating?.fetched_at ? new Date(rating.fetched_at).getTime() : NaN;
  if (Number.isFinite(fetchedAt) && now - fetchedAt < 7 * 24 * 60 * 60 * 1000) return false;
  const nextRetry = refreshState?.next_retry_at ? new Date(refreshState.next_retry_at).getTime() : NaN;
  return !Number.isFinite(nextRetry) || nextRetry <= now;
}

export function selectCoverCandidate(candidates = [], { owned = false } = {}) {
  return [...candidates].sort((a, b) =>
    Number(Boolean(b.selected)) - Number(Boolean(a.selected))
    || Number(Boolean(b.uploaded_by_user)) - Number(Boolean(a.uploaded_by_user))
    || (owned ? Number(Boolean(b.exact_edition)) - Number(Boolean(a.exact_edition)) : 0)
    || Number(b.confidence || b.score || 0) - Number(a.confidence || a.score || 0)
  )[0] || null;
}
