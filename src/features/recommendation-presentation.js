import { esc } from '../ui/format.js';

const dateFormat = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });

function score(value) {
  return value == null || value === '' || !Number.isFinite(Number(value)) ? null : Number(value);
}

export function rankRecommendations(items, { featuredFirst = false } = {}) {
  const relevance = item => score(item.current_relevance_score) ?? 5;
  return [...items].sort((a, b) => relevance(b) - relevance(a)
    || (featuredFirst ? Number(Boolean(b.frontend_featured)) - Number(Boolean(a.frontend_featured)) : 0));
}

export function recommendationAssessment(item) {
  const compatibility = score(item.assessment_id ? item.compatibility_score : item.match_score_10);
  const relevance = score(item.current_relevance_score);
  const confidence = item.assessment_id ? item.compatibility_confidence : item.match_confidence;
  const assessedAt = item.assessed_at || item.last_evaluated_at;
  const date = assessedAt ? new Date(assessedAt) : null;

  return {
    compatibility: compatibility?.toFixed(1),
    relevance: relevance?.toFixed(1),
    confidence: confidence && ['High', 'Medium', 'Low'].includes(confidence) ? `${confidence} confidence`
      : compatibility != null && item.assessment_id ? 'Confidence uncertain' : '',
    date: date && Number.isFinite(date.getTime()) ? dateFormat.format(date) : '',
    assessedAt,
    whyNow: relevance != null ? item.current_relevance_reason : '',
    why: (item.assessment_id ? item.compatibility_reason : item.why_recommended) || ''
  };
}

export function recommendationAssessmentMeta({ confidence, date, assessedAt }) {
  if (!confidence && !date) return '';
  const dateMarkup = date ? `Assessed <time datetime="${esc(assessedAt)}">${date}</time>` : '';
  return `<p class="recommendation-assessment-meta">${[confidence, dateMarkup].filter(Boolean).join(' · ')}</p>`;
}
