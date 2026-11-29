export function positivePageCount(value) {
  const number = Number(value);
  return Number.isSafeInteger(number) && number > 0 ? number : null;
}

export function recordedReadingPageCount(book = {}) {
  return book ? positivePageCount(Object.hasOwn(book, 'reading_total_pages') ? book.reading_total_pages : book.total_pages) : null;
}

// Lifecycle rows represent separate reads, including rereads. Library progress is
// a mirror of the current lifecycle, never an additional read. Timed ranges and
// test timers are deliberately not inputs: summing them would count pages twice.
export function readingPageTotals(records = [], books = []) {
  const seen = new Set();
  const represented = new Set();
  let completed = 0;
  let partial = 0;
  for (const record of records) {
    if (!record.id || seen.has(record.id) || !['Completed', 'Reading', 'Paused', 'DNF'].includes(record.status)) continue;
    seen.add(record.id);
    represented.add(record.book_id);
    const length = positivePageCount(record.total_pages);
    const progress = positivePageCount(record.current_page) ?? 0;
    if (record.status === 'Completed') completed += length ?? progress;
    else partial += length ? Math.min(progress, length) : progress;
  }
  // Legacy reads without a lifecycle retain their recorded library pages.
  for (const book of books) {
    if (represented.has(book.id) || !['Read', 'Currently Reading', 'Paused', 'DNF'].includes(book.overall_status)) continue;
    represented.add(book.id);
    const length = recordedReadingPageCount(book);
    const progress = positivePageCount(book.current_page) ?? 0;
    if (book.overall_status === 'Read') completed += length ?? progress;
    else partial += length ? Math.min(progress, length) : progress;
  }
  return { completed, partial, total: completed + partial };
}

export function lifetimePagesRead(records = [], books = []) {
  return readingPageTotals(records, books).total;
}
