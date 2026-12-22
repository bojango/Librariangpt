import { supabase } from './supabase.js';
import { readThematicPaths } from './collections.js';
import { dedupeResults, exactIsbnMatch, isValidIsbn } from '../utils/text.js';

const requests = new Map();
let diagnosticHook = null;
const LIBRARY_CARDS = 'id,title,subtitle,authors,series,series_order,original_publication_year,fiction_nonfiction,primary_genre,themes_tags,overall_status,ownership_status,reading_priority,current_edition_id,reference_edition_id,display_edition_id,current_page,total_pages,progress_percent,started_at,completed_at,user_rating_5,cover_url,edition_format,edition_year,edition_date,edition_date_override,edition_month,publication_state,edition_page_count,reading_total_pages,printed_position_needs_confirmation,page_count_verified,public_rating_provider,public_rating_5';

export function setDataDiagnosticHook(hook) {
  diagnosticHook = hook;
}

function dedupe(key, work) {
  const pending = requests.get(key);
  if (pending) {
    diagnosticHook?.event('request_deduped', { request_key: key });
    return pending;
  }
  const request = Promise.resolve().then(work).finally(() => {
    if (requests.get(key) === request) requests.delete(key);
  });
  requests.set(key, request);
  return request;
}

function unwrap(result, fallback = []) {
  // Some optional loaders already return their final array rather than a
  // Supabase { data, error } response. Preserve those values instead of
  // accidentally replacing successful reads with the fallback.
  if (Array.isArray(result)) return result;
  if (result?.error) throw result.error;
  return result?.data ?? fallback;
}

async function optional(query, fallback = []) {
  try { return unwrap(await query, fallback); }
  catch (error) { console.info('[Reading Room] optional dataset unavailable:', error?.message || error); return fallback; }
}

export async function signedAvatarUrl(path) {
  if (!path) return null;
  try {
    const { data, error } = await supabase.storage.from('reader-avatars').createSignedUrl(path, 60 * 60);
    if (error) throw error;
    return data?.signedUrl || null;
  } catch (error) {
    console.info('[Reading Room] private avatar unavailable:', error?.message || error);
    return null;
  }
}

export function clearRequestDedupe() {
  requests.clear();
}

export async function loadReadingTimeSessions({ bookId = null, includeProgress = false } = {}, client = supabase) {
  const sessions = [];
  const pageSize = 1000;
  // Supabase caps select responses; page through every completed reading session.
  for (let offset = 0; ; offset += pageSize) {
    let query = client.from('reading_time_sessions')
      .select('id,book_id,started_at,ended_at,session_kind' + (includeProgress
        ? ',edition_id,reading_session_id,start_page,end_page,progress_state' : ''))
      .eq('session_kind', 'reading').not('ended_at', 'is', null)
      .order('id').range(offset, offset + pageSize - 1);
    if (bookId) query = query.eq('book_id', bookId);
    const rows = unwrap(await query);
    sessions.push(...rows);
    if (rows.length < pageSize) return sessions;
  }
}

export async function loadReadingActivity(client = supabase) {
  async function loadRows(table, columns) {
    const result = [];
    for (let offset = 0; ; offset += 1000) {
      const rows = unwrap(await client.from(table).select(columns).order('id').range(offset, offset + 999));
      result.push(...rows);
      if (rows.length < 1000) return result;
    }
  }
  // The complete progress sequence supplies the baseline before each rolling
  // window, and the full timer history allows streaks longer than 28 days.
  const [timers, logs, attempts] = await Promise.all([
    loadReadingTimeSessions({ includeProgress: true }, client),
    loadRows('progress_logs', 'id,book_id,session_id,page,total_pages_snapshot,logged_at,source'),
    loadReadingRecords(client, { includeEdition: true })
  ]);
  return { timers, logs, attempts };
}

export async function loadReadingRecords(client = supabase, { includeEdition = false } = {}) {
  const records = [];
  for (let offset = 0; ; offset += 1000) {
    const rows = unwrap(await client.from('reading_sessions')
      .select('id,book_id,status,current_page,total_pages' + (includeEdition ? ',edition_id' : '')).order('id').range(offset, offset + 999));
    records.push(...rows);
    if (rows.length < 1000) return records;
  }
}

export async function loadReadingHistory(client = supabase) {
  const history = [];
  for (let offset = 0; ; offset += 1000) {
    const rows = unwrap(await client.from('reading_sessions')
      .select('id,book_id,edition_id,total_pages,session_type,completed_at,started_at,user_rating_5,format_read,created_at,edition:editions!reading_sessions_edition_id_fkey(book_id,page_count,page_count_verified)')
      .eq('status', 'Completed').order('completed_at', { ascending: false, nullsFirst: false })
      .order('created_at', { ascending: false }).order('id').range(offset, offset + 999));
    history.push(...rows);
    if (rows.length < 1000) return history;
  }
}

export async function loadLibraryBooks() {
  const books = [];
  for (let offset = 0; ; offset += 1000) {
    const page = unwrap(await supabase.from('v_library').select(LIBRARY_CARDS).order('title').order('id').range(offset, offset + 999));
    books.push(...page);
    if (page.length < 1000) return books;
  }
}

export async function loadLibraryBookSummary(id) {
  return unwrap(await supabase.from('v_library').select(LIBRARY_CARDS).eq('id', id).maybeSingle(), null);
}

export async function loadCurrentChapters() {
  return unwrap(await supabase.from('v_library_chapters').select('id,current_page,current_edition_id,chapter_encounter_verified,current_chapter_title').eq('overall_status', 'Currently Reading'));
}

export async function loadRecommendations() {
  const [recommendations, aiRecommendations] = await Promise.all([
    supabase.from('recommendations').select('book_id,recommendation_strength,match_score_10,recommendation_status,why_recommended,frontend_featured,frontend_shelf,user_interest,prediction_accuracy_5,outcome,date_recommended').order('match_score_10', { ascending: false, nullsFirst: false }),
    supabase.from('v_ai_recommendations').select('*').order('display_rank', { ascending: true })
  ]);
  return { recommendations: unwrap(recommendations), aiRecommendations: unwrap(aiRecommendations) };
}

export async function loadReaderProfile() {
  return unwrap(await supabase.from('reader_profiles').select('display_name,handle,library_name,short_bio,avatar_path,updated_at').maybeSingle(), null);
}

export async function loadTasteProfile() {
  return unwrap(await supabase.from('taste_profile').select('id,dimension,preference,direction,strength,confidence,evidence_count,last_updated,taste_evidence(id,book_id,relation,weight,book:books(id,title,primary_genre))').order('last_updated', { ascending: false, nullsFirst: false }));
}

export async function uploadProfileAvatar(file) {
  const user = (await supabase.auth.getUser()).data.user;
  if (!user) throw new Error('You need to be signed in to upload a photo.');
  const extension = file.type === 'image/png' ? 'png' : file.type === 'image/webp' ? 'webp' : 'jpg';
  const path = `${user.id}/avatar.${extension}`;
  const { error: storageError } = await supabase.storage.from('reader-avatars').upload(path, file, {
    upsert: true,
    contentType: file.type,
    cacheControl: '3600'
  });
  if (storageError) throw storageError;
  const { error: profileError } = await supabase.from('reader_profiles').upsert({ user_id: user.id, avatar_path: path }, { onConflict: 'user_id' });
  if (profileError) throw profileError;
  return path;
}

export async function updateReaderProfile(values, client = supabase) {
  const user = (await client.auth.getUser()).data.user;
  if (!user) throw new Error('You need to be signed in to edit your profile.');
  const payload = {
    user_id: user.id,
    display_name: String(values.displayName || '').trim(),
    handle: String(values.handle || '').trim(),
    short_bio: String(values.shortBio || '').trim() || null
  };
  if (!payload.display_name) throw new Error('Display name is required.');
  if (!payload.handle) throw new Error('Handle is required.');
  if (Object.hasOwn(values, 'libraryName')) {
    payload.library_name = String(values.libraryName ?? '').trim() || null;
    if (payload.library_name?.length > 120) throw new Error('Library name must be 120 characters or fewer.');
  }
  const { data, error } = await client.from('reader_profiles')
    .upsert(payload, { onConflict: 'user_id' })
    .select('display_name,handle,library_name,short_bio,avatar_path,updated_at')
    .single();
  if (error) throw error;
  return data;
}

function journeyAnchor(entries, book) {
  return entries.find(({ book: entry }) => entry && (
    (book.book_id && entry.book_id === book.book_id) ||
    (book.work_key && entry.work_key === book.work_key) ||
    (book.identity && JSON.stringify(entry.identity) === JSON.stringify(book.identity))
  ));
}

function upcomingJourneyBooks(entries, anchor) {
  if (!anchor) return [];
  return entries
    .filter(entry => entry.position > anchor.position && entry.selection !== 'skipped' &&
      entry.book && !entry.book.completed && entry.book.reading_state !== 'stopped')
    .sort((a, b) => a.position - b.position)
    .map(entry => entry.book);
}

async function bookJourneys(context, bookId, paths) {
  const book = context?.book || (bookId.startsWith('catalogue:')
    ? { work_key: bookId.slice('catalogue:'.length) } : { book_id: bookId });
  return Promise.all((context?.journeys || []).map(async membership => {
    const summary = paths.find(path => path.id === membership.id);
    const progress = summary?.progress;
    if (progress && (membership.association === 'awaiting_approval' || progress.read === progress.total)) {
      return { ...membership, progress };
    }
    const timeline = summary?.timeline?.entries;
    // Home groups entries by reading state and limits their count. Reuse it only
    // when the anchor and every unread book are present.
    if (timeline && progress && timeline.filter(entry => entry.book && !entry.book.completed).length === progress.total - progress.read) {
      const anchor = journeyAnchor(timeline, book);
      if (anchor && (book.completed == null || book.completed === anchor.book.completed)) {
        return { ...membership, progress, upcoming: upcomingJourneyBooks(timeline, anchor) };
      }
    }
    const path = await readThematicPaths(membership.id).catch(error => {
      console.info('[Reading Room] journey details unavailable:', error?.message || error);
      return null;
    });
    const entries = path?.entries || [];
    return {
      ...membership,
      progress: path?.progress || progress,
      upcoming: membership.association === 'awaiting_approval' ? [] : upcomingJourneyBooks(entries, journeyAnchor(entries, book))
    };
  }));
}

export function loadBookDetail(bookId, paths = [], { onCore } = {}) {
  return dedupe(`book:${bookId}`, async () => {
    const workKey = bookId.startsWith('catalogue:') ? bookId.slice('catalogue:'.length) : null;
    let contextError = null;
    const supplemental = (async () => unwrap(await supabase.rpc('read_recommendation_book', workKey
      ? { p_work_key: workKey } : { p_book_id: bookId }, { get: true }), null))().catch(error => {
      if (!['42883', 'PGRST202'].includes(error?.code)) contextError = error;
      return null;
    });
    const journeys = supplemental.then(async context => context?.journeys?.length
      ? bookJourneys(context, bookId, await paths || []) : []);
    // Consumers await this after core and supplemental requests settle.
    void journeys.catch(() => {});
    if (workKey !== null) {
      const context = await supplemental;
      if (contextError) throw contextError;
      const core = {
        book: context?.book ? { ...context.book, id: context.book.id || bookId } : null,
        ratings: context?.goodreads ? [context.goodreads] : [], recommendation: context?.recommendation,
        readingOrder: context?.reading_order, routeBookId: bookId,
        external: !context?.book?.has_library_entry
      };
      if (core.book) onCore?.(core);
      return { ...core, journeys: await journeys };
    }
    const core = (async () => {
      const libraryBook = unwrap(await supabase.from('v_library').select('*').eq('id', bookId).maybeSingle(), null);
      const book = libraryBook || (await supplemental)?.book || null;
      const result = { book, routeBookId: bookId, external: !libraryBook };
      if (book) onCore?.(result);
      return result;
    })();
    const [base, ratings, recommendation, quotes, refreshState, latestReadingNote, accolades, readingTimeSessions, finalReview, context] = await Promise.all([
      core,
      optional(supabase.from('public_ratings').select('provider,rating_5,rating_count,review_count,source_url,is_primary,fetched_at').eq('book_id', bookId).order('is_primary', { ascending: false }).order('fetched_at', { ascending: false })),
      optional(supabase.from('recommendations').select('why_recommended,match_score_10,outcome,recommendation_strength,date_recommended').eq('book_id', bookId).order('date_recommended', { ascending: false }).limit(1).maybeSingle(), null),
      optional(supabase.from('book_quotes').select('id,book_id,edition_id,session_id,page_start,page_end,chapter,quote_text,note,capture_method,created_at,updated_at,is_pinned').eq('book_id', bookId)
        .order('is_pinned', { ascending: false }).order('created_at', { ascending: true }).order('id', { ascending: true })),
      optional(supabase.from('rating_refresh_state').select('last_attempted_at,last_success_at,next_retry_at,failure_count').eq('book_id', bookId).eq('provider', 'Goodreads').maybeSingle(), null),
      optional(supabase.from('v_latest_reading_card_notes').select('book_id,session_id,note_text,page,progress_percent,source,generated_at').eq('book_id', bookId).maybeSingle(), null)
      ,optional(supabase.from('book_accolades').select('id,book_id,accolade_id,year,category,result,source_url,source_name,verified,sort_order,accolade:accolades(id,name,short_name,type,logo_url,logo_alt,official_url,logo_source_url,logo_source_name)').eq('book_id', bookId).eq('verified', true).order('sort_order', { ascending: true, nullsFirst: false }).order('year', { ascending: false, nullsFirst: false })),
      optional(loadReadingTimeSessions({ bookId }), null),
      optional(supabase.from('reading_sessions').select('final_review_summary').eq('book_id', bookId)
        .eq('status', 'Completed').not('final_review_summary', 'is', null)
        .order('completed_at', { ascending: false }).order('id', { ascending: false }).limit(1).maybeSingle(), null),
      supplemental
    ]);
    if (contextError) throw contextError;
    const availability = context?.book?.available_on || base.book?.expected_available_on;
    return {
      ...base, book: base.book && { ...base.book, available_on: availability }, ratings, recommendation: context?.recommendation || recommendation,
      quotes, refreshState, latestReadingNote, accolades, readingTimeSessions, finalReview: finalReview?.final_review_summary,
      journeys: await journeys, readingOrder: context?.reading_order
    };
  });
}

export async function invoke(name, body) {
  const { data, error } = await supabase.functions.invoke(name, { body });
  if (error) throw error;
  if (data?.error) throw new Error(data.error);
  return data;
}

export async function rpc(name, args) {
  const { data, error } = await supabase.rpc(name, args);
  if (error) throw error;
  clearRequestDedupe();
  return data;
}

export async function loadUpNext() {
  const fields = 'queue_id,position,source,reason,ai_score,locked,queue_updated_at,id,title,authors,primary_genre,cover_url,overall_status,ownership_status,total_pages,edition_page_count,current_edition_id,display_edition_id,public_rating_provider,public_rating_5,match_score_10,decision_origin,librarian_reconsidered_at,compatibility_score,compatibility_source';
  const contextual = await supabase.from('v_up_next_contextual').select(fields).order('position');
  if (!['42P01', 'PGRST205'].includes(contextual.error?.code)) return unwrap(contextual);
  return unwrap(await supabase.from('v_up_next').select('*').order('position'));
}

export async function editUpNext(action, args) {
  const queue = unwrap(await supabase.rpc('edit_up_next', { p_action: action, p_args: args }), null);
  if (!Array.isArray(queue)) throw new Error('Reading queue response unavailable');
  return queue;
}

export async function searchBooks({ query, author = '', mode = 'title' }) {
  const primary = await invoke('book-search', { query, author: author || null });
  let results = primary?.results || [];
  if (mode === 'title' && !results.length) {
    const fallback = await invoke('book-search-fallback', { query, author: author || null }).catch(() => null);
    results = fallback?.results || [];
  }
  results = dedupeResults(results);
  if (mode === 'isbn' && isValidIsbn(query)) {
    results = results.filter(result => exactIsbnMatch(query, result));
  }
  return results;
}

export async function refreshUpNextPlanner() {
  return unwrap(await supabase.rpc('refresh_up_next', { p_reason: 'library_snapshot', p_force: false }), null);
}

export async function latestReadingSession(bookId) {
  return optional(supabase.from('reading_sessions').select('id,edition_id,status,started_at').eq('book_id', bookId).order('started_at', { ascending: false, nullsFirst: false }).limit(1).maybeSingle(), null);
}

export async function saveQuote(book, values, quoteId = null) {
  if (quoteId) {
    const { error } = await supabase.from('book_quotes').update(values).eq('id', quoteId);
    if (error) throw error;
  } else {
    const session = await latestReadingSession(book.id);
    const payload = {
      ...values,
      book_id: book.id,
      edition_id: session?.edition_id || book.current_edition_id || book.display_edition_id || book.reference_edition_id || null,
      session_id: session?.id || null
    };
    const { error } = await supabase.from('book_quotes').insert(payload);
    if (error) throw error;
  }
  clearRequestDedupe();
}

export async function deleteQuote(quoteId) {
  const { error } = await supabase.from('book_quotes').delete().eq('id', quoteId);
  if (error) throw error;
  clearRequestDedupe();
}

export async function addManualCover(row) {
  const { data, error } = await supabase.from('book_cover_candidates').upsert(row, { onConflict: 'book_id,source_url' }).select('id').single();
  if (error) throw error;
  return data;
}
