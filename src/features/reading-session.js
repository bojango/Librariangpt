// Shared display calculations never mutate canonical progress.
export function durationSeconds(session, now = Date.now()) {
  const seconds = ((session.ended_at ? Date.parse(session.ended_at) : now) - Date.parse(session.started_at)) / 1000;
  return Number.isFinite(seconds) ? Math.max(0, Math.floor(seconds)) : 0;
}
export function durationHms(seconds) {
  const value = Number.isFinite(seconds) ? Math.max(0, Math.floor(seconds)) : 0;
  return [Math.floor(value / 3600), Math.floor(value / 60) % 60, value % 60].map(n => String(n).padStart(2, '0')).join(':');
}
export function localSessionTime(value) {
  return value ? new Date(value).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' }) : '—';
}
export function sessionStats(session, input) {
  const page = input === '' ? NaN : Number(input);
  const minimum = Math.max(session.start_page, session.book.current_page ?? 0, session.canonicalPage ?? 0);
  const maximum = session.readingTarget ?? session.book.total_pages;
  const valid = Number.isSafeInteger(page) && page >= minimum && (!maximum || page <= maximum);
  const pages = valid ? page - session.start_page : null;
  const seconds = durationSeconds(session);
  return { valid, pages, pace: valid && seconds >= 60 ? (pages * 3600 / seconds).toFixed(1) : null, minimum, maximum };
}

export function canFinishBook(session, stats, input, kind) {
  return stats.valid && kind === 'reading' && session.session_kind === 'reading'
    && Number.isInteger(session.readingTarget) && session.readingTarget > 0
    && Number(input) === session.readingTarget;
}

// Coalesce visibility + focus and check identity/route again after async reads.
export function createNfcLifecycleCheck({ load, allowed, identity, navigate, onError, now = Date.now }) {
  let inFlight = null;
  let lastCheck = -Infinity;
  let lastIdentity = null;
  return async ({ force = false } = {}) => {
    if (!allowed()) return;
    const user = identity();
    if (inFlight?.user === user) return inFlight.pending;
    if (!force && lastIdentity === user && now() - lastCheck < 750) return;
    const flight = { user, pending: null };
    inFlight = flight;
    flight.pending = (async () => {
      try {
        const route = await load();
        if (route && allowed() && identity() === user) navigate(route);
      } catch (error) { onError?.(error); }
      finally {
        if (inFlight === flight) { lastCheck = now(); lastIdentity = user; inFlight = null; }
      }
    })();
    return flight.pending;
  };
}

export function attachSessionDisplay(root, session) {
  const layout = root.querySelector('.layout');
  const nav = root.querySelector('.bottom-nav');
  const actions = root.querySelector('.session-submit-area');
  const viewport = window.visualViewport;
  const positionActions = () => {
    if (!layout || !actions) return;
    const keyboardOpen = viewport && window.innerHeight - viewport.height > 120;
    layout.classList.toggle('session-keyboard-open', Boolean(keyboardOpen));
    layout.style.setProperty('--session-action-height', `${actions.getBoundingClientRect().height}px`);
    if (nav) layout.style.setProperty('--session-dock-clearance', `${Math.max(0, window.innerHeight - nav.getBoundingClientRect().top) + 12}px`);
  };
  let disposed = false;
  nav?.addEventListener('transitionend', positionActions);
  document.fonts?.ready.then(() => { if (!disposed) positionActions(); });
  window.addEventListener('resize', positionActions);
  viewport?.addEventListener('resize', positionActions);
  viewport?.addEventListener('scroll', positionActions);
  positionActions();
  let timer = null;
  const tick = () => {
    const display = root.querySelector('[data-session-timer]');
    if (display) display.textContent = durationHms(durationSeconds(session));
  };
  const visibility = () => {
    clearInterval(timer); timer = null;
    if (!session.ended_at && document.visibilityState !== 'hidden') { tick(); timer = setInterval(tick, 1000); }
  };
  const input = root.querySelector('#nfc-current-page');
  const kind = root.querySelector('#nfc-session-kind');
  const update = () => {
    const stats = sessionStats(session, input.value);
    root.querySelector('[data-session-pages]').textContent = stats.pages ?? '—';
    root.querySelector('[data-session-pace]').textContent = stats.pace == null ? '—' : `${stats.pace} pages/hour`;
    input.setCustomValidity(stats.valid ? '' : `Enter a whole page from ${stats.minimum}${stats.maximum ? ` to ${stats.maximum}` : ' onwards'}.`);
    const finish = canFinishBook(session, stats, input.value, kind.value);
    const primary = root.querySelector('[data-nfc-primary]');
    const secondary = root.querySelector('[data-nfc-secondary]');
    const rating = root.querySelector('#nfc-session-rating');
    primary.value = finish ? 'finish' : 'save';
    primary.textContent = finish ? 'Finish book' : 'Save session';
    secondary.value = finish ? 'save' : 'skip';
    secondary.textContent = finish ? 'Save session without finishing' : 'Skip page entry';
    rating.disabled = !finish;
    rating.closest('[data-nfc-rating]').hidden = !finish;
    positionActions();
  };
  if (input) {
    input.addEventListener('input', update);
    kind.addEventListener('change', update);
    update();
  }
  document.addEventListener('visibilitychange', visibility); visibility();
  return () => {
    clearInterval(timer); document.removeEventListener('visibilitychange', visibility); input?.removeEventListener('input', update);
    kind?.removeEventListener('change', update);
    disposed = true; nav?.removeEventListener('transitionend', positionActions); window.removeEventListener('resize', positionActions);
    viewport?.removeEventListener('resize', positionActions); viewport?.removeEventListener('scroll', positionActions);
    layout?.classList.remove('session-keyboard-open');
    layout?.style.removeProperty('--session-action-height'); layout?.style.removeProperty('--session-dock-clearance');
  };
}
