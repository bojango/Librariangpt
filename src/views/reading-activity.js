import { esc } from '../ui/format.js';
import { hourlyPace, weeklyReadingActivity } from '../utils/reading-activity.js';

const titles = ['Reading time', 'Pages read', 'Reading consistency', 'Reading pace'];
const number = new Intl.NumberFormat('en-GB', { maximumFractionDigits: 1 });
const shortDate = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short' });
const longDate = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', year: 'numeric' });
const weekday = new Intl.DateTimeFormat('en-GB', { weekday: 'short' });

function duration(seconds) {
  if (seconds == null) return '—';
  if (seconds > 0 && seconds < 60) return '<1m';
  const minutes = Math.floor(seconds / 60);
  const hours = Math.floor(minutes / 60);
  return hours ? `${hours}h ${String(minutes % 60).padStart(2, '0')}m` : `${minutes}m`;
}

function change(current, previous, comparable, { label, higher, lower, empty, recorded }) {
  if (!current && !previous) return empty;
  if (!comparable) return 'Earlier records are limited.';
  if (!previous) return recorded;
  const percent = Math.round(Math.abs(current - previous) / previous * 100);
  if (!percent) return current === previous ? `${label} unchanged from the previous 7 days.`
    : `${label} within 1% of the previous 7 days.`;
  return `${percent}% ${current > previous ? higher : lower} than the previous 7 days.`;
}

function chart(days, kind, getValue, describe) {
  const values = days.map(getValue);
  const top = Math.max(1, ...values);
  const description = days.map((day, index) => `${shortDate.format(day.date)}, ${describe(values[index])}`).join('; ');
  let marks;
  if (kind === 'pace') {
    const points = values.map((value, index) => value == null ? null : { x: 20 + index * 40, y: 48 - value / top * 40 });
    marks = `<svg class="reading-activity-trend" viewBox="0 0 280 54" preserveAspectRatio="none" aria-hidden="true">
      ${points.map((point, index) => point && points[index - 1] ? `<line x1="${points[index - 1].x}" y1="${points[index - 1].y}" x2="${point.x}" y2="${point.y}" vector-effect="non-scaling-stroke"/>` : '').join('')}
      ${points.map(point => point ? `<circle cx="${point.x}" cy="${point.y}" r="2.8"/>` : '').join('')}
    </svg>`;
  } else {
    marks = `<div class="reading-activity-marks" aria-hidden="true">${values.map(value => `<span class="${value ? 'has-activity' : ''}" style="--bar:${value / top * 100}%"></span>`).join('')}</div>`;
  }
  return `<div class="reading-activity-chart reading-activity-chart--${kind}" role="img" aria-label="${esc(description)}">${marks}<div class="reading-activity-chart-labels" aria-hidden="true">${days.map(day => `<span>${weekday.format(day.date)}</span>`).join('')}</div></div>`;
}

function card(index, value, label, secondary, secondaryLabel, graph, comparison) {
  return `<article class="hero reading-activity-card" aria-label="${titles[index]}">
    <h3 class="eyebrow">${titles[index]}</h3>
    <div class="reading-activity-metrics">
      <div><strong>${esc(value)}</strong><span>${label}</span></div>
      <div><strong>${esc(secondary)}</strong><span>${secondaryLabel}</span></div>
    </div>
    ${graph}
    <p class="reading-activity-comparison">${comparison}</p>
  </article>`;
}

export function readingActivitySection(activity, now = new Date()) {
  const heading = '<div class="section-header"><h2 id="reading-activity-title">Reading activity</h2></div>';
  if (!activity) return `<section class="section" id="reading-activity" aria-labelledby="reading-activity-title">${heading}<div class="empty-shelf" role="status">${activity === null ? 'Loading reading activity…' : 'Reading activity is temporarily unavailable.'}</div></section>`;
  const { current, previous, streak, timeComparable, pagesComparable } = weeklyReadingActivity(activity, now);
  const dateStart = current.days[0].date;
  const dateEnd = current.days.at(-1).date;
  const period = `${(dateStart.getFullYear() === dateEnd.getFullYear() ? shortDate : longDate).format(dateStart)} – ${longDate.format(dateEnd)}`;
  const timeComment = change(current.seconds, previous.seconds, timeComparable, {
    label: 'Reading time', higher: 'more reading time', lower: 'less reading time',
    empty: 'No reading time recorded in either period.', recorded: 'No reading time recorded in the previous 7 days.'
  });
  const pagesComment = change(current.pages, previous.pages, pagesComparable, {
    label: 'Pages read', higher: 'more pages', lower: 'fewer pages',
    empty: 'No page increases recorded in either period.', recorded: 'No page increases recorded in the previous 7 days.'
  });
  const consistencyComment = !current.activeDays && !previous.activeDays ? 'No activity recorded in either period.'
    : !(timeComparable || pagesComparable) ? 'Earlier records are limited.'
      : `${current.activeDays} recorded reading ${current.activeDays === 1 ? 'day' : 'days'} compared with ${previous.activeDays} in the previous 7 days.`;
  const paceDifference = current.pace != null && previous.pace != null
    ? Math.round(current.pace - previous.pace) : null;
  const paceComment = current.pace == null ? 'No measurable timed page progress in this period.'
    : paceDifference == null ? 'No comparable pace recorded in the previous 7 days.'
      : paceDifference === 0 ? 'Average reading pace within 1 page per hour of the previous 7 days.'
        : `Average reading pace was ${Math.abs(paceDifference)} ${Math.abs(paceDifference) === 1 ? 'page' : 'pages'} per hour ${paceDifference > 0 ? 'higher' : 'lower'}.`;
  const cards = [
    card(0, duration(current.seconds / 7), 'Per calendar day', duration(current.seconds), 'Total time',
      chart(current.days, 'bars', day => day.seconds, value => value ? duration(value) : 'no time recorded'), timeComment),
    card(1, number.format(current.pages / 7), 'Pages per calendar day', number.format(current.pages), 'Total pages',
      chart(current.days, 'bars', day => day.pages, value => value ? `${value} ${value === 1 ? 'page' : 'pages'}` : 'no page increase recorded'), pagesComment),
    card(2, `${current.activeDays} / 7`, 'Active reading days', String(streak), streak === 1 ? 'Day streak' : 'Days in current streak',
      chart(current.days, 'calendar', day => Number(day.seconds > 0 || day.pages > 0), value => value ? 'activity recorded' : 'no activity recorded'), consistencyComment),
    card(3, current.pace == null ? '—' : number.format(current.pace), 'Pages per hour', duration(current.meanSessionSeconds), 'Average session',
      chart(current.days, 'pace', day => hourlyPace(day.timedPages, day.paceSeconds), value => value == null ? 'no pace recorded' : `${number.format(value)} pages per hour`), paceComment)
  ];
  return `<section class="section" id="reading-activity" aria-labelledby="reading-activity-title">
    ${heading}<p class="reading-activity-period" id="reading-activity-period">${period}</p>
    <div class="reading-activity-track" id="reading-activity-track" tabindex="0" role="group" aria-label="Reading activity cards" aria-describedby="reading-activity-period">
      ${cards.join('')}
    </div>
    <div class="reading-activity-dots" role="group" aria-label="Choose an activity card">
      ${titles.map((title, index) => `<button type="button" aria-label="Show ${title.toLowerCase()}" aria-controls="reading-activity-track"${index === 0 ? ' aria-current="true"' : ''}></button>`).join('')}
    </div>
  </section>`;
}
