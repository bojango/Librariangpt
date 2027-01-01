import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { handleBridgeRequest } from '../../supabase/functions/reading-checkin-bridge/core.js';

const READ_TOKEN = 'r'.repeat(64);
const WRITE_TOKEN = 'w'.repeat(64);
const BOOK_ID = '11111111-1111-4111-8111-111111111111';
const BRIDGE_URL = 'https://example.test/bridge';
const GENERATED_AT = '2026-09-13T18:00:00Z';
const PRIVATE_NOTE = 'A private note fixture.';

function dependencies(overrides = {}) {
  return {
    readToken: READ_TOKEN,
    writeToken: WRITE_TOKEN,
    readSnapshot: async () => ({ state: { current_book: { book_id: BOOK_ID } } }),
    saveNote: async () => ({ ok: true, saved: true, duplicate: false, id: BOOK_ID, generated_at: GENERATED_AT }),
    logEvent: async () => {},
    ...overrides,
  };
}

async function body(response) {
  return response.json();
}

function getRequest(action, token = READ_TOKEN) {
  return new Request(`${BRIDGE_URL}?action=${encodeURIComponent(action)}`, {
    headers: token ? { authorization: `Bearer ${token}` } : {},
  });
}

function postRequest(input = {}, { token = WRITE_TOKEN, url = BRIDGE_URL, contentType = 'application/json' } = {}) {
  const headers = { 'content-type': contentType };
  if (token) headers.authorization = `Bearer ${token}`;
  return new Request(url, {
    method: 'POST', headers, body: JSON.stringify({ action: 'note', note_text: PRIVATE_NOTE, ...input }),
  });
}

async function assertRejectedWithoutDatabase(request, status, error, credentials = {}) {
  const calls = [];
  const record = name => async () => { calls.push(name); };
  const response = await handleBridgeRequest(request, dependencies({
    ...credentials,
    readSnapshot: record('snapshot'),
    readNarrativeContext: record('context'),
    saveNote: record('note'),
    logEvent: record('telemetry'),
  }));
  assert.deepEqual(calls, []);
  assert.equal(response.status, status);
  assert.deepEqual(await body(response), { ok: false, error });
}

test('bridge rejects missing, malformed, incorrect, and unconfigured credentials before any database access', async () => {
  for (const token of [null, 'wrong']) {
    await assertRejectedWithoutDatabase(getRequest('snapshot', token), 401, 'invalid_credentials');
    await assertRejectedWithoutDatabase(postRequest({}, { token }), 401, 'invalid_credentials');
  }
  for (const authorization of [READ_TOKEN, `Basic ${READ_TOKEN}`, `Bearer ${READ_TOKEN}, Bearer ${READ_TOKEN}`]) {
    const request = new Request(`${BRIDGE_URL}?action=snapshot`, { headers: { authorization } });
    await assertRejectedWithoutDatabase(request, 401, 'invalid_credentials');
  }
  await assertRejectedWithoutDatabase(getRequest('snapshot', null), 401, 'invalid_credentials', { readToken: '' });
  await assertRejectedWithoutDatabase(postRequest({}, { token: null }), 401, 'invalid_credentials', { writeToken: '' });
});

test('read token returns only the canonical snapshot and cannot select a user', async () => {
  let reads = 0;
  const response = await handleBridgeRequest(
    postRequest({ action: 'snapshot', user_id: 'another-user', table: 'books' }, { token: READ_TOKEN }),
    dependencies({ readSnapshot: async () => { reads += 1; return { canonical: true }; } }),
  );
  assert.equal(response.status, 200);
  assert.equal(reads, 1);
  assert.deepEqual(await body(response), { ok: true, snapshot: { canonical: true }, bridge_version: 2 });
  assert.equal(response.headers.get('cache-control'), 'no-store, private');
  assert.equal(response.headers.get('pragma'), 'no-cache');
  assert.equal(response.headers.get('x-robots-tag'), 'noindex, nofollow');
});

const current = {
  current_book: { book_id: BOOK_ID, current_edition_id: 'edition-a', current_page: 120, total_pages: 300 },
  active_session: { session_id: 'session-a', edition_id: 'edition-a' },
  latest_progress: { id: 42 }, pages_since_last_checkin: 28, last_checkin: null,
};

function readBridge(deps, action = 'snapshot') {
  return handleBridgeRequest(getRequest(action), dependencies(deps));
}

test('authorized snapshot preserves note and progress metadata while clearing private note text', async () => {
  const snapshot = {
    state: current,
    latest_card_note: { id: BOOK_ID, note_text: PRIVATE_NOTE, page: 120 },
    recent_progress: [{ id: 42, page: 120, notes: PRIVATE_NOTE }],
  };
  const response = await readBridge({ readSnapshot: async () => snapshot });
  assert.equal(response.status, 200);
  const result = (await body(response)).snapshot;
  assert.deepEqual(result.latest_card_note, { id: BOOK_ID, note_text: null, page: 120 });
  assert.deepEqual(result.recent_progress, [{ id: 42, page: 120, notes: null }]);
  assert.deepEqual(result.state, current);
});

test('snapshot automatically selects confirmed narrative or contextual feedback while retaining progress', async () => {
  const narrative = {
    ...current, contract_version: 1, question_mode: 'confirmed_narrative', discussion_opportunity: true,
    recent_milestones: [{ id: 'clue', fact: 'A blue key was discovered.' }],
    previously_discussed: [{ id: 'letter', fact: 'A letter was found.' }],
    previous_feedback: [{ summary: 'The reader enjoyed the investigation.' }],
  };
  const readSnapshot = async () => ({ state: current, recent_feedback: [{ id: 'existing' }] });
  const primary = (await body(await readBridge({ readSnapshot, readNarrativeContext: async () => narrative }))).snapshot;
  assert.deepEqual(primary.state, current);
  assert.deepEqual(primary.recent_feedback, [{ id: 'existing' }]);
  assert.deepEqual(primary.checkin_context, narrative);
  const feedback = (await body(await readBridge({ readSnapshot,
    readNarrativeContext: async () => ({ ...narrative, question_mode: 'contextual_feedback', discussion_opportunity: false }),
  }))).snapshot;
  assert.equal(feedback.checkin_context.question_mode, 'contextual_feedback');
  assert.deepEqual(feedback.checkin_context.previous_feedback, narrative.previous_feedback);
  assert.deepEqual(feedback.checkin_context.recent_milestones, []);
  assert.deepEqual(feedback.checkin_context.previously_discussed, []);
});

test('missing, stale, failed or slow optional context returns the same progress snapshot', async () => {
  let aborted = false;
  const readSnapshot = async () => ({ state: current, current_chapter: null });
  const delayed = signal => new Promise(() => signal.addEventListener('abort', () => { aborted = true; }, { once: true }));
  const available = { ...current, contract_version: 1, question_mode: 'confirmed_narrative', discussion_opportunity: true,
    recent_milestones: [{ fact: 'Do not use after a state change.' }] };
  for (const readNarrativeContext of [undefined, async () => { throw new Error('missing RPC'); }, delayed,
    async () => ({ ...available, current_book: { ...current.current_book, current_edition_id: 'edition-b' } }),
    async () => ({ ...available, latest_progress: { id: 43 } }),
    async () => ({ ...available, question_mode: 'contextual_feedback', previous_feedback: [] }),
    async () => ({ ...available, question_mode: 'progress_only' })]) {
    const response = await readBridge({ readSnapshot, readNarrativeContext, contextTimeoutMs: 5 });
    assert.equal(response.status, 200);
    const { snapshot } = await body(response);
    assert.deepEqual(snapshot, { state: current, current_chapter: null,
      checkin_context: { contract_version: 1, question_mode: 'progress_only', discussion_opportunity: false } });
  }
  assert.equal(aborted, true);
});

test('read and write tokens are not interchangeable', async () => {
  await assertRejectedWithoutDatabase(postRequest({}, { token: READ_TOKEN }), 401, 'invalid_credentials');
  await assertRejectedWithoutDatabase(getRequest('snapshot', WRITE_TOKEN), 401, 'invalid_credentials');
  await assertRejectedWithoutDatabase(getRequest('health', WRITE_TOKEN), 401, 'invalid_credentials');
});

test('legacy URL credentials and note data are rejected even with valid header credentials', async () => {
  const legacy = new URLSearchParams({ action: 'note', token: WRITE_TOKEN, note: PRIVATE_NOTE });
  await assertRejectedWithoutDatabase(new Request(`${BRIDGE_URL}?${legacy}`), 400, 'invalid_request');
  for (const suffix of [`%74oken=${READ_TOKEN}`, 'token=', 'note=private', 'note_text=private']) {
    const url = `${BRIDGE_URL}?action=snapshot&${suffix}`;
    await assertRejectedWithoutDatabase(new Request(url), 400, 'invalid_request');
    await assertRejectedWithoutDatabase(new Request(url, {
      headers: { authorization: `Bearer ${READ_TOKEN}` },
    }), 400, 'invalid_request');
  }
  for (const query of [`token=${WRITE_TOKEN}`, 'note=private', 'note_text=private']) {
    await assertRejectedWithoutDatabase(postRequest({}, { url: `${BRIDGE_URL}?${query}` }), 400, 'invalid_request');
  }
  await assertRejectedWithoutDatabase(postRequest({ token: WRITE_TOKEN }, { token: null }), 400, 'invalid_request');
  await assertRejectedWithoutDatabase(postRequest({ token: WRITE_TOKEN }), 400, 'invalid_request');
});

test('note requires POST with a JSON object and never dispatches GET mutations', async () => {
  await assertRejectedWithoutDatabase(getRequest('note', WRITE_TOKEN), 405, 'method_not_allowed');
  await assertRejectedWithoutDatabase(getRequest('note', null), 405, 'method_not_allowed');
  await assertRejectedWithoutDatabase(postRequest({}, { contentType: 'text/plain' }), 400, 'invalid_request');
  for (const body of ['{', '[]', 'null']) {
    await assertRejectedWithoutDatabase(new Request(BRIDGE_URL, {
      method: 'POST', headers: { authorization: `Bearer ${WRITE_TOKEN}`, 'content-type': 'application/json' }, body,
    }), 400, 'invalid_request');
  }
});

test('authorized JSON POST sends the validated note payload and returns the existing receipt', async () => {
  const payloads = [];
  const receipt = { ok: true, saved: true, duplicate: false, id: BOOK_ID, generated_at: GENERATED_AT };
  const deps = dependencies({
    saveNote: async payload => {
      payloads.push(payload);
      return { ...receipt, note_text: PRIVATE_NOTE, token: WRITE_TOKEN };
    },
  });
  const response = await handleBridgeRequest(postRequest({
    book_id: BOOK_ID, page: '117', progress_percent: '42.5', note_text: '  A brief note.  ',
    chapter_number: '7', chapter_title: 'The Division',
  }, { contentType: 'application/json; charset=utf-8' }), deps);
  assert.equal(response.status, 200);
  assert.deepEqual(await body(response), receipt);
  assert.deepEqual(payloads, [{
    p_note_text: 'A brief note.', p_book_id: BOOK_ID, p_page: 117,
    p_progress_percent: 42.5, p_chapter_number: '7', p_chapter_title: 'The Division',
  }]);
});

test('note validation rejects blank, oversized, malformed page, and malformed progress', async () => {
  const cases = [
    [{ note_text: '   ' }, 'note_required'],
    [{ note_text: 'x'.repeat(401) }, 'note_too_long'],
    [{ page: -1 }, 'invalid_page'],
    [{ page: 1.5 }, 'invalid_page'],
    [{ progress_percent: 100.1 }, 'invalid_progress'],
    [{ progress_percent: 'NaN' }, 'invalid_progress'],
    [{ progress_percent: '0x10' }, 'invalid_progress'],
  ];
  for (const [input, error] of cases) {
    await assertRejectedWithoutDatabase(postRequest(input), 400, error);
  }
});

test('database validation results reject non-current, unrelated, and stale writes', async () => {
  for (const error of ['no_current_book', 'book_not_currently_reading', 'active_session_unavailable', 'stale_progress', 'stale_chapter']) {
    const response = await handleBridgeRequest(
      postRequest({ book_id: BOOK_ID }),
      dependencies({ saveNote: async () => ({ ok: false, error, detail: PRIVATE_NOTE }) }),
    );
    assert.equal(response.status, 400);
    assert.deepEqual(await body(response), { ok: false, error });
  }
});

test('an exact repeated POST is a no-op and does not create a second note', async () => {
  const seen = new Set();
  let inserts = 0;
  const deps = dependencies({
    saveNote: async payload => {
      const key = JSON.stringify(payload);
      if (seen.has(key)) return { ok: true, saved: false, duplicate: true, id: BOOK_ID, generated_at: GENERATED_AT };
      seen.add(key);
      inserts += 1;
      return { ok: true, saved: true, duplicate: false, id: BOOK_ID, generated_at: GENERATED_AT };
    },
  });
  const input = { book_id: BOOK_ID, page: 12 };
  const first = await body(await handleBridgeRequest(postRequest(input), deps));
  const second = await body(await handleBridgeRequest(postRequest(input), deps));
  assert.equal(first.saved, true);
  assert.equal(second.saved, false);
  assert.equal(second.duplicate, true);
  assert.equal(inserts, 1);
});

test('unsupported actions, methods, and arbitrary operation names have no effect', async () => {
  for (const action of ['execute_sql', 'rpc', 'table', 'drop table books']) {
    await assertRejectedWithoutDatabase(getRequest(action, WRITE_TOKEN), 400, 'unsupported_action');
  }
  await assertRejectedWithoutDatabase(new Request(BRIDGE_URL, { method: 'PUT' }), 405, 'method_not_allowed');
});

test('OPTIONS is supported without credentialed or wildcard browser CORS', async () => {
  const response = await handleBridgeRequest(
    new Request('https://example.test/bridge', { method: 'OPTIONS' }), dependencies(),
  );
  assert.equal(response.status, 204);
  assert.equal(response.headers.get('access-control-allow-methods'), 'GET, POST, OPTIONS');
  assert.equal(response.headers.get('access-control-allow-headers'), 'authorization, content-type');
  assert.equal(response.headers.get('access-control-allow-origin'), null);
  assert.equal(response.headers.get('access-control-allow-credentials'), null);
  assert.equal(response.headers.get('cache-control'), 'no-store, private');
});

test('unexpected database failures return a stable minimal response', async () => {
  const fail = async () => { throw new Error(`database failed ${READ_TOKEN} ${WRITE_TOKEN} ${PRIVATE_NOTE}`); };
  const events = [];
  const deps = dependencies({ readSnapshot: fail, saveNote: fail, logEvent: async event => events.push(event) });
  for (const request of [getRequest('snapshot'), postRequest()]) {
    const response = await handleBridgeRequest(request, deps);
    assert.equal(response.status, 503);
    assert.deepEqual(await body(response), { ok: false, error: 'temporarily_unavailable' });
  }
  assert.deepEqual(events.map(event => event.error_code), ['temporarily_unavailable', 'temporarily_unavailable']);
  for (const sensitive of [READ_TOKEN, WRITE_TOKEN, PRIVATE_NOTE]) {
    assert.equal(JSON.stringify(events).includes(sensitive), false);
  }
});

test('snapshot success records secret-free telemetry', async () => {
  const events = [];
  const deps = dependencies({ logEvent: async event => events.push(event) });
  await handleBridgeRequest(getRequest('snapshot'), deps);
  assert.deepEqual(events.map(event => [event.action, event.outcome, event.http_status]), [
    ['snapshot', 'success', 200],
  ]);
  const serialized = JSON.stringify(events);
  assert.equal(serialized.includes(READ_TOKEN), false);
  assert.equal(serialized.includes(WRITE_TOKEN), false);
  assert.deepEqual(events[0].metadata, { bridge_version: 2 });
});

test('note outcomes record saved, duplicate, throttled, and safe rejection codes without note text', async () => {
  const cases = [
    [{ ok: true, saved: true, duplicate: false }, 'saved'],
    [{ ok: true, saved: false, duplicate: true }, 'duplicate'],
    [{ ok: true, saved: false, duplicate: false, throttled: true }, 'throttled'],
    [{ ok: false, error: 'stale_progress' }, 'rejected'],
  ];
  for (const [result, expectedOutcome] of cases) {
    const events = [];
    const deps = dependencies({ saveNote: async () => result, logEvent: async event => events.push(event) });
    const response = await handleBridgeRequest(postRequest({ book_id: BOOK_ID }), deps);
    assert.equal(events.at(-1).outcome, expectedOutcome);
    const serialized = JSON.stringify({ receipt: await body(response), events });
    for (const sensitive of [READ_TOKEN, WRITE_TOKEN, PRIVATE_NOTE]) {
      assert.equal(serialized.includes(sensitive), false);
    }
    if (expectedOutcome === 'rejected') assert.equal(events.at(-1).error_code, 'stale_progress');
  }
});

test('unknown database rejection details are never returned or recorded', async () => {
  const events = [];
  const response = await handleBridgeRequest(postRequest(), dependencies({
    saveNote: async () => ({ ok: false, error: `${WRITE_TOKEN} ${PRIVATE_NOTE}`, detail: READ_TOKEN }),
    logEvent: async event => events.push(event),
  }));
  assert.equal(response.status, 400);
  assert.deepEqual(await body(response), { ok: false, error: 'rejected' });
  assert.equal(events[0].error_code, 'rejected');
  for (const sensitive of [READ_TOKEN, WRITE_TOKEN, PRIVATE_NOTE]) {
    assert.equal(JSON.stringify(events).includes(sensitive), false);
  }
});

test('telemetry insert failure never breaks a successful bridge request', async () => {
  const response = await handleBridgeRequest(
    getRequest('snapshot'),
    dependencies({ logEvent: async () => { throw new Error('telemetry offline'); } }),
  );
  assert.equal(response.status, 200);
  assert.equal((await body(response)).ok, true);
});

test('health requires the read token, returns no snapshot content, and never writes notes', async () => {
  let reads = 0;
  let writes = 0;
  const deps = dependencies({
    readSnapshot: async () => { reads += 1; return { secret_snapshot_field: 'must-not-leak', state: current }; },
    readNarrativeContext: async () => { assert.fail('Health must never request optional context'); },
    saveNote: async () => { writes += 1; return { ok: true }; },
  });
  const valid = await handleBridgeRequest(getRequest('health'), deps);
  assert.deepEqual(await body(valid), { ok: true, bridge_version: 2, snapshot_available: true });
  const writeToken = await handleBridgeRequest(getRequest('health', WRITE_TOKEN), deps);
  const badToken = await handleBridgeRequest(getRequest('health', 'bad'), deps);
  assert.equal(writeToken.status, 401);
  assert.equal(badToken.status, 401);
  assert.equal(reads, 1);
  assert.equal(writes, 0);
});

test('migration fixes owner internally and grants both bridge RPCs only to service_role', async () => {
  const sql = await readFile(new URL('../../supabase/migrations/20260913180154_add_reading_checkin_bridge_rpcs.sql', import.meta.url), 'utf8');
  assert.match(sql, /from private\.app_state s/);
  assert.match(sql, /return public\.reading_checkin_snapshot\(v_owner_id\)/);
  assert.doesNotMatch(sql, /p_user_id/);
  assert.match(sql, /le\.user_id = v_owner_id/);
  assert.match(sql, /le\.overall_status = 'Currently Reading'/);
  assert.match(sql, /active\.status = 'Reading'/);
  assert.match(sql, /pg_advisory_xact_lock/);
  assert.match(sql, /interval '30 minutes'/);
  assert.match(sql, /revoke all on function public\.reading_checkin_bridge_snapshot\(\) from public, anon, authenticated/);
  assert.match(sql, /grant execute on function public\.reading_checkin_bridge_snapshot\(\) to service_role/);
  assert.match(sql, /revoke all on function public\.save_reading_card_note_bridge[\s\S]*from public, anon, authenticated/);
  assert.match(sql, /grant execute on function public\.save_reading_card_note_bridge[\s\S]*to service_role/);
});
