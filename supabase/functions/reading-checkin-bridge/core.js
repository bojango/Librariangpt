const JSON_HEADERS = Object.freeze({
  'Content-Type': 'application/json; charset=utf-8',
  'Cache-Control': 'no-store, private',
  Pragma: 'no-cache',
  'X-Robots-Tag': 'noindex, nofollow',
});

const OPTIONS_HEADERS = Object.freeze({
  ...JSON_HEADERS,
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
  'Access-Control-Allow-Headers': 'authorization, content-type',
  'Access-Control-Max-Age': '600',
});

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const TIMESTAMP_PATTERN = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,6})?(?:Z|[+-]\d{2}:\d{2})$/;
const encoder = new TextEncoder();
const BRIDGE_VERSION = 2;
const CONTEXT_TIMEOUT_MS = 750;
const PROGRESS_ONLY = Object.freeze({ contract_version: 1, question_mode: 'progress_only', discussion_opportunity: false });
const SAFE_NOTE_ERRORS = new Set([
  'note_required', 'note_too_long', 'invalid_book', 'invalid_page', 'invalid_progress',
  'invalid_chapter', 'book_not_currently_reading', 'active_session_unavailable', 'stale_progress',
  'no_current_book', 'stale_chapter',
]);

function json(body, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: JSON_HEADERS });
}

function constantTimeEqual(supplied, expected) {
  const left = encoder.encode(typeof supplied === 'string' ? supplied : '');
  const right = encoder.encode(typeof expected === 'string' ? expected : '');
  const length = Math.max(left.length, right.length);
  let difference = left.length ^ right.length;
  for (let index = 0; index < length; index += 1) {
    difference |= (left[index] || 0) ^ (right[index] || 0);
  }
  return difference === 0 && right.length > 0;
}

function codePointLength(value) {
  return [...value].length;
}

function optionalString(value) {
  if (value === undefined || value === null || value === '') return null;
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  return trimmed || null;
}

function optionalInteger(value) {
  if (value === undefined || value === null || value === '') return { value: null };
  if (typeof value === 'number' && Number.isSafeInteger(value)) return { value };
  if (typeof value === 'string' && /^-?\d+$/.test(value.trim())) {
    const parsed = Number(value);
    if (Number.isSafeInteger(parsed)) return { value: parsed };
  }
  return { error: true };
}

function optionalNumber(value) {
  if (value === undefined || value === null || value === '') return { value: null };
  if (typeof value === 'number') {
    return Number.isFinite(value) ? { value } : { error: true };
  }
  if (typeof value !== 'string') return { error: true };
  const trimmed = value.trim();
  if (!/^-?(?:\d+(?:\.\d*)?|\.\d+)$/.test(trimmed)) return { error: true };
  const parsed = Number(trimmed);
  return Number.isFinite(parsed) ? { value: parsed } : { error: true };
}

async function jsonInput(request) {
  const length = Number(request.headers.get('content-length') || 0);
  if (Number.isFinite(length) && length > 8192) throw new Error('invalid_request');
  const raw = await request.text();
  if (raw.length > 8192) throw new Error('invalid_request');
  try {
    const parsed = JSON.parse(raw || '{}');
    if (!parsed || Array.isArray(parsed) || typeof parsed !== 'object') throw new Error();
    return parsed;
  } catch {
    throw new Error('invalid_request');
  }
}

function snapshotWithoutNotes(snapshot) {
  const result = { ...snapshot };
  if (snapshot.latest_card_note) {
    result.latest_card_note = { ...snapshot.latest_card_note, note_text: null };
  }
  if (Array.isArray(snapshot.recent_progress)) {
    result.recent_progress = snapshot.recent_progress.map(progress => ({ ...progress, notes: null }));
  }
  return result;
}

function notePayload(input) {
  const noteText = optionalString(input.note_text);
  if (noteText === undefined || noteText === null) return { error: 'note_required' };
  if (codePointLength(noteText) > 400) return { error: 'note_too_long' };

  const bookId = optionalString(input.book_id);
  if (bookId === undefined || (bookId !== null && !UUID_PATTERN.test(bookId))) {
    return { error: 'invalid_book' };
  }

  const page = optionalInteger(input.page);
  if (page.error || (page.value !== null && page.value < 0)) return { error: 'invalid_page' };
  const progress = optionalNumber(input.progress_percent);
  if (progress.error || (progress.value !== null && (progress.value < 0 || progress.value > 100))) {
    return { error: 'invalid_progress' };
  }

  const chapterNumber = optionalString(input.chapter_number);
  const chapterTitle = optionalString(input.chapter_title);
  if (chapterNumber === undefined || chapterTitle === undefined
      || (chapterNumber !== null && codePointLength(chapterNumber) > 80)
      || (chapterTitle !== null && codePointLength(chapterTitle) > 300)) {
    return { error: 'invalid_chapter' };
  }

  return {
    value: {
      p_note_text: noteText,
      p_book_id: bookId,
      p_page: page.value,
      p_progress_percent: progress.value,
      p_chapter_number: chapterNumber,
      p_chapter_title: chapterTitle,
    },
  };
}

async function checkinContext(state, dependencies) {
  if (!state?.current_book?.book_id || !state.active_session?.session_id || !dependencies.readNarrativeContext) return PROGRESS_ONLY;
  const controller = new AbortController();
  let timer;
  try {
    const timeout = new Promise(resolve => {
      timer = setTimeout(() => { resolve(null); controller.abort(); }, dependencies.contextTimeoutMs ?? CONTEXT_TIMEOUT_MS);
    });
    const context = await Promise.race([timeout, dependencies.readNarrativeContext(controller.signal)]);
    if (context?.contract_version !== 1
      || context.current_book?.book_id !== state.current_book.book_id
      || context.current_book?.current_edition_id !== state.current_book.current_edition_id
      || context.current_book?.current_page !== state.current_book.current_page
      || context.current_book?.total_pages !== state.current_book.total_pages
      || context.active_session?.session_id !== state.active_session.session_id
      || context.active_session?.edition_id !== state.active_session.edition_id
      || context.latest_progress?.id !== state.latest_progress?.id
      || (context.last_checkin_at ?? null) !== (state.last_checkin?.occurred_at ?? null)) return PROGRESS_ONLY;
    if (context.question_mode === 'confirmed_narrative' && context.discussion_opportunity === true
        && Array.isArray(context.recent_milestones) && context.recent_milestones.length) return context;
    if (context.question_mode === 'contextual_feedback' && Array.isArray(context.previous_feedback) && context.previous_feedback.length) {
      return { ...context, recent_milestones: [], previously_discussed: [], confirmed_section: null, taste_dimensions: [] };
    }
  } catch {
    // A missing or failed optional capability must not affect normal delivery.
  } finally {
    clearTimeout(timer);
  }
  return PROGRESS_ONLY;
}

export async function handleBridgeRequest(request, dependencies) {
  const clock = dependencies.now || (() => performance.now());
  const startedAt = clock();
  const logEvent = async ({ action, outcome, httpStatus, errorCode = null }) => {
    try {
      await dependencies.logEvent?.({
        component: 'reading-checkin-bridge',
        action,
        outcome,
        error_code: errorCode,
        http_status: httpStatus,
        duration_ms: Math.max(0, Math.round(clock() - startedAt)),
        metadata: { bridge_version: BRIDGE_VERSION },
      });
    } catch {
      // Telemetry is deliberately best-effort and must never change bridge behaviour.
    }
  };

  const query = new URL(request.url).searchParams;
  for (const key of query.keys()) {
    if (request.method !== 'GET' || key !== 'action') {
      return json({ ok: false, error: 'invalid_request' }, 400);
    }
  }
  if (request.method === 'OPTIONS') {
    return new Response(null, { status: 204, headers: OPTIONS_HEADERS });
  }
  if (request.method !== 'GET' && request.method !== 'POST') {
    return json({ ok: false, error: 'method_not_allowed' }, 405);
  }

  let input;
  try {
    input = request.method === 'GET' ? { action: query.get('action') } : await jsonInput(request);
  } catch {
    return json({ ok: false, error: 'invalid_request' }, 400);
  }
  if (Object.hasOwn(input, 'token')) {
    return json({ ok: false, error: 'invalid_request' }, 400);
  }

  const action = typeof input.action === 'string' ? input.action : '';
  if (action !== 'snapshot' && action !== 'note' && action !== 'health') {
    return json({ ok: false, error: 'unsupported_action' }, 400);
  }
  if (action === 'note' && request.method !== 'POST') {
    return json({ ok: false, error: 'method_not_allowed' }, 405);
  }

  const expectedToken = action === 'note' ? dependencies.writeToken : dependencies.readToken;
  const suppliedToken = /^Bearer ([^\s,]+)$/i.exec(request.headers.get('authorization') || '')?.[1];
  if (!constantTimeEqual(suppliedToken, expectedToken)) {
    return json({ ok: false, error: 'invalid_credentials' }, 401);
  }

  let note;
  if (action === 'note') {
    const contentType = request.headers.get('content-type')?.split(';', 1)[0].trim().toLowerCase();
    if (contentType !== 'application/json') {
      return json({ ok: false, error: 'invalid_request' }, 400);
    }
    note = notePayload(input);
    if (note.error) return json({ ok: false, error: note.error }, 400);
  }

  try {
    if (action === 'snapshot') {
      const snapshot = await dependencies.readSnapshot();
      if (!snapshot) throw new Error('snapshot_unavailable');
      const result = snapshotWithoutNotes(snapshot);
      if (snapshot.state) result.checkin_context = await checkinContext(snapshot.state, dependencies);
      await logEvent({ action, outcome: 'success', httpStatus: 200 });
      return json({ ok: true, snapshot: result, bridge_version: BRIDGE_VERSION });
    }

    if (action === 'health') {
      const snapshot = await dependencies.readSnapshot();
      await logEvent({ action, outcome: 'success', httpStatus: 200 });
      return json({ ok: true, bridge_version: BRIDGE_VERSION, snapshot_available: snapshot != null });
    }

    const result = await dependencies.saveNote(note.value);
    if (result?.ok === false) {
      const errorCode = SAFE_NOTE_ERRORS.has(result.error) ? result.error : 'rejected';
      await logEvent({ action, outcome: 'rejected', httpStatus: 400, errorCode });
      return json({ ok: false, error: errorCode }, 400);
    }
    if (result?.ok !== true) throw new Error('save_unavailable');
    const outcome = result.throttled === true ? 'throttled' : result.duplicate === true ? 'duplicate' : 'saved';
    await logEvent({ action, outcome, httpStatus: 200 });
    return json({
      ok: true,
      saved: result.saved === true,
      duplicate: result.duplicate === true,
      ...(outcome === 'throttled' && { throttled: true }),
      id: typeof result.id === 'string' && UUID_PATTERN.test(result.id) ? result.id : null,
      generated_at: typeof result.generated_at === 'string' && TIMESTAMP_PATTERN.test(result.generated_at)
        ? result.generated_at : null,
    });
  } catch {
    await logEvent({ action, outcome: 'temporarily_unavailable', httpStatus: 503, errorCode: 'temporarily_unavailable' });
    return json({ ok: false, error: 'temporarily_unavailable' }, 503);
  }
}

export { constantTimeEqual, JSON_HEADERS };
