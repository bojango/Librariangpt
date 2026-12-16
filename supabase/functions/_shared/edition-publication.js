const MONTHS = /^(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\.?$/i;
const MONTH_NAMES = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];

export function editionPublication(value, source) {
  const text = String(value ?? '').trim();
  const numeric = /^(\d{4})(?:[-/](\d{2})(?:[-/](\d{2}))?)?$/.exec(text);
  let [, year, month, day] = numeric || [];
  if (!numeric) {
    const named = /^(?:(\d{1,2})\s+)?([a-z.]+)(?:\s+(\d{1,2}))?,?\s+(\d{4})$/i.exec(text);
    if (!named || !MONTHS.test(named[2]) || (named[1] && named[3])) return {};
    year = named[4];
    month = String(MONTH_NAMES.indexOf(named[2].slice(0, 3).toLowerCase()) + 1).padStart(2, '0');
    day = (named[1] || named[3])?.padStart(2, '0');
  }

  if (Number(year) < 1000 || (month && (Number(month) < 1 || Number(month) > 12))) return {};
  const result = { publication_year: Number(year), publication_date_source: source };
  if (day) {
    const exact = year + '-' + month + '-' + day;
    const date = new Date(exact + 'T00:00:00Z');
    if (!Number.isFinite(+date) || date.toISOString().slice(0, 10) !== exact) return {};
    return { ...result, publication_date: exact };
  }
  return month ? { ...result, publication_month: Number(month) } : result;
}

const precision = row => row.publication_date ? 3 : row.publication_month ? 2 : row.publication_year ? 1 : 0;
const publisherSource = source => /^https:\/\//.test(source || '');

export function preferEditionPublication(existing, candidate) {
  if (!candidate?.publication_date_source) return {};
  const current = precision(existing);
  const next = precision(candidate);
  const trusted = publisherSource(existing.publication_date_source || existing.metadata_source);
  const candidateTrusted = publisherSource(candidate.publication_date_source);
  const sameYear = !existing.publication_year || Number(existing.publication_year) === Number(candidate.publication_year);
  const sameSourceRevision = next === 3 && current === 3 &&
    candidate.publication_date !== existing.publication_date && candidate.publication_date_source === existing.publication_date_source;
  const betterEvidence = next > current || (next === current && candidateTrusted && !trusted) || sameSourceRevision;
  if ((current && trusted && !candidateTrusted) || !betterEvidence || (!sameYear && !candidateTrusted && !sameSourceRevision)) return {};
  return {
    publication_year: candidate.publication_year,
    publication_month: candidate.publication_month || null,
    publication_date: candidate.publication_date || null,
    publication_date_source: candidate.publication_date_source
  };
}
