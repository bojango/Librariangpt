import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { handleBridgeRequest } from '../../supabase/functions/reading-checkin-bridge/core.js';

const READ_TOKEN = 'r'.repeat(64);
const WRITE_TOKEN = 'w'.repeat(64);
const BOOK_ID = '11111111-1111-4111-8111-111111111111';

function dependencies(overrides = {}) {
  return {
    readToken: READ_TOKEN,
    writeToken: WRITE_TOKEN,
    readSnapshot: async () => ({ state: { current_book: { book_id: BOOK_ID } } }),
    saveNote: async () => ({ ok: true, saved: true, duplicate: false, id: BOOK_ID, generated_at: '2026-09-13T18:00:00Z' }),
    logEvent: async () => {},
    ...overrides,
  };
}

async function body(response) {
  return response.json();
}

test('bridge rejects missing and wrong credentials without revealing tokens', async () => {
  for (const token of ['', 'wrong']) {
    const response = await handleBridgeRequest(
      new Request(`https://example.test/bridge?action=snapshot&token=${token}`),
      dependencies(),
    );
    assert.equal(response.status, 401);
    const text = await response.text();
    assert.equal(text.includes(READ_TOKEN), false);
    assert.equal(text.includes(WRITE_TOKEN), false);
    assert.deepEqual(JSON.parse(text), { ok: false, error: 'invalid_credentials' });
  }
});

test('read token returns only the canonical snapshot and cannot select a user', async () => {
  let reads = 0;
  const response = await handleBridgeRequest(
    new Request(`https://example.test/bridge?action=snapshot&token=${READ_TOKEN}&user_id=attacker&table=books`),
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
  return handleBridgeRequest(new Request(`https://example.test/bridge?action=${action}&token=${READ_TOKEN}`), dependencies(deps));
}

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
  let writes = 0;
  const deps = dependencies({ saveNote: async () => { writes += 1; return { ok: true }; } });
  const readOnWrite = await handleBridgeRequest(
    new Request(`https://example.test/bridge?action=note&token=${READ_TOKEN}&note=hello`), deps,
  );
  const writeOnRead = await handleBridgeRequest(
    new Request(`https://example.test/bridge?action=snapshot&token=${WRITE_TOKEN}`), deps,
  );
  assert.equal(readOnWrite.status, 401);
  assert.equal(writeOnRead.status, 401);
  assert.equal(writes, 0);
});

test('GET compatibility and POST send the same validated note payload', async () => {
  const payloads = [];
  const deps = dependencies({
    saveNote: async payload => {
      payloads.push(payload);
      return { ok: true, saved: true, duplicate: false, id: BOOK_ID, generated_at: 'now' };
    },
  });
  const query = new URLSearchParams({
    action: 'note', token: WRITE_TOKEN, book_id: BOOK_ID, page: '117',
    progress_percent: '42.5', note: '  A brief note.  ', chapter_number: '7', chapter_title: 'The Division',
  });
  const getResponse = await handleBridgeRequest(new Request(`https://example.test/bridge?${query}`), deps);
  const postResponse = await handleBridgeRequest(new Request('https://example.test/bridge', {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      action: 'note', token: WRITE_TOKEN, book_id: BOOK_ID, page: 117,
      progress_percent: 42.5, note_text: '  A brief note.  ', chapter_number: '7', chapter_title: 'The Division',
    }),
  }), deps);
  assert.equal(getResponse.status, 200);
  assert.equal(postResponse.status, 200);
  assert.deepEqual(payloads[0], payloads[1]);
  assert.deepEqual(payloads[0], {
    p_note_text: 'A brief note.', p_book_id: BOOK_ID, p_page: 117,
    p_progress_percent: 42.5, p_chapter_number: '7', p_chapter_title: 'The Division',
  });
});

test('note validation rejects blank, oversized, malformed page, and malformed progress', async () => {
  const cases = [
    [`note=+++`, 'note_required'],
    [`note=${encodeURIComponent('x'.repeat(401))}`, 'note_too_long'],
    ['note=ok&page=-1', 'invalid_page'],
    ['note=ok&page=1.5', 'invalid_page'],
    ['note=ok&progress_percent=100.1', 'invalid_progress'],
    ['note=ok&progress_percent=NaN', 'invalid_progress'],
    ['note=ok&progress_percent=0x10', 'invalid_progress'],
  ];
  for (const [query, error] of cases) {
    const response = await handleBridgeRequest(
      new Request(`https://example.test/bridge?action=note&token=${WRITE_TOKEN}&${query}`),
      dependencies(),
    );
    assert.equal(response.status, 400);
    assert.deepEqual(await body(response), { ok: false, error });
  }
});

test('database validation results reject non-current, unrelated, and stale writes', async () => {
  for (const error of ['book_not_currently_reading', 'active_session_unavailable', 'stale_progress']) {
    const response = await handleBridgeRequest(
      new Request(`https://example.test/bridge?action=note&token=${WRITE_TOKEN}&note=ok&book_id=${BOOK_ID}`),
      dependencies({ saveNote: async () => ({ ok: false, error }) }),
    );
    assert.equal(response.status, 400);
    assert.deepEqual(await body(response), { ok: false, error });
  }
});

test('an exact repeated GET is a no-op and does not create a second note', async () => {
  const seen = new Set();
  let inserts = 0;
  const deps = dependencies({
    saveNote: async payload => {
      const key = JSON.stringify(payload);
      if (seen.has(key)) return { ok: true, saved: false, duplicate: true, id: BOOK_ID, generated_at: 'now' };
      seen.add(key);
      inserts += 1;
      return { ok: true, saved: true, duplicate: false, id: BOOK_ID, generated_at: 'now' };
    },
  });
  const url = `https://example.test/bridge?action=note&token=${WRITE_TOKEN}&note=steady&book_id=${BOOK_ID}&page=12`;
  const first = await body(await handleBridgeRequest(new Request(url), deps));
  const second = await body(await handleBridgeRequest(new Request(url), deps));
  assert.equal(first.saved, true);
  assert.equal(second.saved, false);
  assert.equal(second.duplicate, true);
  assert.equal(inserts, 1);
});

test('unsupported actions, methods, and arbitrary operation names have no effect', async () => {
  let reads = 0;
  let writes = 0;
  const deps = dependencies({
    readSnapshot: async () => { reads += 1; return {}; },
    saveNote: async () => { writes += 1; return {}; },
  });
  for (const action of ['execute_sql', 'rpc', 'table', 'drop table books']) {
    const response = await handleBridgeRequest(
      new Request(`https://example.test/bridge?action=${encodeURIComponent(action)}&token=${WRITE_TOKEN}&sql=select+*+from+books`),
      deps,
    );
    assert.equal(response.status, 400);
    assert.deepEqual(await body(response), { ok: false, error: 'unsupported_action' });
  }
  const put = await handleBridgeRequest(new Request('https://example.test/bridge', { method: 'PUT' }), deps);
  assert.equal(put.status, 405);
  assert.equal(reads, 0);
  assert.equal(writes, 0);
});

test('OPTIONS is supported without credentialed or wildcard browser CORS', async () => {
  const response = await handleBridgeRequest(
    new Request('https://example.test/bridge', { method: 'OPTIONS' }), dependencies(),
  );
  assert.equal(response.status, 204);
  assert.equal(response.headers.get('access-control-allow-methods'), 'GET, POST, OPTIONS');
  assert.equal(response.headers.get('access-control-allow-origin'), null);
  assert.equal(response.headers.get('access-control-allow-credentials'), null);
  assert.equal(response.headers.get('cache-control'), 'no-store, private');
});

test('unexpected database failures return a stable minimal response', async () => {
  const response = await handleBridgeRequest(
    new Request(`https://example.test/bridge?action=snapshot&token=${READ_TOKEN}`),
    dependencies({ readSnapshot: async () => { throw new Error(`database failed ${READ_TOKEN}`); } }),
  );
  assert.equal(response.status, 503);
  assert.deepEqual(await body(response), { ok: false, error: 'temporarily_unavailable' });
});

test('snapshot success and invalid credentials record secret-free telemetry', async () => {
  const events = [];
  const deps = dependencies({ logEvent: async event => events.push(event) });
  await handleBridgeRequest(new Request(`https://example.test/bridge?action=snapshot&token=${READ_TOKEN}`), deps);
  await handleBridgeRequest(new Request(`https://example.test/bridge?action=snapshot&token=bad-${READ_TOKEN}`), deps);
  assert.deepEqual(events.map(event => [event.action, event.outcome, event.http_status]), [
    ['snapshot', 'success', 200], ['snapshot', 'invalid_credentials', 401],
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
    const note = `private-note-${expectedOutcome}`;
    const deps = dependencies({ saveNote: async () => result, logEvent: async event => events.push(event) });
    await handleBridgeRequest(new Request(`https://example.test/bridge?action=note&token=${WRITE_TOKEN}&book_id=${BOOK_ID}&note=${note}`), deps);
    assert.equal(events.at(-1).outcome, expectedOutcome);
    assert.equal(JSON.stringify(events).includes(note), false);
    if (expectedOutcome === 'rejected') assert.equal(events.at(-1).error_code, 'stale_progress');
  }
});

test('telemetry insert failure never breaks a successful bridge request', async () => {
  const response = await handleBridgeRequest(
    new Request(`https://example.test/bridge?action=snapshot&token=${READ_TOKEN}`),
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
  const valid = await handleBridgeRequest(new Request(`https://example.test/bridge?action=health&token=${READ_TOKEN}`), deps);
  assert.deepEqual(await body(valid), { ok: true, bridge_version: 2, snapshot_available: true });
  const writeToken = await handleBridgeRequest(new Request(`https://example.test/bridge?action=health&token=${WRITE_TOKEN}`), deps);
  const badToken = await handleBridgeRequest(new Request('https://example.test/bridge?action=health&token=bad'), deps);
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
