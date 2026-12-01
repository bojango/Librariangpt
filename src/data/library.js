import { supabase } from './supabase.js';
import { loadCollectionData, readThematicPaths } from './collections.js';
import { dedupeResults, exactIsbnMatch, isValidIsbn } from '../utils/text.js';

const requests = new Map();
let diagnosticHook = null;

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

async function signedAvatarUrl(path) {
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

export async function loadReadingTimeSessions({ bookId = null } = {}, client = supabase) {
  const sessions = [];
  const pageSize = 1000;
  // Supabase caps select responses; page through every completed reading session.
  for (let offset = 0; ; offset += pageSize) {
    let query = client.from('reading_time_sessions')
      .select('id,book_id,started_at,ended_at,session_kind')
      .eq('session_kind', 'reading').not('ended_at', 'is', null)
      .order('id').range(offset, offset + pageSize - 1);
    if (bookId) query = query.eq('book_id', bookId);
    const rows = unwrap(await query);
    sessions.push(...rows);
    if (rows.length < pageSize) return sessions;
  }
}

export async function loadReadingRecords(client = supabase) {
  const records = [];
  for (let offset = 0; ; offset += 1000) {
    const rows = unwrap(await client.from('reading_sessions')
      .select('id,book_id,status,current_page,total_pages').order('id').range(offset, offset + 999));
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

export function loadLibrarySnapshot() {
  return dedupe('library-snapshot', async () => {
    // Only the queue read depends on completion of the planner refresh.
    const queue = optional(supabase.rpc('refresh_up_next', { p_reason: 'library_snapshot', p_force: false }), null)
      .then(() => optional(loadUpNext(), null));
    const [books, recommendations, upNext, aiRecommendations, chapters, profile, tasteProfile, readingHistory, readingTimeSessions, readingRecords, collectionData] = await Promise.all([
      supabase.from('v_library').select('*').order('title'),
      optional(supabase.from('recommendations').select('book_id,recommendation_strength,match_score_10,recommendation_status,why_recommended,frontend_featured,frontend_shelf,user_interest,prediction_accuracy_5,outcome,date_recommended').order('match_score_10', { ascending: false, nullsFirst: false })),
      queue,
      optional(supabase.from('v_ai_recommendations').select('*').order('display_rank', { ascending: true })),
      optional(supabase.from('v_library_chapters').select('*').eq('overall_status', 'Currently Reading')),
      optional(supabase.from('reader_profiles').select('display_name,handle,library_name,short_bio,avatar_path,updated_at').maybeSingle(), null),
      optional(supabase.from('taste_profile').select('id,dimension,preference,direction,strength,confidence,evidence_count,last_updated,taste_evidence(id,book_id,relation,weight,book:books(id,title,primary_genre))').order('last_updated', { ascending: false, nullsFirst: false })),
      optional(loadReadingHistory()),
      optional(loadReadingTimeSessions(), null),
      optional(loadReadingRecords(), null),
      loadCollectionData()
    ]);
    const avatarUrl = await signedAvatarUrl(profile?.avatar_path);
    return {
      books: unwrap(books),
      recommendations,
      upNext,
      aiRecommendations,
      chapters,
      profile: profile ? { ...profile, avatarUrl } : null,
      tasteProfile,
      readingHistory,
      readingTimeSessions,
      readingRecords,
      collectionData
    };
  });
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

export function loadBookDetail(bookId, paths = []) {
  return dedupe(`book:${bookId}`, async () => {
    const workKey = bookId.startsWith('catalogue:') ? bookId.slice('catalogue:'.length) : null;
    const supplemental = optional(supabase.rpc('read_recommendation_book', workKey
      ? { p_work_key: workKey } : { p_book_id: bookId }, { get: true }), null);
    const journeys = supplemental.then(context => bookJourneys(context, bookId, paths || []));
    if (workKey !== null) {
      const context = await supplemental;
      return {
        book: context?.book ? { ...context.book, id: context.book.id || bookId } : null,
        ratings: context?.goodreads ? [context.goodreads] : [], recommendation: context?.recommendation,
        journeys: await journeys, readingOrder: context?.reading_order, routeBookId: bookId,
        external: !context?.book?.has_library_entry
      };
    }
    const [book, ratings, recommendation, quotes, editions, enrichment, refreshState, latestReadingNote, accolades, readingTimeSessions, context] = await Promise.all([
      supabase.from('v_library').select('*').eq('id', bookId).maybeSingle(),
      optional(supabase.from('public_ratings').select('provider,rating_5,rating_count,review_count,source_url,is_primary,fetched_at').eq('book_id', bookId).order('is_primary', { ascending: false }).order('fetched_at', { ascending: false })),
      optional(supabase.from('recommendations').select('why_recommended,match_score_10,outcome,recommendation_strength,date_recommended').eq('book_id', bookId).order('date_recommended', { ascending: false }).limit(1).maybeSingle(), null),
      optional(supabase.from('book_quotes').select('id,book_id,edition_id,session_id,page_start,page_end,chapter,quote_text,note,capture_method,created_at,updated_at').eq('book_id', bookId).order('page_start', { ascending: true, nullsFirst: false }).order('created_at', { ascending: true })),
      optional(supabase.from('editions').select('*').eq('book_id', bookId)),
      optional(supabase.from('books').select('editions_status,editions_last_refreshed_at,editions_error,metadata_status,metadata_retry_after').eq('id', bookId).single(), {}),
      optional(supabase.from('rating_refresh_state').select('last_attempted_at,last_success_at,next_retry_at,failure_count').eq('book_id', bookId).eq('provider', 'Goodreads').maybeSingle(), null),
      optional(supabase.from('v_latest_reading_card_notes').select('book_id,session_id,note_text,page,progress_percent,source,generated_at').eq('book_id', bookId).maybeSingle(), null)
      ,optional(supabase.from('book_accolades').select('id,book_id,accolade_id,year,category,result,source_url,source_name,verified,sort_order,accolade:accolades(id,name,short_name,type,logo_url,logo_alt,official_url,logo_source_url,logo_source_name)').eq('book_id', bookId).eq('verified', true).order('sort_order', { ascending: true, nullsFirst: false }).order('year', { ascending: false, nullsFirst: false })),
      optional(loadReadingTimeSessions({ bookId }), null), supplemental
    ]);
    const libraryBook = unwrap(book, null);
    const volume = libraryBook || context?.book || null;
    const availability = context?.book?.available_on || libraryBook?.expected_available_on;
    return {
      book: volume && { ...volume, available_on: availability }, ratings, recommendation: context?.recommendation || recommendation,
      quotes, editions, enrichment, refreshState, latestReadingNote, accolades, readingTimeSessions,
      journeys: await journeys, readingOrder: context?.reading_order, routeBookId: bookId, external: !libraryBook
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
  const contextual = await supabase.from('v_up_next_contextual').select('*').order('position');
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

export async function refreshLibrary() {
  clearRequestDedupe();
  return loadLibrarySnapshot();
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
