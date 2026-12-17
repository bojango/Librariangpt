import { chrome } from '../ui/chrome.js';
import { cover, esc } from '../ui/format.js';
import { rankRecommendations, recommendationAssessment, recommendationAssessmentMeta } from '../features/recommendation-presentation.js';
import { routeHash } from '../router.js';

function recommendationRow(item, libraryBook) {
  const assessment = recommendationAssessment(item);
  const score = assessment.compatibility
    ? `<span class="recommendation-editorial-score">${assessment.compatibility}/10 ${item.assessment_id ? 'long-term fit' : 'match'}</span>` : '';
  const strength = item.recommendation_strength ? `<span class="recommended-badge ${item.recommendation_strength === 'Wildcard' ? 'wildcard' : ''}">${esc(item.recommendation_strength)}</span>` : '';
  const timely = assessment.relevance
    ? `<p class="recommendation-editorial-reason recommendation-why-now"><strong>Current relevance ${assessment.relevance}/10</strong> ${esc(assessment.whyNow || '')}</p>` : '';
  const fit = assessment.why ? `<p class="recommendation-editorial-reason">${esc(assessment.why)}</p>` : '';
  return `<a class="recommendation-editorial-card" href="${routeHash({ name: 'book', bookId: item.id })}" data-open-book="${esc(item.id)}" aria-label="Open recommendation for ${esc(item.title)}"><div class="recommendation-editorial-visual">${cover({ ...item, ...libraryBook }, 'recommendation-editorial-cover', { libraryBook })}${score}</div><div class="recommendation-editorial-copy">${strength}<h2>${esc(item.title)}</h2><p class="recommendation-editorial-author">${esc(item.authors || 'Unknown author')}</p>${timely}${fit}${recommendationAssessmentMeta(assessment)}</div></a>`;
}

export function recommendationsView(state) {
  const items = rankRecommendations(state.aiRecommendations || []);
  const library = new Map((state.books || []).map(book => [book.id, book]));
  const content = `<div class="recommendations-page"><header class="page-heading recommendations-heading"><p class="eyebrow">AI discovery</p><h1>Recommended for you</h1><p>${items.length} active ${items.length === 1 ? 'recommendation' : 'recommendations'}, shaped by your reading record.</p></header>${items.length ? `<div class="recommendation-editorial-list">${items.map(item => recommendationRow(item, library.get(item.book_id ?? item.id))).join('')}</div>` : '<div class="empty-shelf">No active recommendations right now.</div>'}</div>`;
  return chrome(content, 'library', { route: 'recommendations' });
}
