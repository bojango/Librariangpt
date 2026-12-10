import test from 'node:test';
import assert from 'node:assert/strict';
import {
  completionEstimate, cumulativeReadingPages, localDay, percentageChange, readingActivityData,
  readingActivityReport, readingCalendar, readingHeatLevel, readingPaceScale, readingPeriodWindows, weeklyReadingActivity
} from '../../src/utils/reading-activity.js';
import { readingActivitySection } from '../../src/views/reading-activity.js';

const now = new Date(2026, 11, 10, 18);
const book = { id: 'new', overall_status: 'Currently Reading', current_edition_id: 'print', display_edition_id: 'print' };
const current = { id: 'current', book_id: book.id, edition_id: 'print', status: 'Reading', total_pages: 300, current_page: 0 };
const old = { id: 'old', book_id: 'other', status: 'Completed' };
const timer = (daysAgo, minutes, first, last, attempt = old, properties = {}) => {
  const start = new Date(2026, 11, 10 - daysAgo, 10);
  return {
    id: [attempt.id, daysAgo].join('-'), book_id: attempt.book_id, reading_session_id: attempt.id,
    edition_id: attempt.edition_id, started_at: start.toISOString(), ended_at: new Date(+start + 60_000 * minutes).toISOString(),
    session_kind: 'reading', progress_state: 'submitted', start_page: first, end_page: last, ...properties
  };
};
const history = [timer(17, 20, 0, 20), timer(8, 20, 20, 40), timer(5, 20, 40, 60), timer(2, 20, 60, 80)];
const estimate = ({ timers = history, attempt = current, title = book, at = now } = {}) =>
  completionEstimate(title, readingActivityData({ timers, logs: [], attempts: [old, attempt] }, at), at);

test('a new attempt has an initial estimate from historical pace and 14/28-day habits', () => {
  const prediction = estimate();
  assert.equal(prediction.rate, 1);
  assert.equal(prediction.currentWeight, 0);
  assert.equal(prediction.readingDays, 15);
  assert.equal(+prediction.finishDate, +new Date(2027, 1, 26));
  assert.equal(estimate({ timers: history.slice(0, 2) }), null);
});

test('current reading gets more weight with evidence and adapts in both directions', () => {
  const faster = estimate({ timers: [...history, timer(1, 20, 0, 40, current)] });
  const slower = estimate({ timers: [...history, timer(1, 20, 0, 10, current)] });
  const two = estimate({ timers: [...history, timer(1, 20, 0, 40, current), timer(0, 20, 40, 80, current)] });
  assert.equal(faster.currentWeight, 20 / 110);
  assert.ok(two.currentWeight > faster.currentWeight);
  assert.ok(two.rate > faster.rate && faster.rate > 1 && slower.rate < 1);
  assert.ok(faster.readingDays < slower.readingDays && faster.finishDate < slower.finishDate);
  const wrongEdition = timer(1, 20, 0, 40, current, { edition_id: 'different-edition' });
  assert.equal(estimate({ timers: [...history, wrongEdition] }).currentWeight, 0);
});

test('extreme durations and brief timers have limited influence on predicted pace', () => {
  const short = timer(1, 1, 80, 85);
  const long = timer(0, 240, 85, 109);
  assert.equal(estimate({ timers: [...history, short] }).rate, 1);
  const outliers = estimate({ timers: [...history, short, long] });
  assert.ok(outliers.rate > 0.85);
  assert.ok(outliers.readingDays >= 12);
});

test('longer reading days shorten both estimates and missed days move the finish date', () => {
  const longer = [timer(17, 40, 0, 40), timer(8, 40, 40, 80), timer(5, 40, 80, 120), timer(2, 40, 120, 160)];
  assert.ok(estimate({ timers: longer }).readingDays < estimate().readingDays);
  assert.ok(estimate({ timers: longer }).finishDate < estimate().finishDate);
  const later = estimate({ at: new Date(2026, 11, 17) });
  assert.ok(later.finishDate > estimate().finishDate);
  assert.equal(later.readingDays, estimate().readingDays);
  assert.equal(estimate({ at: new Date(2027, 0, 3) }), null);
});

test('remaining pages follow the attempt, progress and verified edition corrections', () => {
  const small = estimate({ attempt: { ...current, current_page: 200 } });
  assert.equal(small.readingDays, 5);
  const verified = { ...book, page_count_verified: true, edition_page_count: 400 };
  assert.equal(estimate({ title: verified }).readingDays, 20);
  assert.equal(estimate({ title: { ...verified, display_edition_id: 'other' } }).readingDays, 15);
  assert.equal(estimate({ title: { ...book, edition_page_count: 400 }, attempt: { ...current, total_pages: null } }), null);
  assert.equal(estimate({ title: { ...book, printed_position_needs_confirmation: true } }), null);
  assert.equal(estimate({ attempt: { ...current, current_page: 300 } }), null);
  for (const status of ['Read', 'DNF', 'Paused']) assert.equal(estimate({ title: { ...book, overall_status: status } }), null);
});

test('rolling windows, averages and comparisons use today and the equivalent previous seven days', () => {
  const activity = readingActivityData({ timers: [...history, timer(0, 60, 80, 110)], attempts: [old], logs: [] }, now);
  const { current: thisWeek, previous, timeComparable, pagesComparable } = weeklyReadingActivity(activity, now);
  assert.deepEqual([thisWeek.seconds, thisWeek.pages, thisWeek.pace, thisWeek.meanSessionSeconds], [6000, 70, 42, 2000]);
  assert.deepEqual([previous.seconds, previous.pages, previous.pace], [1200, 20, 60]);
  assert.equal(+thisWeek.days[6].date, +localDay(now));
  assert.equal(+previous.days[6].date, +new Date(2026, 11, 3));
  assert.ok(timeComparable && pagesComparable);
  assert.match(readingActivitySection(activity, now), /\+400%/);
  assert.match(readingActivitySection(activity, now), /−30%/);
});

test('zero activity and limited records avoid misleading percentages or unavailable pace', () => {
  const empty = readingActivityData({ timers: [], attempts: [], logs: [] }, now);
  assert.equal(weeklyReadingActivity(empty, now).current.pace, null);
  assert.match(readingActivitySection(empty, now), /No recorded pace/);
  const recent = readingActivityData({ timers: [timer(0, 12, 0, 0)], attempts: [old], logs: [] }, now);
  const week = weeklyReadingActivity(recent, now);
  assert.equal(week.current.pace, 0);
  assert.equal(week.current.meanSessionPages, 0);
  assert.equal(week.timeComparable, false);
  assert.doesNotMatch(readingActivitySection(recent, now), /reading-activity-change/);
  const earlier = readingActivityData({ timers: [timer(18, 15, 0, 4), timer(0, 12, 4, 10)], attempts: [old], logs: [] }, now);
  assert.doesNotMatch(readingActivitySection(earlier, now), /reading-activity-change|Infinity|NaN/);
});

test('streak includes consecutive recorded days through yesterday until today is over', () => {
  const timers = Array.from({ length: 32 }, (_, index) => timer(index + 1, 15, 0, 0));
  const activity = readingActivityData({ timers, logs: [], attempts: [old] }, now);
  assert.equal(weeklyReadingActivity(activity, now).streak, 32);
  assert.equal(weeklyReadingActivity(activity, new Date(2026, 11, 11)).streak, 0);
});

test('timers, linked progress, manual corrections and repeated ranges count pages once per attempt', () => {
  const logs = [
    { id: 1, book_id: 'other', session_id: 'old', page: 0, logged_at: '2026-12-09T07:00:00', source: 'frontend' },
    { id: 2, book_id: 'other', session_id: 'old', page: 10, logged_at: '2026-12-09T10:10:00', source: 'manual' },
    { id: 3, book_id: 'other', session_id: 'old', page: 20, logged_at: '2026-12-10T08:01:00', source: 'nfc' },
    { id: 4, book_id: 'other', session_id: 'old', page: 8, logged_at: '2026-12-10T08:02:00', source: 'manual' },
    { id: 5, book_id: 'other', session_id: 'old', page: 25, logged_at: '2026-12-10T08:03:00', source: 'manual' },
    { id: 6, book_id: 'other', session_id: 'old', page: 100, logged_at: '2026-12-10T08:04:00', source: 'nfc' }
  ];
  const reading = timer(1, 20, 0, 20);
  const activity = readingActivityData({ timers: [reading, reading, { ...reading, id: 'duplicate' },
    timer(0, 20, 8, 20), timer(0, 15, 25, null, old, { id: 'skipped', progress_state: 'skipped', started_at: '2026-12-10T11:00:00', ended_at: '2026-12-10T11:15:00' }),
    timer(2, 45, 20, 100, old, { session_kind: 'test' }), timer(3, 40, 10, 25, old, { progress_state: 'pending' }),
    timer(4, 20, 10, 20, old, { ended_at: null }), timer(5, -20, 0, 20)
  ], attempts: [old], logs: [...logs, logs[4]] }, now);
  const { current: week } = weeklyReadingActivity(activity, now);
  assert.deepEqual([week.pages, week.seconds, week.pace], [25, 3300, 60]);
  const reread = { ...old, id: 'reread' };
  const after = readingActivityData({ timers: [reading, timer(0, 20, 0, 20, reread)], attempts: [old, reread], logs: [] }, now);
  assert.equal(weeklyReadingActivity(after, now).current.pages, 40);
});

test('local day assignment handles midnight and the 23-hour daylight-saving boundary', () => {
  const priorTimezone = process.env.TZ;
  try {
    process.env.TZ = 'Europe/London';
    const timed = timer(0, 20, 0, 20, old, { started_at: '2026-03-28T23:45:00Z', ended_at: '2026-03-29T00:05:00Z' });
    const time = new Date('2026-03-29T23:01:00Z');
    const { current: week, streak } = weeklyReadingActivity(readingActivityData({ timers: [timed], attempts: [old], logs: [] }, time), time);
    assert.deepEqual(week.days.slice(-3).map(day => [day.date.getDate(), day.seconds, day.pages]), [[28, 900, 0], [29, 300, 20], [30, 0, 0]]);
    assert.equal(streak, 2);
    assert.equal((week.days[6].date - week.days[5].date) / 3600_000, 23);
  } finally {
    if (priorTimezone === undefined) delete process.env.TZ;
    else process.env.TZ = priorTimezone;
  }
});

test('rolling periods use calendar dates and match the local clock on the prior final day', () => {
  const at = new Date(2026, 0, 3, 9, 15);
  for (const [selection, count, previousEnd] of [
    ['last-7', 7, new Date(2025, 11, 27)], ['last-30', 30, new Date(2025, 11, 4)]
  ]) {
    const result = readingPeriodWindows(selection, at);
    assert.equal(+result.end, +localDay(at));
    assert.equal(result.count, count);
    assert.equal(+result.previousEnd, +previousEnd);
    assert.equal(result.previousCount, count);
    assert.equal(result.previousCutoff.getHours(), 9);
    assert.equal(result.previousCutoff.getMinutes(), 15);
  }
});

test('monthly windows handle leap years, unequal months and year boundaries', () => {
  const february = readingPeriodWindows('last-month', new Date(2024, 2, 2));
  assert.deepEqual(february, {
    end: new Date(2024, 1, 29), count: 29, previousEnd: new Date(2024, 0, 31), previousCount: 31
  });
  const january = readingPeriodWindows('last-month', new Date(2026, 0, 2));
  assert.deepEqual([+january.end, +january.previousEnd, january.previousCount], [+new Date(2025, 11, 31), +new Date(2025, 10, 30), 30]);
  const limited = readingPeriodWindows('month-to-date', new Date(2025, 2, 31));
  assert.equal(limited.count, 31);
  assert.equal(limited.previousCount, 28);
  assert.equal(+limited.previousEnd, +new Date(2025, 1, 28));
  assert.equal(limited.previousCutoff, undefined);
  const matched = readingPeriodWindows('month-to-date', new Date(2024, 2, 29, 14));
  assert.equal(+matched.previousCutoff, +new Date(2024, 1, 29, 14));
});

test('the elapsed-day cutoff excludes later completed records and treats missing averages independently', () => {
  const late = timer(7, 35, 20, 22, old, {
    id: 'after-cutoff', started_at: new Date(2026, 11, 3, 18, 5).toISOString(), ended_at: new Date(2026, 11, 3, 18, 40).toISOString()
  });
  const skipped = timer(0, 20, null, null, old, { progress_state: 'skipped' });
  const measured = timer(1, 10, 22, 30);
  const source = { timers: [timer(12, 10, 0, 10), timer(7, 10, 10, 20), late, skipped, measured], logs: [], attempts: [old] };
  const report = readingActivityReport(readingActivityData(source, now), 'last-7', now);
  assert.deepEqual([report.previous.seconds, report.previous.pages, report.previous.meanSessionPages], [1200, 20, 10]);
  assert.deepEqual([report.current.seconds, report.current.meanSessionSeconds, report.current.meanSessionPages], [1800, 900, 8]);
  assert.equal(report.current.pace, 48);
  assert.equal(weeklyReadingActivity(readingActivityData({ ...source, timers: [skipped] }, now), now).current.meanSessionPages, null);
});

test('rounded percentage changes require a positive observed baseline', () => {
  assert.deepEqual([percentageChange(112, 100), percentageChange(83, 100), percentageChange(100, 100)], [12, -17, 0]);
  assert.equal(percentageChange(0, 100), -100);
  for (const result of [percentageChange(5, 0), percentageChange(0, 0), percentageChange(0, null), percentageChange(null, 5), percentageChange(8, 5, false)]) {
    assert.equal(result, null);
  }
  assert.equal(percentageChange(12 / 30, 12 / 31), 3);
});

test('cumulative pages retain empty dates and each period ends after its own observations', () => {
  const series = values => cumulativeReadingPages(values.map((pages, i) => ({ date: new Date(2024, 1, i + 1), pages })));
  assert.deepEqual(series([0, 9, 0, 4]).map(day => day.cumulative), [0, 9, 9, 13]);
  assert.deepEqual(series([10, 0]).map(day => day.cumulative), [10, 10]);
});

test('heatmap aligns Monday first across months and uses fixed duration thresholds', () => {
  const days = Array.from({ length: 3 }, (_, i) => ({ date: new Date(2024, 1, 28 + i), seconds: i * 900 }));
  const calendar = readingCalendar(days, days.at(-1).date);
  assert.equal(calendar[0].date.getDay(), 1);
  assert.deepEqual(calendar.slice(2, 5).map(cell => [cell.date.getDate(), cell.level]), [[28, 0], [29, 2], [1, 3]]);
  assert.deepEqual(calendar.map(cell => cell.future), [false, false, false, false, false, true, true]);
  assert.deepEqual([0, 1, 899, 900, 1799, 1800, 3599, 3600].map(readingHeatLevel), [0, 1, 1, 2, 2, 3, 3, 4]);
});

test('pace scales keep zeros, omit gaps and leave room around single or closely spaced values', () => {
  assert.deepEqual(readingPaceScale([null, null]), { min: 0, max: 10 });
  assert.deepEqual(readingPaceScale([null, 0]), { min: 0, max: 6 });
  assert.deepEqual(readingPaceScale([80, null]), readingPaceScale([80, 80]));
  const { min, max } = readingPaceScale([91, 90, null, 89]);
  assert.ok(min < 89 && max > 91 && max - min >= 25);
});
