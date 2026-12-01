const launchId = globalThis.crypto?.randomUUID?.() || `${Date.now()}-${Math.random().toString(36).slice(2)}`;

export function installPerformanceDiagnostics(diagnostics) {
  const event = (type, payload) => diagnostics.event(type, { launch_id: launchId, ...payload });
  const navigation = () => {
    const entry = performance.getEntriesByType('navigation')[0];
    event('document_navigation_timing', {
      navigation_type: entry?.type, response_start_ms: Math.round(entry?.responseStart || 0),
      dom_interactive_ms: Math.round(entry?.domInteractive || 0),
      dom_content_loaded_ms: Math.round(entry?.domContentLoadedEventEnd || 0),
      load_event_ms: Math.round(entry?.loadEventEnd || 0)
    });
  };
  event('document_launch', { ready_state: document.readyState, online: navigator.onLine });
  const onLoad = () => setTimeout(navigation, 0);
  if (document.readyState === 'complete') onLoad();
  else addEventListener('load', onLoad, { once: true });
  let longTasks;
  if (globalThis.PerformanceObserver?.supportedEntryTypes?.includes('longtask')) {
    longTasks = new PerformanceObserver(list => {
      for (const entry of list.getEntries()) event('main_thread_long_task', {
        started_ms: Math.round(entry.startTime), duration_ms: Math.round(entry.duration)
      });
    });
    longTasks.observe({ type: 'longtask', buffered: true });
  }
  return () => {
    removeEventListener('load', onLoad);
    longTasks?.disconnect();
  };
}

function inViewport(node) {
  const box = node.getBoundingClientRect();
  const clip = node.closest('.shelf, .current-reading-track-v36, .upnext-row, .recommended-row, .journey-timeline')?.getBoundingClientRect();
  return box.width > 0 && box.height > 0 && box.bottom > 0 && box.top < innerHeight &&
    box.right > Math.max(0, clip?.left ?? 0) && box.left < Math.min(innerWidth, clip?.right ?? innerWidth);
}

export function measureVisibleRoute(diagnostics, root, { route, started, current, cached }) {
  if (!diagnostics.isActive() || !['home', 'book'].includes(route)) return;
  const selector = route === 'home' ? '#up-next-section' : '.detail-header h1';
  let seenContent = false;
  let seenCover = false;
  let contentFrame = false;
  const deadline = performance.now() + 8000;
  const record = (type, payload = {}) => diagnostics.event(type, {
    launch_id: launchId, cached, duration_ms: Math.round(performance.now() - started), ...payload
  });
  const frame = () => {
    if (!current() || !diagnostics.isActive()) return;
    const content = root.querySelector(selector);
    const visible = content && document.visibilityState === 'visible' && !document.querySelector('.boot-screen')
      && (route === 'home' ? inViewport(root.querySelector('main')) : inViewport(content));
    if (visible && contentFrame) {
      if (!seenContent) {
        seenContent = true;
        record(route === 'home' ? 'home_first_visible_content' : 'book_first_visible_content');
        if (route === 'home' && root.querySelector('.bottom-nav a, .bottom-nav button')) record('home_usable');
      }
      if (route === 'book' && content.closest('.detail-header').dataset.libraryDetail === 'ready') {
        record('book_full_visible_content');
        return;
      }
      if (route === 'home') {
        const covers = [...root.querySelectorAll('main .cover-image')].filter(inViewport);
        const loaded = covers.filter(cover => cover.closest('.cover-loaded') && cover.naturalWidth > 0);
        if (loaded.length && !seenCover) { seenCover = true; record('home_first_visible_cover'); }
        const pending = [...root.querySelectorAll('main [data-initial-pending]')].some(inViewport);
        if (!pending && covers.every(cover => cover.complete || cover.closest('.cover-failed'))) {
          record('home_initial_viewport_complete', { cover_count: covers.length, loaded_covers: loaded.length });
          return;
        }
      }
    }
    contentFrame = visible;
    if (performance.now() < deadline) requestAnimationFrame(frame);
    else record('visible_content_measurement_timeout', { first_content_seen: seenContent, cover_seen: seenCover });
  };
  requestAnimationFrame(frame);
}
