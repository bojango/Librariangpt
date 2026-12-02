import { createClient } from '@supabase/supabase-js';
import { SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY } from '../../supabase-config.js';

const pendingGets = new Map();
const nativeFetch = globalThis.fetch.bind(globalThis);
let diagnosticHook = null;

export function setNetworkDiagnosticHook(hook) { diagnosticHook = hook; }

function endpointFor(url) {
  const match = url.pathname.match(/^(?:\/mock-supabase)?\/(auth|rest|functions|storage)\/v1\/([a-z0-9_-]+)(?:\/([a-z0-9_-]+))?/i);
  if (!match) return null;
  const [, service, action, name] = match;
  return service === 'rest' && action === 'rpc' && name ? `rest/rpc/${name}` : `${service}/${action}`;
}

async function measuredFetch(request, url) {
  const tracing = diagnosticHook?.isActive();
  const endpoint = tracing ? endpointFor(url) : null;
  const started = endpoint ? performance.now() : 0;
  let response;
  try {
    const bounded = request.method === 'GET' || url.pathname.startsWith('/auth/v1/');
    const signal = bounded && AbortSignal.any && AbortSignal.timeout
      ? AbortSignal.any([request.signal, AbortSignal.timeout(6500)]) : request.signal;
    response = await nativeFetch(request, { signal });
    return response;
  } finally {
    if (endpoint) diagnosticHook?.event('api_request', {
      endpoint, method: request.method, started_ms: Math.round(started), duration_ms: Math.round(performance.now() - started),
      status: response?.status ?? 0, response_bytes: response?.headers.get('content-length') ? Number(response.headers.get('content-length')) : undefined
    });
  }
}

async function dedupedFetch(input, init = {}) {
  const request = new Request(input, init);
  const url = new URL(request.url);
  if (request.method !== 'GET' || !url.hostname.endsWith('.supabase.co') || init.signal) return measuredFetch(request, url);
  const auth = request.headers.get('authorization') || '';
  const key = `${request.method}:${request.url}:${auth}`;
  if (!pendingGets.has(key)) {
    const pending = measuredFetch(request, url).finally(() => {
      if (pendingGets.get(key) === pending) pendingGets.delete(key);
    });
    pendingGets.set(key, pending);
  }
  return (await pendingGets.get(key)).clone();
}

export const supabase = createClient(SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY, {
  auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: true },
  global: { fetch: dedupedFetch }
});

export function clearInflightRequests() {
  pendingGets.clear();
}
