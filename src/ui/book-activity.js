import { escapeHtml } from '../utils/text.js';
import { completionDate, PRE_ORDERED, releaseInfo } from '../utils/book-status.js';
import { readingDayCount } from './format.js';

const tick = '<svg class="book-activity-tick" viewBox="0 0 16 16" aria-hidden="true"><circle cx="8" cy="8" r="8"/><path d="m4.5 8.2 2.2 2.2 4.7-4.7"/></svg>';

function activityLayout(kind, label, date, supporting) {
  return '<section class="book-activity" data-book-activity="' + kind + '" aria-label="' + label + '">' +
    '<div class="book-activity-label">' + (kind === 'completed' ? tick : '') + label + '</div>' +
    (date ? '<div class="book-activity-date"><span>' + escapeHtml(date) + '</span></div>' : '') +
    (supporting ? '<div class="book-activity-note">' + escapeHtml(supporting) + '</div>' : '') + '</section>';
}

export function bookActivity(book, now) {
  if (book.overall_status === 'Read') {
    const date = completionDate(book.completed_at);
    const days = date ? readingDayCount(book.started_at, book.completed_at) : null;
    const duration = days === null ? '' : days === 0 ? 'Less than a day reading' : days + (days === 1 ? ' day reading' : ' days reading');
    return activityLayout('completed', 'Completed', date, date ? duration : 'Completion date unavailable');
  }
  const release = releaseInfo(book, now);
  if (!release.upcoming) return '';
  const label = book.ownership_status === PRE_ORDERED ? 'Upcoming release • Pre-ordered' : 'Upcoming release';
  return activityLayout('release', label, release.label, release.countdown || (release.label ? '' : 'Release date to be confirmed'));
}

export function hasReadingStats(book, sessions, activity) {
  return ['Read', 'Currently Reading'].includes(book.overall_status) ||
    Boolean(book.started_at || book.completed_at || Number(book.current_page) > 0 ||
      sessions?.some(session => Number(new Date(session.ended_at)) > Number(new Date(session.started_at))) ||
      activity?.logs?.some(log => log.book_id === book.id && Number(log.page) > 0) ||
      activity?.attempts?.some(attempt => attempt.book_id === book.id &&
        (Number(attempt.current_page) > 0 || ['Completed', 'Paused', 'DNF'].includes(attempt.status))));
}
