import { completedReadingInterval } from './reading-time.js';
import { positivePageCount, recordedReadingPageCount } from './reading-pages.js';

const MINUTE = 60_000;
const validDate = value => value ? Date.parse(value) : NaN;
const page = value => Number.isSafeInteger(value) && value >= 0;
const sum = (rows, field) => rows.reduce((total, row) => total + row[field], 0);

export const readingPeriods = Object.freeze({
  'last-7': 'Last 7 days',
  'last-30': 'Last 30 days',
  'last-month': 'Last month',
  'month-to-date': 'Month to date'
});
export const defaultReadingPeriod = 'last-7';
const periodKey = 'reading-room-activity-period';
let selectedReadingPeriod;

export function readReadingPeriod() {
  if (selectedReadingPeriod) return selectedReadingPeriod;
  try {
    const selection = localStorage.getItem(periodKey);
    if (Object.hasOwn(readingPeriods, selection)) return selection;
  } catch { /* Storage can be disabled. */ }
  return defaultReadingPeriod;
}

export function saveReadingPeriod(selection) {
  if (!Object.hasOwn(readingPeriods, selection)) return;
  selectedReadingPeriod = selection;
  try { localStorage.setItem(periodKey, selection); } catch { /* Keep the in-memory selection. */ }
}

export function localDay(date) {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate());
}

export function offsetLocalDay(date, offset) {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate() + offset);
}

// Timed duration is split at local midnight. Pages and pace are attributed
// to the finishing day of the timer or the day of a manual progress entry.
export function readingActivityData({ timers, logs, attempts }, now = new Date()) {
  const byAttempt = new Map(attempts.filter(attempt => attempt.id && attempt.book_id).map(attempt => [attempt.id, attempt]));
  const days = new Map();
  const timed = [];
  let timeSince = Infinity;
  let pagesSince = Infinity;
  function dayAt(time) {
    const date = localDay(new Date(time));
    const key = +date;
    if (!days.has(key)) days.set(key, { date, seconds: 0, pages: 0, timedPages: 0, paceSeconds: 0, sessions: 0, sessionSeconds: 0, measuredPageSessions: 0 });
    return days.get(key);
  }

  const seenTimers = new Set();
  const intervals = timers.map(timer => ({ timer, interval: completedReadingInterval(timer) }))
    .filter(({ timer, interval }) => timer.id && timer.book_id && interval && interval.end > interval.start
      && interval.end <= now && ['submitted', 'skipped'].includes(timer.progress_state))
    .sort((a, b) => a.interval.start - b.interval.start || a.interval.end - b.interval.end || a.timer.id.localeCompare(b.timer.id));
  let lastEnd = -Infinity;
  const events = [];
  for (const { timer, interval: { start, end } } of intervals) {
    if (seenTimers.has(timer.id) || start < lastEnd) continue;
    seenTimers.add(timer.id);
    lastEnd = end;
    timeSince = Math.min(timeSince, start);
    for (let cursor = start; cursor < end;) {
      const boundary = +offsetLocalDay(new Date(cursor), 1);
      const sliceEnd = Math.min(boundary, end);
      dayAt(cursor).seconds += (sliceEnd - cursor) / 1000;
      cursor = sliceEnd;
    }
    const seconds = (end - start) / 1000;
    const day = dayAt(end);
    day.sessions++;
    day.sessionSeconds += seconds;
    const attempt = byAttempt.get(timer.reading_session_id);
    if (timer.progress_state === 'submitted' && attempt?.book_id === timer.book_id
      && page(timer.start_page) && page(timer.end_page) && timer.end_page >= timer.start_page) {
      events.push({ at: start, order: 2, timer, attempt });
      events.push({ at: end, order: 0, timer, attempt, seconds });
    }
  }

  const seenLogs = new Set();
  for (const log of logs) {
    const at = validDate(log.logged_at);
    const attempt = byAttempt.get(log.session_id);
    if (log.id == null || seenLogs.has(log.id) || attempt?.book_id !== log.book_id
      || !page(log.page) || (log.total_pages_snapshot != null && log.page > log.total_pages_snapshot)
      || !Number.isFinite(at) || at > now || log.source === 'nfc') continue;
    seenLogs.add(log.id);
    events.push({ at, order: 1, log, attempt });
  }

  const highWater = new Map();
  const paceStarts = new Map();
  events.sort((a, b) => a.at - b.at || a.order - b.order || (a.log?.id ?? 0) - (b.log?.id ?? 0));
  for (const { at, order, timer, attempt, seconds, log } of events) {
    const prior = highWater.get(attempt.id);
    if (order === 2) {
      paceStarts.set(timer.id, Math.max(prior ?? 0, timer.start_page));
      highWater.set(attempt.id, Math.max(prior ?? 0, timer.start_page));
      continue;
    }
    const newPage = log ? log.page : timer.end_page;
    const baselineOnly = log && (prior == null || ['import', 'migration'].includes(log.source));
    highWater.set(attempt.id, Math.max(prior ?? 0, newPage));
    if (!log || !['import', 'migration'].includes(log.source)) pagesSince = Math.min(pagesSince, at);
    if (baselineOnly) continue;
    const day = dayAt(at);
    day.pages += Math.max(0, newPage - prior);
    if (timer) {
      const paceStart = paceStarts.get(timer.id);
      const measuredPages = newPage - paceStart;
      // An unchanged submitted page is a measured zero. Do not treat a
      // repeated positive range or a downward correction as a zero sample.
      if (measuredPages > 0 || (measuredPages === 0 && newPage === timer.start_page)) {
        const sample = { at, pages: measuredPages, seconds, attemptId: attempt.id, editionId: timer.edition_id };
        timed.push(sample);
        day.timedPages += measuredPages;
        day.paceSeconds += seconds;
        day.measuredPageSessions++;
      }
    }
  }
  return { days, timed, timeSince, pagesSince, byAttempt, source: { timers, logs, attempts } };
}

function windowDays(activity, endDay, count) {
  return Array.from({ length: count }, (_, index) => {
    const date = offsetLocalDay(endDay, index - count + 1);
    return activity.days.get(+date) || { date, seconds: 0, pages: 0, timedPages: 0, paceSeconds: 0, sessions: 0, sessionSeconds: 0, measuredPageSessions: 0 };
  });
}

const active = day => day && (day.seconds > 0 || day.pages > 0);
export const hourlyPace = (pages, seconds) => seconds > 0 ? pages * 3600 / seconds : null;

function summarise(days) {
  const seconds = sum(days, 'seconds');
  const pages = sum(days, 'pages');
  const sessions = sum(days, 'sessions');
  const measuredPageSessions = sum(days, 'measuredPageSessions');
  return {
    days, seconds, pages, activeDays: days.filter(active).length,
    pace: hourlyPace(sum(days, 'timedPages'), sum(days, 'paceSeconds')),
    meanSessionSeconds: sessions ? sum(days, 'sessionSeconds') / sessions : null,
    meanSessionPages: measuredPageSessions ? sum(days, 'timedPages') / measuredPageSessions : null
  };
}

export function readingPeriodWindows(selection, now = new Date()) {
  const today = localDay(now);
  const year = today.getFullYear();
  const month = today.getMonth();
  const lastMonthEnd = new Date(year, month, 0);
  if (selection === 'last-month') {
    const earlierMonthEnd = new Date(year, month - 1, 0);
    return { end: lastMonthEnd, count: lastMonthEnd.getDate(), previousEnd: earlierMonthEnd, previousCount: earlierMonthEnd.getDate() };
  }
  const count = selection === 'month-to-date' ? today.getDate() : selection === 'last-30' ? 30 : 7;
  const previousCount = selection === 'month-to-date' ? Math.min(count, lastMonthEnd.getDate()) : count;
  const previousEnd = selection === 'month-to-date' ? new Date(year, month - 1, previousCount) : offsetLocalDay(today, -count);
  let previousCutoff;
  if (previousCount === count) {
    previousCutoff = new Date(+previousEnd);
    previousCutoff.setHours(now.getHours(), now.getMinutes(), now.getSeconds(), now.getMilliseconds());
    // A skipped DST hour can move the local clock forward. Keep it within the selected date.
    previousCutoff = new Date(Math.min(+previousCutoff, +offsetLocalDay(previousEnd, 1) - 1));
  }
  return { end: today, count, previousEnd, previousCount, previousCutoff };
}

export function readingActivityReport(activity, selection = defaultReadingPeriod, now = new Date()) {
  const today = localDay(now);
  const { end, count, previousEnd, previousCount, previousCutoff } = readingPeriodWindows(selection, now);
  const previousActivity = previousCutoff ? readingActivityData(activity.source, previousCutoff) : activity;
  const current = summarise(windowDays(activity, end, count));
  const previous = summarise(windowDays(previousActivity, previousEnd, previousCount));
  const previousStart = +previous.days[0].date;
  let streakDay = active(activity.days.get(+today)) ? today : offsetLocalDay(today, -1);
  let streak = 0;
  while (active(activity.days.get(+streakDay))) {
    streak++;
    streakDay = offsetLocalDay(streakDay, -1);
  }
  return {
    current, previous, previousCutoff, streak,
    timeComparable: +localDay(new Date(activity.timeSince)) <= previousStart,
    pagesComparable: +localDay(new Date(activity.pagesSince)) <= previousStart
  };
}

export function weeklyReadingActivity(activity, now = new Date()) {
  return readingActivityReport(activity, defaultReadingPeriod, now);
}

export function percentageChange(current, previous, comparable = true) {
  if (!comparable || !Number.isFinite(current) || !Number.isFinite(previous) || previous <= 0) return null;
  const difference = current - previous;
  const percent = Math.round(Math.abs(difference) / previous * 100);
  return percent * Math.sign(difference) || 0;
}

export function cumulativeReadingPages(days) {
  let cumulative = 0;
  return days.map(day => ({ ...day, cumulative: cumulative += day.pages }));
}

export function readingHeatLevel(seconds) {
  if (seconds <= 0) return 0;
  if (seconds < 15 * 60) return 1;
  if (seconds < 30 * 60) return 2;
  return seconds < 60 * 60 ? 3 : 4;
}

export function readingCalendar(days, today, throughMonthEnd = false) {
  const mondayIndex = date => (date.getDay() + 6) % 7;
  const start = offsetLocalDay(days[0].date, -mondayIndex(days[0].date));
  const last = days.at(-1).date;
  const end = throughMonthEnd ? new Date(last.getFullYear(), last.getMonth() + 1, 0) : last;
  const sunday = offsetLocalDay(end, 6 - mondayIndex(end));
  const byDate = new Map(days.map(day => [+day.date, day]));
  const cells = [];
  for (let date = start; date <= sunday; date = offsetLocalDay(date, 1)) {
    const day = byDate.get(+date);
    cells.push({ date, day, future: date > today, level: day ? readingHeatLevel(day.seconds) : 0 });
  }
  return cells;
}

export function readingPaceScale(values) {
  const observed = values.filter(value => value != null);
  if (!observed.length) return { min: 0, max: 10 };
  const lowest = Math.min(...observed);
  const highest = Math.max(...observed);
  const padding = Math.max(5, highest * 0.15, (highest - lowest) * 0.12);
  const roughStep = (highest - Math.max(0, lowest - padding) + padding) / 3;
  const magnitude = 10 ** Math.floor(Math.log10(roughStep));
  const step = ([1, 2, 5, 10].find(value => value >= roughStep / magnitude) || 10) * magnitude;
  return { min: Math.max(0, Math.floor((lowest - padding) / step) * step), max: Math.ceil((highest + padding) / step) * step };
}

function median(sorted) {
  return (sorted[Math.floor((sorted.length - 1) / 2)] + sorted[Math.floor(sorted.length / 2)]) / 2;
}

function predictionPace(samples, minimumCount, minimumMinutes) {
  // Exclude implausible rates and very short sessions, then cap the influence
  // of each sample and winsorise rates around their median.
  const rates = samples.map(({ pages, seconds }) => ({ rate: pages * 60 / seconds, minutes: seconds / 60 }))
    .filter(({ rate, minutes }) => minutes >= 3 && rate >= 0.1 && rate <= 6)
    .sort((a, b) => a.rate - b.rate);
  if (rates.length < minimumCount) return null;
  const typicalRate = median(rates.map(row => row.rate));
  const weightLimit = Math.min(45, 1.5 * median(rates.map(row => row.minutes).sort((a, b) => a - b)));
  const minutes = rates.reduce((total, row) => total + Math.min(weightLimit, row.minutes), 0);
  if (minutes < minimumMinutes) return null;
  const weighted = rates.reduce((total, row) => total
    + Math.max(typicalRate / 2, Math.min(typicalRate * 2, row.rate)) * Math.min(weightLimit, row.minutes), 0);
  return { rate: weighted / minutes, minutes };
}

export function completionEstimate(book, activity, now = new Date()) {
  if (!activity || book.overall_status !== 'Currently Reading' || book.printed_position_needs_confirmation) return null;
  const attempts = [...activity.byAttempt.values()];
  const attempt = attempts.find(row => row.book_id === book.id && row.status === 'Reading');
  if (!attempt || !page(attempt.current_page)) return null;
  const editionId = attempt.edition_id || book.current_edition_id;
  const editionMatches = editionId && (book.display_edition_id || book.current_edition_id) === editionId;
  const verifiedPages = editionMatches && book.page_count_verified ? positivePageCount(book.edition_page_count) : null;
  const length = verifiedPages ?? positivePageCount(attempt.total_pages)
    ?? (editionId === book.current_edition_id ? recordedReadingPageCount(book) : null);
  if (!length || length <= attempt.current_page) return null;
  const today = localDay(now);
  const paceStart = +offsetLocalDay(today, -89);
  const recent = activity.timed.filter(sample => sample.at >= paceStart);
  const history = predictionPace(recent.filter(sample => sample.attemptId !== attempt.id), 3, 30);
  const own = recent.filter(sample => sample.attemptId === attempt.id && (!editionId || sample.editionId === editionId));
  const current = predictionPace(own, 1, 3);
  if (!history && !predictionPace(own, 3, 30)) return null;
  const currentWeight = history ? (current?.minutes ?? 0) / ((current?.minutes ?? 0) + 90) : 1;
  const rate = (history?.rate ?? 0) * (1 - currentWeight) + (current?.rate ?? 0) * currentWeight;
  const longer = windowDays(activity, today, 28);
  // Active-day duration describes timed days. Manual-only activity has no
  // observed duration and is still counted separately on the consistency card.
  const recordedDurations = longer.filter(day => day.seconds > 0).map(day => day.seconds).sort((a, b) => a - b);
  if (recordedDurations.length < 3) return null;
  const typicalDayLimit = 2 * median(recordedDurations);
  const habits = days => {
    const timedDays = days.filter(day => day.seconds > 0);
    const minutes = timedDays.reduce((total, day) => total + Math.min(day.seconds, typicalDayLimit), 0) / 60;
    return { minutes, calendar: minutes / days.length, frequency: timedDays.length / days.length, count: timedDays.length };
  };
  const recentHabit = habits(longer.slice(-14));
  const baselineHabit = habits(longer);
  if (baselineHabit.minutes < 30 || !recentHabit.count) return null;
  const perCalendarDay = 0.7 * recentHabit.calendar + 0.3 * baselineHabit.calendar;
  const frequency = 0.7 * recentHabit.frequency + 0.3 * baselineHabit.frequency;
  const remainingMinutes = (length - attempt.current_page) / rate;
  const readingDays = Math.ceil(remainingMinutes / (perCalendarDay / frequency));
  const calendarDays = Math.ceil(remainingMinutes / perCalendarDay);
  // Today's logged activity is already reflected in the current page. Day one
  // is tomorrow, so today's planned reading is never assumed or counted twice.
  return { finishDate: offsetLocalDay(today, calendarDays), readingDays, currentWeight, rate };
}
