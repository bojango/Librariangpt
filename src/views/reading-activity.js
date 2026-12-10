import { esc } from '../ui/format.js';
import {
  cumulativeReadingPages, defaultReadingPeriod, hourlyPace, localDay, percentageChange,
  readReadingPeriod, readingActivityReport, readingCalendar, readingPaceScale, readingPeriods
} from '../utils/reading-activity.js';

const titles = ['Reading time', 'Pages read', 'Reading consistency', 'Reading pace'];
const number = new Intl.NumberFormat('en-GB', { maximumFractionDigits: 1 });
const shortDate = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short' });
const longDate = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', year: 'numeric' });
const month = new Intl.DateTimeFormat('en-GB', { month: 'short' });
const weekday = new Intl.DateTimeFormat('en-GB', { weekday: 'short' });
const weekdays = ['Mo', 'Tu', 'We', 'Th', 'Fr', 'Sa', 'Su'];
const clock = new Intl.DateTimeFormat('en-GB', { hour: '2-digit', minute: '2-digit', second: '2-digit' });
const figure = value => value == null ? '—' : number.format(value);

function duration(seconds, exact = false) {
  if (seconds == null) return '—';
  const total = exact ? Math.round(seconds) : Math.floor(seconds);
  if (!exact && seconds > 0 && total < 60) return '<1m';
  const minutes = Math.floor(total / 60);
  const hours = Math.floor(minutes / 60);
  const main = hours ? `${hours}h ${String(minutes % 60).padStart(2, '0')}m` : `${minutes}m`;
  return exact && total % 60 ? `${main} ${total % 60}s` : main;
}

function dateRange(days) {
  const first = days[0].date;
  const last = days.at(-1).date;
  if (+first === +last) return longDate.format(last);
  const start = (first.getFullYear() === last.getFullYear() ? shortDate : longDate).format(first);
  return `${start} – ${longDate.format(last)}`;
}

function detailAttributes(text) {
  return `data-activity-detail="${esc(text)}" aria-label="${esc(text.replaceAll('\n', '. '))}"`;
}

function metric(label, current, previous, previousRange, {
  format = figure, comparable = true, value = format(current), live = false
} = {}) {
  const percent = live ? null : percentageChange(current, previous, comparable);
  const badge = percent == null ? '' : `${percent > 0 ? '+' : percent < 0 ? '−' : ''}${number.format(Math.abs(percent))}%`;
  const direction = percent > 0 ? 'up' : percent < 0 ? 'down' : 'flat';
  const details = `${label}: ${format(current, true)}\nPrevious (${previousRange}): ${format(previous, true)}\nChange: ${badge}`;
  return `<div><div class="reading-activity-figure"><strong>${esc(value)}</strong>
    ${badge ? `<button type="button" class="reading-activity-change is-${direction}" ${detailAttributes(details)}>${badge}</button>` : ''}</div>
    <span class="reading-activity-metric-label">${label}</span></div>`;
}

function mark(detail, index, attributes = '') {
  return `<button type="button" data-activity-mark ${detailAttributes(detail)} tabindex="${index === 0 ? 0 : -1}" ${attributes}></button>`;
}

function dateLabels(days, elapsed = false) {
  const shown = days.length <= 7 ? days.map((_, index) => index)
    : Array.from({ length: 5 }, (_, index) => Math.round(index * (days.length - 1) / 4));
  return `<div class="reading-activity-axis" aria-hidden="true">${days.map((day, index) => {
    if (!shown.includes(index)) return '';
    const left = 100 * (index + .5) / days.length;
    return `<span style="--x:${left}%">${elapsed ? index + 1 : (days.length === 7 ? weekday : shortDate).format(day.date)}</span>`;
  }).join('')}</div>`;
}

function chart(label, contents) {
  return `<div class="reading-activity-chart" role="group" aria-label="${label}">${contents}</div>`;
}

function timeChart(days) {
  const top = Math.max(1, ...days.map(day => day.seconds));
  return chart('Daily reading time', `<div class="reading-activity-bands reading-activity-plot" style="--columns:${days.length}">
    ${days.map((day, index) => mark(`${longDate.format(day.date)}\n${duration(day.seconds, true)} reading time`, index,
      `class="reading-activity-bar${day.seconds ? ' has-activity' : ''}" style="--bar:${day.seconds / top * 100}%"`)).join('')}
    </div>${dateLabels(days)}`);
}

const pointX = (index, count) => (index + .5) / count * 1000;
const path = points => points.map(([x, y], index) => `${index ? 'L' : 'M'}${x} ${y}`).join(' ');
const plot = (svg, buttons, count) => `<div class="reading-activity-plot">
  <svg class="reading-activity-trend" viewBox="0 0 1000 100" preserveAspectRatio="none" aria-hidden="true">${svg}</svg>
  <div class="reading-activity-bands reading-activity-targets" style="--columns:${count}">${buttons}</div>
  </div>`;

function pagesChart(current, previous, hasHistory) {
  const thisSeries = cumulativeReadingPages(current);
  const pastSeries = hasHistory ? cumulativeReadingPages(previous) : [];
  const days = current.length >= previous.length || !hasHistory ? current : previous;
  const count = days.length;
  const top = Math.max(1, thisSeries.at(-1).cumulative, pastSeries.at(-1)?.cumulative || 0);
  const coords = series => [[0, 97], ...series.map((day, index) => [pointX(index, count), 97 - day.cumulative / top * 90])];
  const solid = coords(thisSeries);
  const dashed = coords(pastSeries);
  const svg = `<path class="reading-activity-area" d="${path(solid)} L${solid.at(-1)[0]} 97 Z"/>
    <path class="reading-activity-line" d="${path(solid)}"/>
    ${hasHistory ? `<path class="reading-activity-line is-previous" d="${path(dashed)}"/>` : ''}`;
  const describe = (label, day) => `${label} · ${longDate.format(day.date)}\n${figure(day.pages)} pages that day · ${figure(day.cumulative)} cumulative`;
  const buttons = days.map((_, index) => {
    const details = [
      thisSeries[index] && describe('Current', thisSeries[index]),
      pastSeries[index] && describe('Previous', pastSeries[index])
    ].filter(Boolean);
    return mark(details.join('\n'), index);
  }).join('');
  return chart('Cumulative pages by elapsed day', `${plot(svg, buttons, count)}${dateLabels(days, true)}
    <div class="reading-activity-legend"><span class="current-series">Current</span>
    ${hasHistory ? '<span class="previous-series">Previous</span>' : '<span>Previous data unavailable</span>'}
    <span class="elapsed-days">Elapsed day</span></div>`);
}

function consistencyChart(days, selection, today) {
  const describe = day => `${longDate.format(day.date)}\n${duration(day.seconds, true)} reading time · ${figure(day.pages)} pages · ${day.sessions} ${day.sessions === 1 ? 'session' : 'sessions'} completed`;
  if (selection === defaultReadingPeriod) {
    return chart('Daily reading activity', `<div class="reading-activity-bands reading-activity-strip" style="--columns:7">
      ${days.map((day, index) => mark(describe(day), index, `data-level="${day.seconds || day.pages ? 4 : 0}"`)).join('')}
      </div>${dateLabels(days)}`);
  }
  const cells = readingCalendar(days, today, selection === 'month-to-date');
  const months = days.filter((day, index) => !index || day.date.getDate() === 1).map(day => month.format(day.date)).join(' – ');
  let index = 0;
  return chart('Reading calendar, Monday to Sunday', `<div class="reading-activity-calendar">
    <div class="reading-activity-calendar-header"><span>${months}</span>
      <span class="reading-activity-legend" aria-label="Less to more reading time">Less ${[0, 1, 2, 3, 4].map(level => `<i data-level="${level}" aria-hidden="true"></i>`).join('')} More</span>
    </div>
    <div class="reading-activity-calendar-grid">
      ${weekdays.map(day => `<span aria-hidden="true">${day}</span>`).join('')}
      ${cells.map(cell => cell.day ? mark(describe(cell.day), index++, `data-level="${cell.level}"`)
        : `<span ${cell.future ? 'class="is-future" title="Future date"' : ''} aria-hidden="true"></span>`).join('')}
    </div></div>`);
}

function paceChart(days) {
  const values = days.map(day => hourlyPace(day.timedPages, day.paceSeconds));
  const { min, max } = readingPaceScale(values);
  const points = values.map((value, i) => value == null ? null : [pointX(i, days.length), 93 - (value - min) / (max - min) * 86]);
  const references = [7, 50, 93].map(y => `<path class="reading-activity-reference" d="M0 ${y} H1000"/>`).join('');
  const lines = points.map((point, index) => point && points[index - 1]
    ? `<path class="reading-activity-line" d="${path([points[index - 1], point])}"/>` : '').join('');
  const buttons = days.map((day, index) => {
    const rate = values[index];
    const text = rate == null ? 'No recorded pace' : `${figure(rate)} pages per hour`;
    const marker = rate == null ? '' : `class="reading-activity-point" style="--y:${points[index][1]}%"`;
    return mark(`${longDate.format(day.date)}\n${text}`, index, marker);
  }).join('');
  return chart('Daily reading pace', `<div class="reading-activity-pace">
    <div class="reading-activity-pace-axis" aria-hidden="true"><span>${figure(max)}</span><span>${figure((min + max) / 2)}</span><span>${figure(min)}</span></div>
    <div>${plot(references + lines, buttons, days.length)}${dateLabels(days)}</div>
    ${points.every(point => !point) ? '<p class="reading-activity-no-pace">No recorded pace</p>' : ''}
    </div>`);
}

function card(index, metrics, graph) {
  return `<article class="hero reading-activity-card" aria-label="${titles[index]}">
    <h3 class="eyebrow">${titles[index]}</h3>
    <div class="reading-activity-metrics" style="--columns:${metrics.length}">${metrics.join('')}</div>
    ${graph}<p class="reading-activity-detail" role="status" hidden></p>
  </article>`;
}

export function readingActivitySection(activity, now = new Date(), selection = readReadingPeriod()) {
  const heading = '<div class="section-header"><h2 id="reading-activity-title">Reading activity</h2></div>';
  if (!activity) return `<section class="section" id="reading-activity" aria-labelledby="reading-activity-title">${heading}<div class="empty-shelf" role="status">${activity === null ? 'Loading reading activity…' : 'Reading activity is temporarily unavailable.'}</div></section>`;
  const { current, previous, previousCutoff, streak, timeComparable, pagesComparable } = readingActivityReport(activity, selection, now);
  const period = dateRange(current.days);
  const previousRange = dateRange(previous.days) + (previousCutoff ? ` through ${clock.format(previousCutoff)} local time` : '');
  const count = current.days.length;
  const priorCount = previous.days.length;
  const compare = (label, value, prior, options) => metric(label, value, prior, previousRange, options);
  const priorActiveRate = previous.activeDays / priorCount * 100;
  const currentActiveRate = current.activeDays / count * 100;
  const cards = [
    card(0, [
      compare('Per day', current.seconds / count, previous.seconds / priorCount, { format: duration, comparable: timeComparable }),
      compare('Total time', current.seconds, previous.seconds, { format: duration, comparable: timeComparable }),
      compare('Per session', current.meanSessionSeconds, previous.meanSessionSeconds, { format: duration })
    ], timeChart(current.days)),
    card(1, [
      compare('Per day', current.pages / count, previous.pages / priorCount, { comparable: pagesComparable }),
      compare('Total pages', current.pages, previous.pages, { comparable: pagesComparable }),
      compare('Per session', current.meanSessionPages, previous.meanSessionPages)
    ], pagesChart(current.days, previous.days, pagesComparable || previous.pages > 0)),
    card(2, [
      compare('Active reading days', currentActiveRate, priorActiveRate, {
        format: value => `${figure(value)}% active`, value: `${current.activeDays} / ${count} days`,
        comparable: timeComparable || pagesComparable
      }),
      compare('Current streak · live', streak, null, { value: `${streak} ${streak === 1 ? 'day' : 'days'}`, live: true })
    ], consistencyChart(current.days, selection, localDay(now))),
    card(3, [compare('Pages per hour', current.pace, previous.pace)], paceChart(current.days))
  ];
  return `<section class="section" id="reading-activity" aria-labelledby="reading-activity-title" data-period="${selection}">
    ${heading}<button type="button" class="reading-activity-period" id="reading-activity-period"
      popovertarget="reading-activity-period-options" aria-label="${period}, ${readingPeriods[selection]}. Choose reporting period">${period}</button>
    <div class="reading-activity-period-options" id="reading-activity-period-options" popover aria-label="Reporting period">
      ${Object.entries(readingPeriods).map(([key, label]) => `<button type="button" data-activity-period="${key}"
        aria-pressed="${key === selection}">${label}</button>`).join('')}
      <p>Previous: ${previousRange}</p>
      ${previousCutoff ? '<p>Today and the comparison end date use the same local time.</p>' : ''}
    </div>
    <div class="reading-activity-track" id="reading-activity-track" tabindex="0" role="group" aria-label="Reading activity cards" aria-describedby="reading-activity-period">
      ${cards.join('')}
    </div>
    <div class="reading-activity-dots" role="group" aria-label="Choose an activity card">
      ${titles.map((title, index) => `<button type="button" aria-label="Show ${title.toLowerCase()}" aria-controls="reading-activity-track"${index === 0 ? ' aria-current="true"' : ''}></button>`).join('')}
    </div>
  </section>`;
}
