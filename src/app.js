import { clearInflightRequests, setNetworkDiagnosticHook, supabase } from './data/supabase.js';
import { loadTimeSession, loadNfcDestination, loadPendingStart, controlTimeSession, finishTimeSession } from './data/nfc.js';
import { readingSessionFinishView } from './views/reading-session-finish.js';
import { readingSessionActiveView } from './views/reading-session-active.js';
import { attachSessionDisplay, createNfcLifecycleCheck } from './features/reading-session.js';
import { attachSessionBookPicker, sessionBookPickerMarkup } from './features/session-book-picker.js';
import { chrome } from './ui/chrome.js';
import { openNfcBookmarks } from './features/nfc-bookmark.js';
import { clearRequestDedupe, editUpNext, invoke, loadBookDetail, loadCurrentChapters, loadLibraryBooks, loadLibraryBookSummary, loadReaderProfile, loadReadingActivity, loadReadingHistory, loadReadingRecords, loadReadingTimeSessions, loadRecommendations, loadTasteProfile, loadUpNext, refreshUpNextPlanner, rpc, setDataDiagnosticHook, signedAvatarUrl, updateReaderProfile, uploadProfileAvatar } from './data/library.js';
import { createPresentationCache } from './data/presentation-cache.js';
import { createAppState } from './state.js';
import { createRouter, parseRoute } from './router.js';
import { detailFingerprint, sameRoute } from './lifecycle.js';
import { authView, claimView, errorView } from './views/auth.js';
import { homeRecommendationsSection, homeView, upNextShelf, VISIBLE_UP_NEXT_COUNT } from './views/home.js';
import { libraryView } from './views/library.js';
import { collectionsView, collectionDetailView, catalogueBookView } from './views/collections.js';
import { homeJourney, thematicPathView } from './views/thematic-paths.js';
import { buildCollections, catalogueBook, workRouteId } from './features/collections.js';
import { addCatalogueToWishlist, addThematicBookToWishlist, changeThematicAddition, changeThematicPath, clearSeriesCatalogue, loadCatalogue, readThematicPaths, saveReadingPath } from './data/collections.js';
import { profileEditMarkup, profilePhotoActionsMarkup, profileView } from './views/profile.js';
import { recommendationsView } from './views/recommendations.js';
import { bookDetailView, completionValues } from './views/book-detail.js';
import { readingActivitySection } from './views/reading-activity.js';
import { attachReadingActivityCarousel } from './features/reading-activity-carousel.js';
import { localDay, offsetLocalDay, readingActivityData, saveReadingPeriod } from './utils/reading-activity.js';
import { closeModal, showModal, toast } from './ui/feedback.js';
import { setRelatedBookLookup } from './features/related-books.js';
import { openAddBook } from './features/add-book.js';
import { addToWishlist, confirmPause, openCollectionStatus, openCoverPicker, openDnf, openFinish, openPageCount, openProgress, openReview, openStart, refreshMetadata } from './features/reading-actions.js';
import { openUpNextDetails, openUpNextManager } from './features/home-actions.js';
import { canQueueBook, previewQueueEdit } from './features/up-next.js';
import { initialiseCarousel } from './features/current-reading-carousel.js';
import { openBookAdmin } from './features/book-admin.js';
import { copyNfcBookId } from './features/nfc-book-link.js';
import { openEditionBrowser } from './features/editions.js';
import { handleExactCopyAction } from './features/exact-copy.js';
import { handleQuoteAction } from './features/quotes.js';
import { activateCovers, collectCoverImages, reuseCoverImages, setCoverDiagnosticHook } from './ui/cover.js';
import { animateProgress, createStartupReveal, installMotionController, progressSnapshot } from './ui/motion.js';
import { installScrollLifecycle } from './scroll-lifecycle.js';
import { createSupabaseDiagnosticUploader, diagnostics } from './diagnostics/diagnostics.js';
import { installPerformanceDiagnostics, measureVisibleRoute } from './diagnostics/performance.js';
import { connectServiceWorkerDiagnostics, diagnosticScrollTo, installDiagnosticsInstrumentation, recordCurrentTitleState, requestServiceWorkerDiagnosticSnapshot } from './diagnostics/instrumentation.js';
import { diagnosticHistoryMarkup, diagnosticsMenuMarkup, openIssueMarker, syncTestIndicator } from './diagnostics/ui.js';
import { isGoodreadsRefreshDue } from './utils/metadata.js';
import { activateAwardLogos } from './features/accolades.js';

async function isbnTool(kind, book = null) {
  const route = location.hash;
  const ownerId = store.value.session?.user?.id;
  try {
    const tools = await import(new URL('./isbn-scanner.js?v=136', import.meta.url));
    if (route !== location.hash || ownerId !== store.value.session?.user?.id) return;
    const root = document.querySelector('#modal-root');
    const scan = id => {
      const target = id ? store.value.books.find(item => item.id === id) : null;
      if (id && !target) return toast('Refresh the library before scanning this book.', true);
      void isbnTool('scan', target);
    };
    if (kind === 'accuracy') tools.openLibraryAccuracy({ root, rpc, scan,
      openBook: bookId => navigate({ name: 'book', bookId }),
      checkPages: bookId => {
        const target = store.value.books.find(item => item.id === bookId);
        if (target?.display_edition_id) openPageCount(target);
        else navigate({ name: 'book', bookId });
      }
    });
    else tools.openIsbnScanner({ root, book, rpc, invoke, toast, ownerId,
      changed: () => window.dispatchEvent(new CustomEvent('reading-room:refresh')) });
  } catch { toast('Scanner tools could not load. Check your connection and try again.', true); }
}
import { initialiseTheme, READING_ROOM_THEME } from './ui/theme.js';
import { FONT_OPTIONS, applyPreferences, copySectionReset, effectiveAppearance, preferenceStatesEqual, readCachedPreferences, loadRemotePreferences, normalisePreferences, saveRemotePreferences, sectionReset, themeReset, updateAppearanceDraft, updateCopyDraft, validHex } from './ui/preferences.js';
import { UI_COPY } from './ui/copy.js';
import { escapeHtml } from './utils/text.js';
import { installHeaderGreetingClock } from './ui/chrome.js';
import { installStatusSurface, syncStatusSurface } from './ui/status-surface.js';
import { loadActivity } from './data/activity.js';
import { activityTime, feedTab, handleFeedDisclosure } from './features/activity-feed.js';
import { editProfileIdentity } from './features/profile-identity-editor.js';

const app = document.querySelector('#app');
const revealStartup = createStartupReveal(app.querySelector('.boot-screen'), { onComplete: () => syncStatusSurface(document, { force: true }) });
installHeaderGreetingClock();
installStatusSurface();
initialiseTheme();
let preferences = normalisePreferences({ appearanceOverrides: readCachedPreferences().appearanceOverrides });
applyPreferences(preferences);
const store = createAppState();
const lookupLibraryBook = id => store.value.books.find(book => book.id === id);
setRelatedBookLookup(lookupLibraryBook);
let router;
let previousRoute = 'home';
let dataLoad = null;
let sessionGeneration = 0;
let queueManager = null;
let queueEdit = null;
let queueGeneration = 0;
let queueReadVersion = 0;
let queueNeedsRead = false;
let libraryLoaded = false;
let libraryLoadError = null;
let dataRevision = 0;
let preferenceRevision = 0;
let presentationCache = null;
const pendingGroups = new Map();
const loadedGroups = new Map();
let homeCovers = null;
let homeShelfPositions = new Map();
let readingActivityIndex = 0;
let activitySource = null;
let activityCalendar = '';
let activityMidnight;
let activityVisibilityFrame;
let libraryIsCached = false;
let lastLibraryValidation = 0;
const dirtyBooks = new Set();
let startupNfcRecovery = null;
let scrollRestoreFrame = null;
let scrollTrackingSuspended = false;
let diagnosticDisposer = null;
let serviceWorkerRegistration = null;
let motionController = null;
let skipNextRouteTransition = false;
let activityLoadVersion = 0;
let visibleRouteMeasurement = null;
let collectionRefresh = null;
let journeyDetail = null;
let journeyRequest = null;
let journeyMutation = null;

const collectionRoute = route => ['collections', 'collection'].includes(route.name);
const validRows = (value, check) => Array.isArray(value) && value.every(row => row && typeof row === 'object' && check(row));
const validBookCard = book => typeof book.id === 'string' && typeof book.title === 'string';
const validSavedBook = (detail, id) => detail?.routeBookId === id && validBookCard(detail.book || {}) &&
  ['ratings', 'quotes', 'journeys', 'readingOrder', 'accolades', 'readingTimeSessions'].every(key =>
    detail[key] == null || validRows(detail[key], () => true));

async function refreshCollections({ repaint = true } = {}) {
  if (collectionRefresh) return collectionRefresh;
  if(!store.value.session || store.value.pathDraft || store.value.pathSaving) return;
  const generation=sessionGeneration, revision=dataRevision, route={...store.value.route};
  const pending=loadCatalogue().then(async data=>{
    if(sessionGeneration!==generation || revision !== dataRevision || store.value.pathDraft || store.value.pathSaving) return;
    const previous = store.value.collectionData;
    const summaries = { thematicPaths: previous?.thematicPaths, thematicPathsError: previous?.thematicPathsError };
    // Retain a previously loaded catalogue during a temporary provider/API error.
    const next = { ...(data.error && previous?.available ? { ...previous, error: data.error } : data), ...summaries };
    store.value.collectionData = next;
    loadedGroups.set('catalogue', Date.now());
    if (repaint && sameRoute(store.value.route, route) && collectionRoute(route) && JSON.stringify(previous) !== JSON.stringify(next)) {
      await renderRoute(route, { mode: 'refresh' });
    }
  }).catch(error=>console.info('[Reading Room] collection refresh deferred:',error?.message || error)).finally(()=>{if(collectionRefresh===pending)collectionRefresh=null;});
  collectionRefresh=pending;
  return pending;
}

async function refreshJourney() {
  const route=store.value.route;
  if(journeyRequest || journeyMutation || !store.value.session || route.name!=='journey' || app.querySelector('[data-journey-edit][open]')) return;
  const generation=sessionGeneration;
  const pending=readThematicPaths(route.pathId).then(path=>{
    if(generation!==sessionGeneration || journeyMutation || !sameRoute(route,store.value.route) || app.querySelector('[data-journey-edit][open]')) return;
    if(JSON.stringify(path)!==JSON.stringify(journeyDetail)) return renderRoute(route,{mode:'refresh',detail:path});
  }).catch(()=>{}).finally(()=>{if(journeyRequest===pending) journeyRequest=null;});
  journeyRequest=pending;
  return pending;
}

function paintFeed() {
  if (store.value.route.name !== 'profile' || store.value.profileTab !== 'feed') return;
  const panel = app.querySelector('#profile-panel-feed');
  if (!panel) return;
  const focusFilter = panel.contains(document.activeElement) ? document.activeElement?.dataset.feedFilter : null;
  const template = document.createElement('template');
  template.innerHTML = feedTab(store.value);
  panel.replaceWith(template.content);
  if (focusFilter != null) [...app.querySelectorAll('.feed-filters [data-feed-filter]')].find(button => button.dataset.feedFilter === focusFilter)?.focus({ preventScroll: true });
}

async function refreshActivity({ more = false, filter = null, background = false } = {}) {
  if (!store.value.session) return;
  const feed = store.value.activityFeed;
  if (more && feed.loading) return;
  const version = ++activityLoadVersion;
  const userId = store.value.session.user.id;
  if (filter != null) Object.assign(feed, { filter, events: [], cursor: null, hasMore: false, loaded: false });
  feed.loading = true; feed.error = null;
  if (!background) paintFeed();
  try {
    const page = await loadActivity({ filter: feed.filter, cursor: more ? feed.cursor : null, limit: more ? 20 : Math.max(20, feed.events.length) });
    if (version !== activityLoadVersion || store.value.session?.user?.id !== userId) return;
    const events = more ? [...new Map([...feed.events, ...page.events].map(e => [e.id,e])).values()] : page.events;
    const changed = JSON.stringify(feed.events) !== JSON.stringify(events) || !feed.loaded;
    Object.assign(feed, { ...page, events, loaded: true, loading: false });
    if (changed || !background) paintFeed();
  } catch (error) {
    if (version !== activityLoadVersion) return;
    Object.assign(feed, { loading: false, error: error.message || 'Activity unavailable' });
    paintFeed();
  }
}

// Owner-scoped polling also captures changes made by ChatGPT/automation without
// depending on optional Realtime publication configuration.
window.setInterval(() => {
  if(document.visibilityState!=='visible') return;
  if (collectionRoute(store.value.route)) void refreshCollections();
  if (['home', 'collections', 'collection'].includes(store.value.route.name)) void loadJourneySummaries();
  if (['home', 'recommendations'].includes(store.value.route.name)) void loadRecommendationGroup();
  if(store.value.route.name==='journey') void refreshJourney();
  if (store.value.route.name !== 'profile' || store.value.profileTab !== 'feed') return;
  if (!store.value.activityFeed.loading) void refreshActivity({ background: true });
  app.querySelectorAll('.activity-time time').forEach(time => {
    if (!time.parentElement.dataset.timeRevealed) time.textContent = activityTime(time.dateTime).label;
  });
}, 30000);

diagnostics.configure({
  context: () => ({ route: store.value.route, bookId: store.value.route.bookId || null }),
  uploader: createSupabaseDiagnosticUploader(supabase)
});

function startDiagnosticRuntime() {
  if (!diagnostics.isEnabled() || diagnosticDisposer) return;
  const disposeLifecycle = installDiagnosticsInstrumentation({ diagnostics, getRoute: () => store.value.route });
  const disposePerformance = installPerformanceDiagnostics(diagnostics);
  const controllerChange = () => {
    diagnostics.event('sw_controllerchange', { controlled: Boolean(navigator.serviceWorker?.controller) });
    connectServiceWorkerDiagnostics(diagnostics, serviceWorkerRegistration).catch(() => {});
  };
  navigator.serviceWorker?.addEventListener('controllerchange', controllerChange);
  setCoverDiagnosticHook(diagnostics);
  setDataDiagnosticHook(diagnostics);
  setNetworkDiagnosticHook(diagnostics);
  diagnosticDisposer = () => {
    disposeLifecycle();
    disposePerformance();
    navigator.serviceWorker?.removeEventListener('controllerchange', controllerChange);
    navigator.serviceWorker?.controller?.postMessage({ type: 'SET_DIAGNOSTICS', enabled: false });
    setCoverDiagnosticHook(null);
    setDataDiagnosticHook(null);
    setNetworkDiagnosticHook(null);
    diagnosticDisposer = null;
  };
  diagnostics.event('app_generation', { generation: document.querySelector('meta[name="reading-room-generation"]')?.content || 'unknown' });
  diagnostics.event('document_ready_state', { ready_state: document.readyState });
  diagnostics.event('display_mode', diagnostics.environment());
  connectServiceWorkerDiagnostics(diagnostics, serviceWorkerRegistration).catch(() => {});
}

function stopDiagnosticRuntime() {
  diagnosticDisposer?.();
}

function cancelScrollRestore() {
  if (scrollRestoreFrame !== null) cancelAnimationFrame(scrollRestoreFrame);
  scrollRestoreFrame = null;
  app.classList.remove('route-scroll-lock');
}

function currentBook(id = store.value.route.bookId) {
  if (!id) return null;
  const detail = store.value.detail;
  return detail?.book && (detail.book.id === id || detail.routeBookId === id)
    ? detail.book : store.value.books.find(book => book.id === id);
}

function saveCurrentScroll() {
  const name = store.value.route.name;
  if (['home', 'library', 'wishlist', 'profile', 'recommendations', 'collections'].includes(name)) store.saveScroll(name, window.scrollY);
}

function syncNavigation(current, next) {
  const active = next.querySelector('.nav-btn.active')?.dataset.route;
  current.querySelectorAll('.nav-btn').forEach(button => {
    const isActive = button.dataset.route === active;
    button.classList.toggle('active', isActive);
    if (isActive) button.setAttribute('aria-current', 'page');
    else button.removeAttribute('aria-current');
  });
}

function syncHeader(current, next) {
  const oldTitle = current.querySelector('.header-title');
  const newTitle = next.querySelector('.header-title');
  if (oldTitle && newTitle) {
    oldTitle.textContent = newTitle.textContent;
    oldTitle.title = newTitle.title;
  }
  const oldSubtitle = current.querySelector('.header-subtitle');
  const newSubtitle = next.querySelector('.header-subtitle');
  if (oldSubtitle && newSubtitle) oldSubtitle.replaceWith(newSubtitle);
}

function markRouteEntry(main) {
  if (!main || matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  main.classList.add('route-enter');
  main.addEventListener('animationend', () => main.classList.remove('route-enter'), { once: true });
}

function positionAfterPaint(top, reason, route, renderMode, { save = false } = {}) {
  scrollTrackingSuspended = true;
  motionController?.suspend();
  diagnosticScrollTo(diagnostics, reason, { top, left: 0, behavior: 'instant' }, { route: route.name, render_mode: renderMode });
  scrollRestoreFrame = requestAnimationFrame(() => {
    scrollRestoreFrame = null;
    app.classList.remove('route-scroll-lock');
    if (sameRoute(store.value.route, route) && save) store.saveScroll(route.name, window.scrollY);
    scrollTrackingSuspended = false;
    motionController?.resume();
  });
}

function paint(html, { restore = false, restoreY: requestedRestoreY = null, preserveScroll = null, positionY = null, positionReason = 'route_position', lockScrollAnchor = false, reuseCovers = false, transition = false, renderMode = 'direct', routePending = false } = {}) {
  const tracing = diagnostics.isActive();
  const paintStarted = tracing ? performance.now() : 0;
  cancelScrollRestore();
  if (restore || Number.isFinite(positionY) || Number.isFinite(preserveScroll)) {
    scrollTrackingSuspended = true;
    motionController?.suspend();
  }
  const restoreRoute = restore ? { ...store.value.route } : null;
  const restoreY = restore ? (Number.isFinite(requestedRestoreY) ? requestedRestoreY : store.scrollFor(restoreRoute.name)) : null;
  const oldCoverCount = tracing ? app.querySelectorAll('.cover-image').length : 0;
  const previousProgress = progressSnapshot(app);
  const enteringHome = store.value.route.name === 'home';
  const leavingHome = app.dataset.routeView === 'home' && !enteringHome;
  const homeActuallyRendered = app.querySelector('main #up-next-section');
  const shelfKey = row => row.closest('section')?.querySelector('h2')?.textContent || row.className;
  if (homeActuallyRendered) {
    homeShelfPositions = new Map([...app.querySelectorAll('main .shelf, main .upnext-row, main .recommended-row')].map(row => [shelfKey(row), row.scrollLeft]));
    if (leavingHome) homeCovers = collectCoverImages(app, { completeOnly: true });
  }
  const coverPool = enteringHome && homeCovers ? homeCovers : reuseCovers ? collectCoverImages(app) : null;
  if (enteringHome) homeCovers = null;
  if (homeActuallyRendered) readingActivityIndex = activeReadingCard();
  const oldTimeline = app.querySelector('[data-journey-timeline]');
  const timelinePosition = oldTimeline?.scrollLeft;
  if (tracing) diagnostics.event('paint_start', { route: store.value.route.name, render_mode: renderMode, restore_requested: Boolean(restore), preserve_scroll: Number.isFinite(preserveScroll), old_cover_count: oldCoverCount });
  const template = document.createElement('template');
  template.innerHTML = html.trim();
  const nextRoot = template.content.firstElementChild;
  const currentLayout = app.firstElementChild?.matches('.layout') ? app.firstElementChild : null;
  const nextLayout = nextRoot?.matches('.layout') ? nextRoot : null;
  if (lockScrollAnchor) app.classList.add('route-scroll-lock');
  let activationRoot = app;
  let replacement = 'app_root';
  let reusedCoverCount = 0;
  if (currentLayout && nextLayout) {
    const currentMain = currentLayout.querySelector(':scope > main');
    const nextMain = nextLayout.querySelector(':scope > main');
    const openEditionDetails = currentMain.querySelector('.metadata-accordion[open]');
    if (renderMode === 'refresh' && openEditionDetails
      && currentMain.querySelector('.detail-header')?.dataset.bookId === nextMain.querySelector('.detail-header')?.dataset.bookId) {
      nextMain.querySelector('.metadata-accordion')?.setAttribute('open', '');
    }
    if (coverPool) reusedCoverCount = reuseCoverImages(nextMain, coverPool, { activate: false });
    if (transition) markRouteEntry(nextMain);
    currentMain.replaceWith(nextMain);
    syncHeader(currentLayout, nextLayout);
    syncNavigation(currentLayout.querySelector(':scope > .bottom-nav'), nextLayout.querySelector(':scope > .bottom-nav'));
    activationRoot = nextMain;
    replacement = 'main_only';
  } else {
    if (transition) markRouteEntry(nextLayout?.querySelector(':scope > main'));
    app.replaceChildren(template.content);
  }
  app.dataset.routeView = routePending ? 'loading' : store.value.route.name;
  syncQueueControls();
  revealStartup(app);
  syncStatusSurface(document, { force: true });
  activateCovers(activationRoot);
  if (enteringHome) {
    for (const row of activationRoot.querySelectorAll('.shelf, .upnext-row, .recommended-row')) row.scrollLeft = homeShelfPositions.get(shelfKey(row)) || 0;
  }
  const activitySection = activationRoot.querySelector('#reading-activity');
  attachReadingActivityCarousel(activitySection, readingActivityIndex, selectReadingActivityPeriod);
  if (activitySection) checkActivityVisibility();
  activateAwardLogos(activationRoot);
  animateProgress(activationRoot, previousProgress);
  const timeline = activationRoot.querySelector('[data-journey-timeline]');
  if (timeline) {
    const focal = timeline.querySelector('[data-timeline-focal]');
    if (oldTimeline?.dataset.journeyTimeline === timeline.dataset.journeyTimeline &&
      oldTimeline.querySelector('[data-timeline-focal]')?.dataset.timelineFocal === focal?.dataset.timelineFocal) {
      timeline.scrollLeft = timelinePosition;
    } else if (focal) {
      timeline.scrollLeft = focal.offsetLeft;
    }
  }
  activationRoot.querySelectorAll('img:not(.cover-image):not(.award-logo-image)').forEach(image => image.addEventListener('error', () => { image.hidden = true; }, { once: true }));
  initialiseCarousel(activationRoot, {
    onSettledChange: ({ fromIndex, toIndex, cardCount, source }) => diagnostics.event('current_reading_carousel_settled', {
      from_index: fromIndex,
      to_index: toIndex,
      card_count: cardCount,
      source
    })
  });
  syncTestIndicator(diagnostics);
  motionController?.setNavRoute(store.value.route.name, { animate: transition });
  recordCurrentTitleState(diagnostics, 'home_paint_complete');
  if (tracing) {
    const newCoverCount = activationRoot.querySelectorAll('.cover-image').length;
    diagnostics.event('paint_complete', { route: store.value.route.name, render_mode: renderMode, replacement, transition, restore_requested: Boolean(restore), preserve_scroll: Number.isFinite(preserveScroll), old_cover_count: oldCoverCount, new_cover_count: newCoverCount, covers_reused: reusedCoverCount, covers_recreated: Math.max(0, newCoverCount - reusedCoverCount), duration_ms: Math.round(performance.now() - paintStarted) });
  }
  if (restore) positionAfterPaint(restoreY, restore === 'startup' ? 'startup_restore' : 'route_return_restore', restoreRoute, renderMode, { save: true });
  else if (Number.isFinite(positionY)) positionAfterPaint(positionY, positionReason, { ...store.value.route }, renderMode);
  else if (Number.isFinite(preserveScroll)) positionAfterPaint(preserveScroll, 'refresh_preserve', { ...store.value.route }, renderMode);
}

let disposeSessionDisplay = null;
async function renderRoute(route, { mode = 'navigation', detail = null, restoreY = null } = {}) {
  const priorRoute = { ...store.value.route };
  const routeChanged = !sameRoute(priorRoute, route);
  const routeRestoreY = Number.isFinite(restoreY) ? restoreY : store.scrollFor(route.name);
  if (mode === 'noop' && !routeChanged) { diagnostics.event('route_render_noop', { route: route.name, book_id: route.bookId || null, mode }); return; }
  disposeSessionDisplay?.(); disposeSessionDisplay = null;
  const preservedY = mode === 'refresh' ? window.scrollY : null;
  const transition = mode === 'navigation' && routeChanged && !skipNextRouteTransition;
  skipNextRouteTransition = false;
  const version = store.beginRender();
  diagnostics.event('route_render_start', { route: route.name, book_id: route.bookId || null, mode, render_generation: version, route_changed: routeChanged });
  store.setRoute(route);
  if (diagnostics.isActive() && (routeChanged || mode === 'startup' || !visibleRouteMeasurement)) {
    const cached = route.name === 'home' ? libraryIsCached
      : route.name === 'book' && Boolean(presentationCache?.read(`book:${route.bookId}`, value => value?.routeBookId === route.bookId && Boolean(value.book)));
    const measurement = { route: route.name, cached, started: mode === 'startup' ? 0 : performance.now() };
    visibleRouteMeasurement = measurement;
    measureVisibleRoute(diagnostics, app, { ...measurement, current: () => visibleRouteMeasurement === measurement && sameRoute(route, store.value.route) });
  }
  if (!store.value.session) { paint(authView(store.value.authMode), { renderMode: mode }); diagnostics.event('route_render_complete', { route: route.name, mode, render_generation: version }); return; }
  if (route.name === 'home' && mode === 'navigation') {
    if (!loadedGroups.has('chapters')) void loadChapters();
    if (!loadedGroups.has('journeys')) void loadJourneySummaries();
    if (!loadedGroups.has('recommendations')) void loadRecommendationGroup();
    if (!loadedGroups.has('queue-sync')) void synchroniseQueue();
  }
  if(route.name==='collection') {
    const collection=buildCollections(store.value).find(c=>c.key===route.collectionKey);
    if(collection?.catalogue_type==='serialized_novel'&&collection.works.length===1) {
      router.navigate({name:'book',bookId:workRouteId(collection.works[0])},{replace:true});return;
    }
  }
  if (route.name === 'reading-session-choose') {
    try {
      await Promise.all([loadPendingStart(route.sessionId), libraryLoaded ? null : loadSnapshot()]);
      if (!store.isCurrent(version)) return;
      paint(chrome(`<section class="reading-session-finish">${sessionBookPickerMarkup(store.value.books, { pending: true })}</section>`, 'home', { route: route.name, title: 'Choose book' }), { positionY: 0, renderMode: mode });
      attachSessionBookPicker(app, {
        select: async bookId => {
          const result = await controlTimeSession(route.sessionId, 'select', bookId);
          await loadSnapshot({ invalidate: true });
          router.navigate({ name: 'reading-session-active', sessionId: result.session_id }, { replace: true });
        },
        cancel: async () => { await controlTimeSession(route.sessionId, 'cancel'); router.navigate({ name: 'home' }, { replace: true }); }
      });
    } catch { if (store.isCurrent(version)) paint(errorView('This pending reading request is unavailable.'), { renderMode: mode }); }
    return;
  }
  if (['reading-session-finish','reading-session-active'].includes(route.name)) {
    try {
      const session = await loadTimeSession(route.sessionId);
      if (!store.isCurrent(version)) return;
      if (route.name === 'reading-session-active' && session.ended_at) {
        router.navigate({ name: 'reading-session-finish', sessionId: session.id }, { replace: true }); return;
      }
      if (route.name === 'reading-session-finish' && !session.ended_at) {
        router.navigate({ name: 'reading-session-active', sessionId: session.id }, { replace: true }); return;
      }
      paint(session.ended_at ? readingSessionFinishView(session) : readingSessionActiveView(session), { positionY: 0, renderMode: mode });
      disposeSessionDisplay = attachSessionDisplay(app, session);
    } catch { if (store.isCurrent(version)) paint(errorView('This reading session is unavailable. Sign in as its owner.'), { renderMode: mode }); }
    return;
  }
  if (!libraryLoaded && libraryLoadError) {
    if (!['book', 'journey'].includes(route.name)) {
      paint(errorView(libraryLoadError, { retryLibrary: true }), { renderMode: mode });
      return;
    }
  }
  if (!libraryLoaded && ['home', 'library', 'wishlist', 'profile'].includes(route.name)) {
    paint(chrome('<p class="collection-state" role="status">Loading your library…</p>', route.name), { renderMode: mode, routePending: true });
    return;
  }
  if (libraryLoaded && !store.value.books.length && loadedGroups.has('recommendations') && !store.value.aiRecommendations.length && ['home', 'library', 'wishlist', 'profile'].includes(route.name)) {
    paint(claimView(), { renderMode: mode });
    return;
  }
  if (collectionRoute(route) && !loadedGroups.has('catalogue')) {
    paint(chrome('<p class="collection-state" role="status">Loading your collections…</p>', 'library'), { renderMode: mode, routePending: true });
    await Promise.all([refreshCollections({ repaint: false }), loadJourneySummaries({ repaint: false }), loadRecommendationGroup({ repaint: false })]);
    if (!store.isCurrent(version)) return;
    if (route.name === 'collection' && buildCollections(store.value).some(c => c.key === route.collectionKey && c.catalogue_type === 'serialized_novel' && c.works.length === 1)) {
      const collection = buildCollections(store.value).find(c => c.key === route.collectionKey);
      router.navigate({ name: 'book', bookId: workRouteId(collection.works[0]) }, { replace: true });
      return;
    }
  }

  if (route.name==='journey') {
    if (!/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(route.pathId)) {
      paint(thematicPathView(store.value,null),{positionY:0,renderMode:mode});
      return;
    }
    if(routeChanged && !detail) paint(thematicPathView(store.value,null,{loading:true}),{positionY:0,renderMode:mode});
    try {
      const path=detail || await readThematicPaths(route.pathId);
      if(!store.isCurrent(version)) return;
      journeyDetail=path;
      paint(thematicPathView(store.value,path),{preserveScroll:preservedY,reuseCovers:mode==='refresh',renderMode:mode});
    } catch {
      if(store.isCurrent(version)) paint(thematicPathView(store.value,null,{error:true}),{preserveScroll:preservedY,renderMode:mode});
    }
    return;
  }

  if (route.name === 'book') {
    const revision = dataRevision;
    const generation = sessionGeneration;
    const current = () => store.isCurrent(version) && sessionGeneration === generation && revision === dataRevision && sameRoute(store.value.route, route);
    const shelfBook = store.value.aiRecommendations.find(book => book.id === route.bookId);
    const libraryBook = store.value.books.find(book => book.id === route.bookId);
    const catalogue = route.bookId.startsWith('catalogue:') ? catalogueBook(store.value, route.bookId) : null;
    const seed = libraryBook || shelfBook || catalogue;
    const remembered = detail ? null : readPresentation(`book:${route.bookId}`, value => validSavedBook(value, route.bookId));
    let shown = store.value.detail?.routeBookId === route.bookId ? store.value.detail : null;
    let painted = false;
    const summaries = loadedGroups.has('journeys') ? store.value.collectionData?.thematicPaths
      : loadJourneySummaries({ repaint: false }).then(() => store.value.collectionData?.thematicPaths);
    if (!loadedGroups.has('chapters')) void loadChapters();
    const show = (candidate, partial = false) => {
      if (!current()) return;
      if (painted && detailFingerprint(shown) === detailFingerprint(candidate)) return;
      store.value.detail = candidate;
      store.value.route.returnTo = previousRoute;
      paint(bookDetailView(store.value, { partial }), {
        preserveScroll: painted ? window.scrollY : preservedY, positionY: !painted && routeChanged ? 0 : null,
        positionReason: 'book_open_top', lockScrollAnchor: !painted && routeChanged,
        reuseCovers: painted || mode === 'refresh', transition: transition && !painted,
        renderMode: mode
      });
      shown = candidate;
      painted = true;
    };
    if (!detail && mode !== 'refresh') {
      if (remembered && (!libraryBook || !remembered.external)) show({ ...remembered, book: { ...remembered.book, ...libraryBook } });
      else if (seed) show({ book: seed, routeBookId: route.bookId, external: !libraryBook }, true);
      else paint(chrome('<p class="collection-state" role="status">Loading book…</p>', 'library', { route: 'book' }), { transition, renderMode: mode, routePending: true });
    }
    try {
      const loadStarted = performance.now();
      diagnostics.event('book_detail_load_start', { book_id: route.bookId });
      const nextDetail = detail || await loadBookDetail(route.bookId, summaries, {
        onCore: core => { if (!painted && !shown) show(core, true); }
      });
      diagnostics.event('book_detail_load_complete', { book_id: route.bookId, duration_ms: Math.round(performance.now() - loadStarted) });
      if (!current()) { diagnostics.event('route_render_cancelled', { route: route.name, mode, render_generation: version, reason: 'stale_render' }); return; }
      if (!nextDetail.book) {
        store.value.detail = null;
        if (route.bookId.startsWith('catalogue:') && !loadedGroups.has('catalogue')) await refreshCollections({ repaint: false });
        if (!current()) return;
        const fallback = catalogueBook(store.value, route.bookId);
        paint(fallback ? catalogueBookView(store.value, fallback) : errorView('This book could not be found.'), {
          positionY: routeChanged && !painted ? 0 : null, preserveScroll: preservedY, transition: transition && !painted, renderMode: mode
        });
        return;
      }
      show(nextDetail);
      if (!nextDetail.external && nextDetail.book.overall_status === 'Currently Reading') void loadActivityStats();
      presentationCache?.write(`book:${route.bookId}`, nextDetail);
      diagnostics.event('route_render_complete', { route: route.name, mode, render_generation: version });
      if (!nextDetail.external) maybeEnrich(nextDetail, version);
    } catch (error) {
      diagnostics.event('book_detail_load_failed', { book_id: route.bookId, name: error?.name, message: error?.message });
      if (current() && !shown) paint(errorView(error.message || 'Could not load this book'), { renderMode: mode });
      else if (current() && shown) {
        const status = app.querySelector('[data-book-supplement-status]');
        if (status) status.textContent = 'More book information is temporarily unavailable. Pull to refresh to retry.';
        else toast('Showing saved book information. Pull to refresh when connected.', true);
      }
    }
    return;
  }

  store.value.detail = null;
  const options = mode === 'navigation'
    ? { restore: true, restoreY: routeRestoreY, transition, renderMode: mode }
    : mode === 'startup'
      ? { restore: 'startup', restoreY: routeRestoreY, renderMode: mode }
      : { preserveScroll: preservedY, reuseCovers: true, renderMode: mode };
  if (route.name === 'home') paint(homeView(store.value), options);
  else if (route.name === 'collections') paint(collectionsView(store.value), options);
  else if (route.name === 'collection') paint(collectionDetailView(store.value), {...options, restore: false, positionY: routeChanged ? 0 : null});
  else if (route.name === 'library' || route.name === 'wishlist') paint(libraryView(store.value, route.name), options);
  else if (route.name === 'recommendations') {
    if (mode === 'navigation' && Date.now() - (loadedGroups.get('recommendations') || 0) > 30_000) void loadRecommendationGroup();
    if (!store.value.recommendationsStatus || store.value.recommendationsStatus === 'loading') {
      paint(chrome('<p class="collection-state" role="status">Loading recommendations…</p>', 'library'), options);
      void loadRecommendationGroup();
    } else if (store.value.recommendationsStatus === 'unavailable') paint(errorView('Recommendations are temporarily unavailable.', { retryLibrary: true }), options);
    else paint(recommendationsView(store.value), options);
  }
  else {
    paint(profileView(store.value), options);
    void loadProfileGroups();
    if (store.value.profileTab === 'feed' && !store.value.activityFeed.loading) void refreshActivity({ background: store.value.activityFeed.loaded });
  }
  diagnostics.event('route_render_complete', { route: route.name, mode, render_generation: version });
}

function syncQueueControls() {
  queueManager?.update(store.value.upNext, store.value.books, Boolean(queueEdit));
  const button = app.querySelector('[data-add-up-next]');
  if (button) {
    button.disabled = Boolean(queueEdit);
    button.textContent = queueEdit?.bookId === button.dataset.addUpNext ? 'Adding…' : 'Add to Up Next';
  }
}

function setUpNext(queue) {
  const previous = store.value.upNext;
  const previousStatus = store.value.queueStatus;
  store.update({ upNext: queue, queueStatus: 'ready' });
  syncQueueControls();
  if (store.value.route.name !== 'home') return;
  const current = app.querySelector('#up-next-section > :last-child');
  const visible = items => JSON.stringify(items.slice(0, VISIBLE_UP_NEXT_COUNT), (key, value) =>
    key === 'queue_updated_at' ? undefined : value);
  if (!current || previousStatus === 'ready' && visible(previous) === visible(queue)) return;
  const template = document.createElement('template');
  template.innerHTML = upNextShelf(queue, 'ready', store.value.books);
  const next = template.content.firstElementChild;
  const scrollLeft = current.scrollLeft;
  reuseCoverImages(next, collectCoverImages(current), { activate: false });
  current.replaceWith(next);
  next.scrollLeft = scrollLeft;
  activateCovers(next);
}

async function reconcileUpNext() {
  if (!queueNeedsRead || queueEdit || !store.value.session) return;
  queueNeedsRead = false;
  const generation = queueGeneration;
  const readVersion = ++queueReadVersion;
  const user = store.value.session.user.id;
  try {
    const queue = await loadUpNext();
    if (store.value.session?.user?.id === user && queueGeneration === generation && readVersion === queueReadVersion && !queueEdit) {
      setUpNext(queue);
      presentationCache?.write('queue', queue);
    }
  } catch {
    diagnostics.event('queue_reconcile_failed');
    if (store.value.session?.user?.id === user && readVersion === queueReadVersion && !store.value.queueStatus) {
      store.value.queueStatus = 'unavailable';
      repaintData(['home']);
    }
  }
}

async function mutateUpNext(action, args) {
  if (queueEdit || !store.value.session) return false;
  const user = store.value.session.user.id;
  const previous = store.value.upNext;
  const edit = { bookId: action === 'add_first' ? args.book_id : null };
  const isCurrent = () => queueEdit === edit && store.value.session?.user?.id === user;
  const started = performance.now();
  queueEdit = edit;
  queueGeneration += 1;
  presentationCache?.remove('queue');
  clearInflightRequests();
  diagnostics.event('queue_mutation_start', { action, queue_count: previous.length });
  setUpNext(previewQueueEdit(previous, action, args, store.value.books));
  try {
    const queue = await editUpNext(action, args);
    if (!isCurrent()) return false;
    setUpNext(queue);
    presentationCache?.write('queue', queue);
    diagnostics.event('queue_mutation_complete', { action, duration_ms: Math.round(performance.now() - started), queue_count: queue.length });
    const added = queue.find(item => item.id === args.book_id);
    toast(added ? `Added to Up Next at position ${added.position}.` : 'Reading queue updated.');
    return true;
  } catch (error) {
    if (!isCurrent()) return false;
    setUpNext(previous);
    const code = /^[A-Z0-9]{5}$/.test(error?.code || '') ? error.code : null;
    diagnostics.event('queue_mutation_failed', { action, duration_ms: Math.round(performance.now() - started), error_code: code });
    const message = code === '40001' ? 'The queue changed. Check its order and try again.'
      : error?.message === 'Book is not eligible for Up Next' ? 'This book is no longer eligible for Up Next.'
      : 'Could not update Up Next. Check your queue and try again.';
    toast(message, true);
    queueNeedsRead = true;
    return false;
  } finally {
    if (isCurrent()) {
      queueEdit = null;
      syncQueueControls();
      void reconcileUpNext();
    }
  }
}

function readPresentation(key, validate) {
  const entry = presentationCache?.read(key, validate);
  diagnostics.event('presentation_cache_read', { dataset: key.startsWith('book:') ? 'book' : key, hit: Boolean(entry), age_ms: entry?.age });
  return entry?.value;
}

function repaintData(routes) {
  const route = store.value.route;
  if (store.value.session && routes.includes(route.name)) void renderRoute(route, { mode: 'refresh' });
}

function updateHomeRecommendations() {
  if (store.value.route.name !== 'home') return;
  const current = app.querySelector('#ai-recommended-section');
  if (!current) return;
  const template = document.createElement('template');
  template.innerHTML = homeRecommendationsSection(store.value);
  const next = template.content.firstElementChild;
  const scrollLeft = current.querySelector('.recommended-row')?.scrollLeft || 0;
  reuseCoverImages(next, collectCoverImages(current), { activate: false });
  current.replaceWith(next);
  const row = next.querySelector('.recommended-row');
  if (row) row.scrollLeft = scrollLeft;
  activateCovers(next);
}

function updateHomeJourney() {
  if (store.value.route.name !== 'home') return;
  const recommendations = app.querySelector('#ai-recommended-section');
  if (!recommendations) return;
  const main = recommendations.parentElement;
  const current = main.querySelector(':scope > .home-journey, :scope > .home-journey-link');
  const template = document.createElement('template');
  template.innerHTML = homeJourney(store.value.collectionData?.thematicPaths, store.value.books);
  const next = template.content.firstElementChild;
  const oldTimeline = current?.querySelector('[data-journey-timeline]');
  const oldPosition = oldTimeline?.scrollLeft || 0;
  if (next && current) reuseCoverImages(next, collectCoverImages(current), { activate: false });
  current?.remove();
  if (!next) return;
  recommendations.before(next);
  activateCovers(next);
  const timeline = next.querySelector('[data-journey-timeline]');
  const focal = timeline?.querySelector('[data-timeline-focal]');
  if (timeline && focal) {
    const sameFocal = oldTimeline?.dataset.journeyTimeline === timeline.dataset.journeyTimeline &&
      oldTimeline.querySelector('[data-timeline-focal]')?.dataset.timelineFocal === focal.dataset.timelineFocal;
    timeline.scrollLeft = sameFocal ? oldPosition : focal.offsetLeft;
  }
}

function loadGroup(name, fetchData, apply, onFailure = () => {}) {
  if (!store.value.session) return Promise.resolve();
  if (pendingGroups.has(name)) return pendingGroups.get(name);
  const generation = sessionGeneration;
  const revision = dataRevision;
  const started = performance.now();
  const current = () => generation === sessionGeneration && revision === dataRevision;
  const pending = Promise.resolve().then(fetchData).then(data => {
    if (!current()) return;
    loadedGroups.set(name, Date.now());
    apply(data);
    diagnostics.event('dataset_revalidated', { dataset: name, duration_ms: Math.round(performance.now() - started) });
  }).catch(() => {
    if (current()) onFailure();
    diagnostics.event('dataset_unavailable', { dataset: name, duration_ms: Math.round(performance.now() - started) });
  }).finally(() => {
    if (pendingGroups.get(name) === pending) pendingGroups.delete(name);
  });
  pendingGroups.set(name, pending);
  return pending;
}

function checkActivityVisibility() {
  if (store.value.route.name !== 'home' || activityVisibilityFrame != null
    || pendingGroups.has('reading-activity') || Date.now() - (loadedGroups.get('reading-activity') ?? -Infinity) < 30_000) return;
  activityVisibilityFrame = requestAnimationFrame(() => {
    activityVisibilityFrame = null;
    const rect = app.querySelector('#reading-activity')?.getBoundingClientRect();
    if (rect && rect.top < innerHeight && rect.bottom > 0) void loadActivityStats();
  });
}

function activeReadingCard() {
  const dots = [...app.querySelectorAll('.reading-activity-dots button')];
  const index = dots.findIndex(dot => dot.hasAttribute('aria-current'));
  return index < 0 ? readingActivityIndex : index;
}

function selectReadingActivityPeriod(selection) {
  saveReadingPeriod(selection);
  updateReadingActivity(true);
}

function updateReadingActivity(focusPeriod = false) {
  const home = app.querySelector('#reading-activity');
  if (home) {
    readingActivityIndex = activeReadingCard();
    const dots = [...home.querySelectorAll('.reading-activity-dots button')];
    const focusIndex = dots.indexOf(document.activeElement);
    const trackFocused = document.activeElement?.id === 'reading-activity-track';
    const periodFocused = document.activeElement?.id === 'reading-activity-period';
    const template = document.createElement('template');
    template.innerHTML = readingActivitySection(store.value.readingActivity);
    const next = template.content.firstElementChild;
    home.replaceWith(next);
    attachReadingActivityCarousel(next, readingActivityIndex, selectReadingActivityPeriod);
    if (focusPeriod || periodFocused) {
      next.querySelector('#reading-activity-period')?.focus({ preventScroll: true });
    } else if (trackFocused) next.querySelector('.reading-activity-track')?.focus({ preventScroll: true });
    else if (focusIndex >= 0) next.querySelectorAll('.reading-activity-dots button')[focusIndex]?.focus({ preventScroll: true });
  }
  const date = app.querySelector('[data-finish-date]');
  const days = app.querySelector('[data-reading-days-left]');
  const book = store.value.detail?.book;
  if (date && days && book) {
    const estimate = completionValues(book, store.value.readingActivity);
    date.textContent = estimate.date;
    days.textContent = estimate.days;
  }
}

function tickActivityCalendar() {
  clearTimeout(activityMidnight);
  const now = new Date();
  const calendar = [+localDay(now), Intl.DateTimeFormat().resolvedOptions().timeZone].join(':');
  const changed = activityCalendar && calendar !== activityCalendar;
  if (activitySource && calendar !== activityCalendar) {
    store.value.readingActivity = readingActivityData(activitySource, now);
    updateReadingActivity();
  }
  activityCalendar = calendar;
  const { route, detail, session } = store.value;
  if (changed && session && (route.name === 'wishlist' || route.name === 'library' ||
    (route.name === 'book' && detail?.routeBookId === route.bookId && detail.book?.overall_status !== 'Currently Reading'))) {
    void renderRoute(route, { mode: 'refresh', detail });
  }
  activityMidnight = setTimeout(tickActivityCalendar, +offsetLocalDay(now, 1) - +now + 25);
}

function loadActivityStats({ force = false } = {}) {
  const route = store.value.route;
  if (route.name !== 'home' && (route.name !== 'book'
    || store.value.detail?.routeBookId !== route.bookId
    || store.value.detail.book?.overall_status !== 'Currently Reading')) return;
  if (!force && Date.now() - (loadedGroups.get('reading-activity') ?? -Infinity) < 30_000) return;
  return loadGroup('reading-activity', loadReadingActivity, data => {
    activitySource = data;
    activityCalendar = '';
    tickActivityCalendar();
  }, () => {
    loadedGroups.set('reading-activity', Date.now());
    activitySource = null;
    store.value.readingActivity = undefined;
    updateReadingActivity();
  });
}

function loadJourneySummaries({ repaint = true } = {}) {
  return loadGroup('journeys', () => readThematicPaths(), paths => {
    const previous = store.value.collectionData;
    store.value.collectionData = { ...previous, thematicPaths: paths, thematicPathsError: false };
    presentationCache?.write('journeys', paths);
    if (repaint && JSON.stringify(previous?.thematicPaths ?? null) !== JSON.stringify(paths)) {
      updateHomeJourney();
      repaintData(['collections', 'collection']);
    }
  }, () => {
    store.value.collectionData = { ...store.value.collectionData, thematicPathsError: true };
    if (repaint) repaintData(['collections']);
  });
}

function loadRecommendationGroup({ repaint = true } = {}) {
  return loadGroup('recommendations', loadRecommendations, data => {
    const changed = store.value.recommendationsStatus !== 'ready'
      || JSON.stringify([store.value.recommendations, store.value.aiRecommendations]) !== JSON.stringify([data.recommendations, data.aiRecommendations]);
    store.update({ ...data, recommendationsStatus: 'ready' });
    presentationCache?.write('recommendations', data);
    if (repaint && changed) {
      updateHomeRecommendations();
      repaintData(['recommendations', 'collections', 'collection']);
      if (libraryLoaded && !store.value.books.length) repaintData(['home', 'library', 'wishlist', 'profile']);
    }
  }, () => {
    if (store.value.recommendationsStatus === 'ready' || store.value.recommendationsStatus === 'cached') return;
    store.value.recommendationsStatus = 'unavailable';
    if (repaint) { updateHomeRecommendations(); repaintData(['recommendations']); }
  });
}

function loadChapters() {
  return loadGroup('chapters', loadCurrentChapters, chapters => {
    const changed = JSON.stringify(store.value.chapters) !== JSON.stringify(chapters);
    store.value.chapters = chapters;
    presentationCache?.write('chapters', chapters);
    if (changed) repaintData(['home']);
  });
}

function synchroniseQueue() {
  const generation = sessionGeneration;
  const revision = dataRevision;
  const current = () => generation === sessionGeneration && revision === dataRevision;
  return loadGroup('queue-sync', async () => {
    queueNeedsRead = true;
    await reconcileUpNext();
    if (!current()) return;
    try { await refreshUpNextPlanner(); }
    finally {
      if (current()) {
        queueNeedsRead = true;
        await reconcileUpNext();
      }
    }
  }, () => {});
}

function loadProfileGroups({ force = false } = {}) {
  const tab = store.value.profileTab;
  const renderProfile = () => {
    if (store.value.route.name !== 'profile' || !libraryLoaded) return;
    const template = document.createElement('template');
    template.innerHTML = profileView(store.value);
    const selectors = ['.profile-avatar', '.profile-identity', '.profile-bio', '.profile-card-stats'];
    if (store.value.profileTab !== 'feed') selectors.push('.profile-tab-content');
    for (const selector of selectors) {
      const current = app.querySelector(selector);
      const next = template.content.querySelector(selector);
      if (!current || !next || current.contains(document.activeElement)) continue;
      if (selector === '.profile-bio') current.textContent = next.textContent;
      else if (selector === '.profile-identity') {
        for (const field of ['.profile-inline-identity', '.profile-library-name', '.profile-genres']) {
          current.querySelector(field).textContent = next.querySelector(field).textContent;
        }
      } else if (current.outerHTML !== next.outerHTML) current.replaceWith(next);
    }
  };
  const load = (name, work, apply) => {
    if (!force && Date.now() - (loadedGroups.get(name) || 0) < 30_000) return;
    return loadGroup(name, work, value => {
      apply(value);
      store.value.profileDataStatus[name] = 'ready';
      renderProfile();
    }, () => {
      store.value.profileDataStatus[name] = 'unavailable';
      renderProfile();
    });
  };
  return Promise.all([
    load('profile', loadReaderProfile, profile => {
      const avatarUrl = profile?.avatar_path === store.value.profile?.avatar_path ? store.value.profile?.avatarUrl : null;
      store.value.profile = profile && { ...profile, avatarUrl };
      paintFeed();
      if (profile?.avatar_path && !avatarUrl) void loadGroup('avatar', () => signedAvatarUrl(profile.avatar_path), avatar => {
        if (store.value.profile?.avatar_path === profile.avatar_path && avatar) {
          store.value.profile.avatarUrl = avatar;
          renderProfile();
        }
      });
    }),
    load('records', loadReadingRecords, rows => { store.value.readingRecords = rows; }),
    load('taste', loadTasteProfile, rows => { store.value.tasteProfile = rows; }),
    tab === 'stats' && load('time', loadReadingTimeSessions, rows => { store.value.readingTimeSessions = rows; }),
    tab === 'history' && load('history', loadReadingHistory, rows => { store.value.readingHistory = rows; })
  ]);
}

function invalidateData({ persistent = false, bookId = null } = {}) {
  dataRevision += 1;
  dataLoad = collectionRefresh = null;
  pendingGroups.clear();
  loadedGroups.clear();
  clearRequestDedupe();
  clearInflightRequests();
  clearSeriesCatalogue();
  queueReadVersion += 1;
  if (!persistent) return;
  for (const key of ['library', 'queue', 'chapters', 'journeys', 'recommendations']) presentationCache?.remove(key);
  if (bookId) {
    presentationCache?.remove(`book:${bookId}`);
    presentationCache?.remove(`related:${bookId}`);
  }
  else presentationCache?.clearBooks();
}

function syncLibraryStatus(status) {
  store.value.librarySync = status;
  const slot = app.querySelector('[data-library-sync]');
  if (!slot) return;
  slot.hidden = !status;
  slot.textContent = status;
}

async function loadSnapshot({ invalidate = false, retry = false } = {}) {
  if (!store.value.session) { diagnostics.event('snapshot_load_skipped', { reason: 'no_session' }); return; }
  if (invalidate) invalidateData({ persistent: true });
  if (dataLoad) { diagnostics.event('request_deduped', { request_key: 'app-library-snapshot' }); return dataLoad; }
  const started = performance.now();
  diagnostics.event('snapshot_load_start');
  const generation = sessionGeneration;
  const revision = dataRevision;
  const current = () => generation === sessionGeneration && revision === dataRevision;
  const pending = loadLibraryBooks().catch(error => {
    if (retry && current() && navigator.onLine) return loadLibraryBooks();
    throw error;
  }).then(books => {
    if (!current()) return false;
    const changed = !libraryLoaded || JSON.stringify(store.value.books) !== JSON.stringify(books);
    if (changed) store.value.books = books;
    libraryLoaded = true;
    lastLibraryValidation = Date.now();
    libraryIsCached = false;
    libraryLoadError = null;
    syncLibraryStatus('');
    presentationCache?.write('library', books);
    syncQueueControls();
    diagnostics.event('snapshot_load_complete', { duration_ms: Math.round(performance.now() - started), book_count: books.length });
    return changed;
  }).catch(error => {
    if (current()) {
      if (!libraryLoaded) libraryLoadError = 'Check your connection and retry.';
      else syncLibraryStatus('Showing saved library data. Pull to refresh when connected.');
    }
    diagnostics.event('snapshot_load_failed', { duration_ms: Math.round(performance.now() - started), name: error?.name });
    throw error;
  }).finally(() => { if (dataLoad === pending) dataLoad = null; });
  dataLoad = pending;
  return pending;
}

async function refresh({ quiet = false, scope = 'library', bookId = null, mutated = false } = {}) {
  const routeAtStart = { ...store.value.route };
  if (!store.value.session) return;
  if (mutated) {
    dirtyBooks.add(scope === 'book' ? bookId : null);
    if (dirtyBooks.has(null) || dirtyBooks.size > 1 || !libraryLoaded) scope = 'library';
    invalidateData({ persistent: true, bookId: scope === 'book' ? bookId : null });
  }
  else clearInflightRequests();
  const generation = sessionGeneration;
  const revision = dataRevision;
  const current = () => generation === sessionGeneration && revision === dataRevision;
  const started = performance.now();
  diagnostics.event('refresh_start', { scope, book_id: bookId, route: routeAtStart.name });
  const activityRefresh = loadActivityStats({ force: true });
  try {
    if (scope === 'book' && bookId && (routeAtStart.name !== 'book' || routeAtStart.bookId !== bookId)) {
      const book = await loadLibraryBookSummary(bookId);
      if (!current()) return;
      if (book) {
        const exists = store.value.books.some(item => item.id === bookId);
        store.value.books = exists ? store.value.books.map(item => item.id === bookId ? book : item)
          : [...store.value.books, book].sort((left, right) => left.title.localeCompare(right.title));
        if (libraryLoaded) presentationCache?.write('library', store.value.books);
      }
      dirtyBooks.delete(bookId);
      repaintData(['home', 'library', 'wishlist', 'profile']);
      void loadChapters();
      void loadJourneySummaries();
      void synchroniseQueue();
    } else if (scope === 'book' && bookId) {
      const before = detailFingerprint(store.value.detail);
      clearRequestDedupe();
      const detail = await loadBookDetail(bookId, quiet ? store.value.collectionData?.thematicPaths : []);
      if (!current()) return;
      dirtyBooks.delete(bookId);
      if (detail.book && !detail.external) {
        store.value.books = store.value.books.map(book => book.id === bookId ? detail.book : book);
        if (libraryLoaded) presentationCache?.write('library', store.value.books);
      }
      if (detail.book) presentationCache?.write(`book:${bookId}`, detail);
      if (sameRoute(store.value.route, { name: 'book', bookId }) && before !== detailFingerprint(detail)) { diagnostics.event('snapshot_changed', { scope: 'book', book_id: bookId }); await renderRoute(store.value.route, { mode: 'refresh', detail }); }
      else diagnostics.event('snapshot_unchanged', { scope: 'book', book_id: bookId });
      if (mutated) {
        void loadChapters();
        void loadJourneySummaries();
        void synchroniseQueue();
        repaintData(['home', 'library', 'wishlist']);
      }
    } else {
      const changed = await loadSnapshot();
      if (!current()) return;
      dirtyBooks.clear();
      const route = store.value.route;
      if (route.name === 'home' || mutated) { void loadChapters(); void synchroniseQueue(); }
      if (route.name === 'home' || collectionRoute(route) || mutated) void loadJourneySummaries();
      if (route.name === 'home' || route.name === 'recommendations' || collectionRoute(route)) void loadRecommendationGroup();
      if (collectionRoute(route)) void refreshCollections();
      if (route.name === 'profile') void loadProfileGroups({ force: !quiet });
      if (changed || libraryLoadError || route.name === 'book' || route.name === 'journey') { diagnostics.event('snapshot_changed', { scope: 'library' }); await renderRoute(route, { mode: 'refresh' }); }
      else {
        diagnostics.event('snapshot_unchanged', { scope: 'library' });
        if (route.name === 'profile') void refreshActivity({ background: true });
      }
    }
    await activityRefresh;
    if (!current()) return;
    diagnostics.event('refresh_complete', { scope, duration_ms: Math.round(performance.now() - started) });
    if (!quiet) toast('Library refreshed.');
  } catch (error) {
    if (!current()) return;
    diagnostics.event('refresh_failed', { scope, duration_ms: Math.round(performance.now() - started), name: error?.name });
    toast(error.message || 'Could not refresh library', true);
  }
}

const PULL_REFRESH_THRESHOLD = 64;
const PULL_REFRESH_MAX = 96;
const pullRefreshState = {
  tracking: false,
  active: false,
  refreshing: false,
  startX: 0,
  startY: 0,
  distance: 0
};

function pullRefreshIndicator() {
  return app.querySelector('[data-pull-refresh]');
}

function setPullRefreshVisual(distance = 0) {
  const indicator = pullRefreshIndicator();
  if (!indicator) return;
  const armed = distance >= PULL_REFRESH_THRESHOLD;
  const offset = Math.min(30, distance * .45);
  indicator.style.setProperty('--pull-offset', `${offset.toFixed(1)}px`);
  indicator.classList.toggle('is-visible', distance > 4 || pullRefreshState.refreshing);
  indicator.classList.toggle('is-armed', armed && !pullRefreshState.refreshing);
  indicator.classList.toggle('is-refreshing', pullRefreshState.refreshing);
  const label = indicator.querySelector('.pull-refresh-label');
  if (label) label.textContent = pullRefreshState.refreshing ? 'Refreshing…' : armed ? 'Release to refresh' : 'Pull to refresh';
}

function resetPullRefreshGesture() {
  pullRefreshState.tracking = false;
  pullRefreshState.active = false;
  pullRefreshState.distance = 0;
  setPullRefreshVisual(0);
}

function canStartPullRefresh(event) {
  if (pullRefreshState.refreshing || !store.value.session || event.touches.length !== 1 || window.scrollY > 1) return false;
  if (document.querySelector('#modal-root')?.childElementCount) return false;
  if (!app.querySelector('.layout')) return false;
  const target = event.target instanceof Element ? event.target : null;
  return !target?.closest('input, textarea, select, [contenteditable="true"], .modal-backdrop');
}

async function triggerPullRefresh() {
  if (pullRefreshState.refreshing) return;
  pullRefreshState.refreshing = true;
  pullRefreshState.distance = PULL_REFRESH_THRESHOLD;
  setPullRefreshVisual(PULL_REFRESH_THRESHOLD);
  const route = { ...store.value.route };
  diagnostics.event('pull_refresh_triggered', { route: route.name, book_id: route.bookId || null });
  try {
    if (route.name === 'book' && route.bookId) await refresh({ scope: 'book', bookId: route.bookId });
    else await refresh();
  } finally {
    window.setTimeout(() => {
      pullRefreshState.refreshing = false;
      resetPullRefreshGesture();
    }, 220);
  }
}

window.addEventListener('touchstart', event => {
  if (!canStartPullRefresh(event)) return;
  const touch = event.touches[0];
  pullRefreshState.tracking = true;
  pullRefreshState.active = false;
  pullRefreshState.startX = touch.clientX;
  pullRefreshState.startY = touch.clientY;
  pullRefreshState.distance = 0;
}, { passive: true });

window.addEventListener('touchmove', event => {
  if (!pullRefreshState.tracking || event.touches.length !== 1) return;
  const touch = event.touches[0];
  const dx = touch.clientX - pullRefreshState.startX;
  const dy = touch.clientY - pullRefreshState.startY;

  if (window.scrollY > 1 || dy <= 0 || (Math.abs(dx) > Math.abs(dy) * 1.15 && Math.abs(dx) > 8)) {
    resetPullRefreshGesture();
    return;
  }
  if (!pullRefreshState.active && dy < 7) return;

  pullRefreshState.active = true;
  if (event.cancelable) event.preventDefault();
  pullRefreshState.distance = Math.min(PULL_REFRESH_MAX, dy * .56);
  setPullRefreshVisual(pullRefreshState.distance);
}, { passive: false });

window.addEventListener('touchend', () => {
  if (!pullRefreshState.tracking) return;
  const shouldRefresh = pullRefreshState.active && pullRefreshState.distance >= PULL_REFRESH_THRESHOLD;
  pullRefreshState.tracking = false;
  pullRefreshState.active = false;
  if (shouldRefresh) void triggerPullRefresh();
  else resetPullRefreshGesture();
}, { passive: true });

window.addEventListener('touchcancel', () => {
  if (!pullRefreshState.refreshing) resetPullRefreshGesture();
}, { passive: true });

function maybeEnrich(detail, renderVersion) {
  const book = detail.book;
  if (!navigator.onLine) return;
  const metadataComplete = Boolean(book.synopsis && book.cover_url && book.display_edition_id);
  const goodreadsDue = isGoodreadsRefreshDue(detail.ratings, detail.refreshState);
  if (metadataComplete && !goodreadsDue) return;
  const key = `reading-room-${metadataComplete ? 'goodreads' : 'enrich'}:${book.id}`;
  const last = Number(sessionStorage.getItem(key) || 0);
  if (Date.now() - last < 6 * 60 * 60 * 1000) return;
  sessionStorage.setItem(key, String(Date.now()));
  const functionName = metadataComplete ? 'goodreads-rating-refresh' : 'book-background-enrich';
  invoke(functionName, { book_id: book.id }).then(async () => {
    if (!store.isCurrent(renderVersion) || store.value.route.bookId !== book.id) return;
    await refresh({ quiet: true, scope: 'book', bookId: book.id });
  }).catch(error => console.info('[Reading Room] background enrichment deferred:', error?.message || error));
}

function navigate(route, options = {}) {
  if (route.name === 'profile' && store.value.route.name !== 'profile') store.value.profileTab = 'feed';
  const restoreY = store.scrollFor(route.name);
  saveCurrentScroll();
  if (!sameRoute(store.value.route, route)) {
    store.value.collectionAddError=null;
    scrollTrackingSuspended = true;
    motionController?.suspend({ expand: true });
  }
  if (route.name === 'book') {
    previousRoute = ['home', 'library', 'wishlist', 'profile', 'recommendations', 'collections', 'collection', 'journey'].includes(store.value.route.name) ? store.value.route.name : previousRoute;
  }
  diagnostics.event('route_navigation_requested', { from: store.value.route.name, from_book_id: store.value.route.bookId || null, to: route.name, to_book_id: route.bookId || null, source: 'app_navigation' });
  router.navigate(route, { restoreY, ...options });
}

function confirmJourneyOrder(warnings, proceed) {
  const reasons=warnings.map(warning=>`<li><strong>${escapeHtml(warning.prerequisite_title)}</strong> ${escapeHtml(warning.reason)}</li>`).join('');
  const dialog=showModal(`<h2 id="journey-order-confirm-title">Read out of order?</h2><p>Reading the suggested book first can preserve context and avoid spoilers.</p>
    <ul>${reasons}</ul><div class="modal-actions"><button class="btn" data-close>Cancel</button>
    <button class="btn btn-primary" data-accept-order-risk>Read in my order</button></div>`);
  const content=dialog.querySelector('.modal');
  content.setAttribute('role','dialog');
  content.setAttribute('aria-modal','true');
  content.setAttribute('aria-labelledby','journey-order-confirm-title');
  dialog.querySelector('[data-close]').focus({preventScroll:true});
  dialog.querySelector('[data-accept-order-risk]').addEventListener('click',()=>{
    closeModal();
    document.querySelector('.sidebar-backdrop')?.remove();
    void proceed();
  });
}

async function mutateJourney(button, operation) {
  if(journeyMutation || !journeyDetail || !store.value.session) return;
  const route=store.value.route,path=journeyDetail,generation=sessionGeneration;
  if(route.pathId!==path.id) return;
  const token={};
  journeyMutation=token;
  const controls=[...app.querySelectorAll('.journey-detail button:not(:disabled)')];
  controls.forEach(control=>{control.disabled=true;});
  try {
    const outcome=await operation(path);
    if(sessionGeneration!==generation || !outcome) return;
    if(outcome.status==='busy') { toast('The reading path is being updated. Try again shortly.',true); return; }
    if(outcome.status==='stale') toast(outcome.reason==='evidence_changed'
      ? 'The Librarian’s evidence has changed. Review an updated proposal when available.'
      : 'The reading path changed. Review the latest version.',true);
    if(outcome.status==='position_protected') { toast('That position belongs to a pinned, current or completed book.',true); return; }
    if(outcome.status==='dependency_blocked') { toast('The reading order has changed. Review the prerequisite before accepting.',true); return; }
    if(outcome.status==='entry_limit') { toast('This journey has reached its limit for upcoming books.',true); return; }
    if(outcome.path) {
      invalidateData();
      presentationCache?.remove('journeys');
      presentationCache?.clearBooks();
      void loadJourneySummaries();
    }
    if(sameRoute(route,store.value.route)) await renderRoute(route,{mode:'refresh',detail:outcome.path});
    if(outcome.path && sameRoute(route,store.value.route)) {
      if(button.dataset.journeyEntry) {
        const rowButtons=[...app.querySelectorAll('[data-journey-entry]')].filter(item=>item.dataset.journeyEntry===button.dataset.journeyEntry);
        const next=rowButtons.find(item=>!item.disabled &&
          (button.dataset.journeyDirection ? item.dataset.journeyDirection===button.dataset.journeyDirection
            : button.dataset.journeyPin!==undefined ? item.dataset.journeyPin!==undefined : item.dataset.journeySkip!==undefined));
        (next || rowButtons.find(item=>!item.disabled))?.focus({preventScroll:true});
      } else if (button.dataset.journeyAddition) {
        (app.querySelector('[data-journey-addition]') || app.querySelector('.journey-detail h1'))?.focus({preventScroll:true});
      } else app.querySelector('.journey-detail h1')?.focus({preventScroll:true});
    }
  } catch(error) {
    if(generation===sessionGeneration) toast(error.message || 'Could not update this reading path.',true);
  } finally {
    if(journeyMutation===token) journeyMutation=null;
    controls.forEach(control=>{control.disabled=false;});
  }
}

async function wishlistRecommendation(button) {
  const detail = store.value.detail;
  if (!detail?.external || !detail.book || button.disabled) return;
  const generation = sessionGeneration;
  button.disabled = true;
  try {
    const recommendationId = detail.recommendation?.recommendation_id;
    let bookId = detail.book.id;
    if (recommendationId) await rpc('recommendation_add_to_wishlist', { p_recommendation_id: recommendationId });
    else bookId = (await addThematicBookToWishlist(detail.book)).book_id;
    if (generation !== sessionGeneration) return;
    toast('Added to Wishlist.');
    if (bookId && bookId !== detail.routeBookId && store.value.route.bookId === detail.routeBookId) {
      navigate({ name: 'book', bookId }, { replace: true, preserveReturn: true });
    }
    await refresh({ quiet: true });
  } catch (error) {
    toast(error.message || 'Could not add this book to Wishlist.', true);
  } finally {
    button.disabled = false;
  }
}

function openAvatarMenu() {
  const root = showModal(profilePhotoActionsMarkup(), 'profile-action-backdrop');
  const change = root.querySelector('[data-avatar-change]');
  change?.focus();
  change?.addEventListener('click', () => {
    closeModal();
    app.querySelector('[data-avatar-input]')?.click();
  });
}

function openProfileEditor() {
  const generation = sessionGeneration;
  const profile = store.value.profile || {};
  const metadata = store.value.session?.user?.user_metadata || {};
  const root = showModal(profileEditMarkup(profile, metadata), 'profile-edit-backdrop');
  const form = root.querySelector('#profile-edit-form');
  form?.querySelector('[name="display-name"]')?.focus();
  form?.addEventListener('submit', async event => {
    event.preventDefault();
    const button = form.querySelector('[type="submit"]');
    button.disabled = true;
    try {
      const saved = await updateReaderProfile({
        displayName: form.elements['display-name'].value,
        handle: form.elements.handle.value,
        shortBio: form.elements['short-bio'].value
      });
      if (sessionGeneration !== generation) return;
      invalidateData();
      store.value.profile = { ...store.value.profile, ...saved };
      closeModal();
      if (store.value.route.name === 'profile') {
        paint(profileView(store.value), { preserveScroll: window.scrollY, reuseCovers: true });
        void loadProfileGroups();
      }
      toast('Profile updated.');
    } catch (error) {
      toast(error.message || 'Could not update profile.', true);
      button.disabled = false;
    }
  });
}

app.addEventListener('click', async event => {
  const target = event.target instanceof Element ? event.target : null;
  if (!target) return;
  const journeyLink=target.closest('a[href^="#/journey/"]');
  if(journeyLink && !event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey) {
    event.preventDefault();
    navigate(parseRoute(journeyLink.getAttribute('href')));
    return;
  }
  const journeyDecision=target.closest('[data-journey-decision]');
  if(journeyDecision) {
    const action=journeyDecision.dataset.journeyDecision;
    if(action==='archive') {
      const dialog=showModal('<h2>Archive this journey?</h2><p>You can still read it under Archived journeys.</p><div class="modal-actions"><button class="btn" data-close>Cancel</button><button class="btn btn-primary" data-archive-journey>Archive</button></div>');
      dialog.querySelector('[data-archive-journey]').addEventListener('click',()=>{
        closeModal();
        void mutateJourney(journeyDecision,path=>changeThematicPath(path,action));
      });
    } else await mutateJourney(journeyDecision,path=>changeThematicPath(path,action));
    return;
  }
  const journeyAddition=target.closest('[data-journey-addition]');
  if(journeyAddition) {
    const { journeyAddition: proposalId, journeyAdditionDecision: decision } = journeyAddition.dataset;
    await mutateJourney(journeyAddition,path=>changeThematicAddition(path,proposalId,decision));
    return;
  }
  const journeyEntry=target.closest('[data-journey-entry]');
  if(journeyEntry) {
    const {journeyEntry:entry_id,journeyDirection,journeySkip,journeyPin}=journeyEntry.dataset;
    const edit={entry_id,...(journeyDirection ? {direction:Number(journeyDirection)}
      : journeyPin!==undefined ? {pinned:journeyPin==='true'} : {skipped:journeySkip==='true'})};
    await mutateJourney(journeyEntry,async path=>{
      const outcome=await changeThematicPath(path,'edit',edit);
      if(outcome.status!=='confirm_reading_order') return outcome;
      confirmJourneyOrder(outcome.warnings,()=>mutateJourney(journeyEntry,current=>changeThematicPath(current,'edit',{
        ...edit,acknowledge:outcome.warnings.map(warning=>warning.id)
      })));
      return null;
    });
    return;
  }
  const journeyOverride=target.closest('[data-journey-override]');
  if(journeyOverride) {
    const dependency_id=journeyOverride.dataset.journeyOverride;
    const warning=(journeyDetail?.reading_order || journeyDetail?.order_warnings)?.find(item=>item.id===dependency_id);
    if(warning) confirmJourneyOrder([warning],()=>mutateJourney(journeyOverride,path=>changeThematicPath(path,'acknowledge',{dependency_id})));
    return;
  }
  const journeyWishlist=target.closest('[data-journey-wishlist]');
  if(journeyWishlist) {
    await mutateJourney(journeyWishlist,async path=>{
      const entry=[...path.entries,...(path.proposal?.entries || [])].find(({book})=>book && (book.book_id || book.work_key)===journeyWishlist.dataset.journeyWishlist);
      if(!entry?.book || entry.book.overall_status) return null;
      const result=await addThematicBookToWishlist(entry.book);
      toast(result.already_in_library?'This book is already in your Library.':'Added to Wishlist.');
      await loadSnapshot({ invalidate: true });
      return {};
    });
    return;
  }
  const journeyQueue=target.closest('[data-journey-queue]');
  if(journeyQueue) {
    const id=journeyQueue.dataset.journeyQueue;
    if(canQueueBook(currentBook(id))) await mutateJourney(journeyQueue,async path=>
      await mutateUpNext('add_first',{book_id:id}) ? {path} : null);
    return;
  }
  if(target.closest('[data-journey-retry]')) { await renderRoute(store.value.route,{mode:'refresh'}); return; }
  const addCollectionBook=target.closest('[data-collection-add]');
  if(addCollectionBook) {
    if(store.value.collectionAddingKey) return;
    const work=buildCollections(store.value).flatMap(c=>c.works).find(w=>w.key===addCollectionBook.dataset.collectionAdd);
    if(!work || work.library) return;
    const userId=store.value.session?.user?.id,routeAtStart={...store.value.route};
    store.value.collectionAddingKey=work.key;store.value.collectionAddError=null;
    await renderRoute({...routeAtStart},{mode:'refresh'});
    try {
      const result=await addCatalogueToWishlist(work);
      await loadSnapshot({ invalidate: true });
      if(store.value.session?.user?.id!==userId) return;
      toast(result.already_in_library?'This book is already in your Library.':'Added to Wishlist.');
      if(sameRoute(routeAtStart,store.value.route)&&routeAtStart.name==='book') {
        navigate({name:'book',bookId:result.book_id},{replace:true,preserveReturn:true});
      }
    } catch(error) {
      if(store.value.session?.user?.id===userId) {
        const message=error.message || 'Could not add this title. Try again.';
        if(sameRoute(routeAtStart,store.value.route)) store.value.collectionAddError=message;
        else toast(message,true);
      }
    } finally {
      if(store.value.session?.user?.id===userId) {
        store.value.collectionAddingKey=null;
        if(sameRoute(routeAtStart,store.value.route)) await renderRoute({...store.value.route},{mode:'refresh'});
      }
    }
    return;
  }
  const collectionLink=target.closest('a[href^="#/collection/"]');
  if(collectionLink) {
    event.preventDefault();
    store.value.pathDraft=null; store.value.pathError=null;
    navigate(parseRoute(collectionLink.getAttribute('href'))); return;
  }
  if(target.closest('[data-collection-back]')) {
    event.preventDefault();
    if(history.state?.readingRoomReturnHash) { history.back(); }
    else navigate({name:'collections'});
    return;
  }
  const mode=target.closest('[data-collection-mode]');
  if(mode) { store.value.collectionMode=mode.dataset.collectionMode;store.value.pathDraft=null;store.value.pathError=null;paint(collectionDetailView(store.value),{preserveScroll:window.scrollY});return; }
  if(target.closest('[data-collections-retry]')) {
    const generation = sessionGeneration;
    store.value.collectionsLoading=true;
    await renderRoute({...store.value.route},{mode:'refresh'});
    await Promise.all([refreshCollections({ repaint: false }), loadJourneySummaries({ repaint: false })]);
    if (generation !== sessionGeneration) return;
    store.value.collectionsLoading=false;
    if (collectionRoute(store.value.route)) await renderRoute({...store.value.route},{mode:'refresh'});
    return;
  }
  if(target.closest('[data-path-edit]')) {
    const collection=buildCollections(store.value).find(c=>c.key===store.value.route.collectionKey);
    if(!collection || !store.value.collectionData?.available || collection.verified===false) return;
    const saved=new Map(collection.pathWorks.map(w=>[w.key,w]));
    store.value.pathDraft={collectionKey:collection.key,works:[...collection.pathWorks,...collection.works.filter(w=>!saved.has(w.key))].map(w=>({...w,selection:w.selection || (w.recommendation?'recommended':'skipped'),reasoning:w.reasoning || w.recommendation?.why_recommended || null}))};
    paint(collectionDetailView(store.value),{preserveScroll:window.scrollY});return;
  }
  if(target.closest('[data-path-cancel]')) {store.value.pathDraft=null;store.value.pathError=null;paint(collectionDetailView(store.value),{preserveScroll:window.scrollY});return;}
  const move=target.closest('[data-path-move]');
  if(move && store.value.pathDraft) {
    const list=store.value.pathDraft.works,index=Number(move.dataset.pathMove),next=index+Number(move.dataset.direction);
    if(next>=0 && next<list.length) [list[index],list[next]]=[list[next],list[index]];
    paint(collectionDetailView(store.value),{preserveScroll:window.scrollY});
    app.querySelector(`[data-path-move="${next}"][data-direction="${move.dataset.direction}"]`)?.focus({preventScroll:true});return;
  }
  if(target.closest('[data-path-save]') && store.value.pathDraft && !store.value.pathSaving) {
    const draft=store.value.pathDraft,userId=store.value.session.user.id;
    store.value.pathSaving=true;store.value.pathError=null;paint(collectionDetailView(store.value),{preserveScroll:window.scrollY});
    try {
      await saveReadingPath(draft.collectionKey,draft.works);
      if(store.value.session?.user?.id!==userId) return;
      invalidateData();
      store.value.pathSaving=false;store.value.pathDraft=null;
      await refreshCollections({ repaint: false });
    } catch(error) { if(store.value.session?.user?.id===userId) store.value.pathError=error.message || 'Could not save reading path.'; }
    finally {if(store.value.session?.user?.id===userId) {store.value.pathSaving=false;if(store.value.route.name==='collection'&&store.value.route.collectionKey===draft.collectionKey) paint(collectionDetailView(store.value),{preserveScroll:window.scrollY});}}
    return;
  }
  if (handleFeedDisclosure(target)) return;
  const feedFilter = target.closest('[data-feed-filter]');
  if (feedFilter) { await refreshActivity({ filter: feedFilter.dataset.feedFilter }); return; }
  if (target.closest('[data-feed-more]')) { await refreshActivity({ more: true }); return; }
  if (target.closest('[data-feed-retry]')) { await refreshActivity(); return; }
  const identityButton = target.closest('[data-identity-edit],[data-library-name-edit]');
  if (identityButton) {
    const generation = sessionGeneration;
    editProfileIdentity(identityButton, store.value.profile, store.value.session?.user?.user_metadata, async values => {
      const saved = await updateReaderProfile(values);
      if (sessionGeneration !== generation) return;
      invalidateData();
      store.value.profile = { ...store.value.profile, ...saved };
      if (store.value.route.name === 'profile') {
        paint(profileView(store.value), { preserveScroll: window.scrollY, reuseCovers: true });
        app.querySelector(identityButton.matches('[data-library-name-edit]') ? '[data-library-name-edit]' : '[data-identity-edit]')?.focus();
      }
      toast('Profile updated.');
    });
    return;
  }
  const route = target.closest('[data-route]');
  if (route) { navigate({ name: route.dataset.route, bookId: null }); return; }
  const open = target.closest('[data-open-book]');
  if (open && !target.closest('[data-progress]')) {
    if (open.matches('a') && (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey)) return;
    if (open.matches('a')) event.preventDefault();
    navigate({ name: 'book', bookId: open.dataset.openBook });
    return;
  }
  if (target.closest('[data-back]')) {
    scrollTrackingSuspended = true;
    motionController?.suspend({ expand: true });
    if (history.state?.readingRoomReturnHash) history.back();
    else navigate({ name: ['collection','collections','journey'].includes(previousRoute) ? 'collections' : previousRoute });
    return;
  }
  if (target.closest('[data-menu]')) { openMenu(); return; }
  if (target.closest('[data-profile-edit]')) { openProfileEditor(); return; }
  if (target.closest('[data-nfc-bookmarks]')) { await openNfcBookmarks(store.value.books); return; }
  if (target.closest('[data-session-change]')) {
    const id = target.closest('[data-session-change]').dataset.sessionChange;
    const root = showModal(sessionBookPickerMarkup(store.value.books));
    attachSessionBookPicker(root, { select: async bookId => {
      const result = await controlTimeSession(id, 'change', bookId);
      closeModal(); await loadSnapshot({ invalidate: true });
      router.navigate({ name: result.ended_at ? 'reading-session-finish' : 'reading-session-active', sessionId: id }, { replace: true });
    } });
    return;
  }
  if (target.closest('[data-session-end]')) {
    const button = target.closest('[data-session-end]'); button.disabled = true;
    try {
      const result = await controlTimeSession(button.dataset.sessionEnd, 'end');
      router.navigate({ name: 'reading-session-finish', sessionId: result.session_id }, { replace: true });
    } catch (error) { toast(error.message || 'Could not end session', true); button.disabled = false; }
    return;
  }
  if (target.closest('[data-session-restart]')) {
    const id = target.closest('[data-session-restart]').dataset.sessionRestart;
    const root = showModal('<h2>Restart session?</h2><p>The timer will start from now, using this book’s current page.</p><div class="modal-actions"><button class="btn" type="button" data-close>Cancel</button><button class="btn btn-primary" type="button" data-confirm-restart>Restart session</button></div>');
    root.querySelector('[data-confirm-restart]').addEventListener('click', async event => {
      const button = event.currentTarget; button.disabled = true;
      try { await controlTimeSession(id, 'restart'); closeModal(); router.navigate({ name: 'reading-session-active', sessionId: id }, { replace: true }); }
      catch (error) { toast(error.message || 'Could not restart session', true); button.disabled = false; }
    });
    return;
  }
  if (target.closest('[data-avatar-menu]')) { openAvatarMenu(); return; }
  const profileTab = target.closest('[data-profile-tab]');
  if (profileTab) {
    store.value.profileTab = profileTab.dataset.profileTab;
    paint(profileView(store.value), { preserveScroll: window.scrollY, reuseCovers: true });
    app.querySelector(`[data-profile-tab="${store.value.profileTab}"]`)?.focus();
    void loadProfileGroups();
    if (store.value.profileTab === 'feed') void refreshActivity({ background: store.value.activityFeed.loaded });
    return;
  }
  const retryLibrary = target.closest('[data-retry-library]');
  if (retryLibrary) {
    const generation = sessionGeneration;
    retryLibrary.disabled = true;
    try {
      await refresh({ quiet: true });
      if (generation === sessionGeneration && store.value.route.name === 'recommendations') await loadRecommendationGroup();
    } catch {
      if (generation === sessionGeneration) paint(errorView(libraryLoadError, { retryLibrary: true }));
    } finally {
      retryLibrary.disabled = false;
    }
    return;
  }
  if (target.closest('[data-signout]')) { supabase.auth.signOut(); return; }
  if (target.closest('[data-add-book]')) { openAddBook(lookupLibraryBook); return; }
  if (target.closest('[data-upnext-id]')) { openUpNextDetails(store.value.upNext.find(item => String(item.queue_id || item.id) === target.closest('[data-upnext-id]').dataset.upnextId), store.value.books); return; }
  if (target.closest('[data-manage-upnext]')) {
    queueManager = openUpNextManager(mutateUpNext);
    syncQueueControls();
    return;
  }
  const recommendationWishlist = target.closest('[data-recommend-wishlist]');
  if (recommendationWishlist) { await wishlistRecommendation(recommendationWishlist); return; }
  const book = currentBook();
  if (target.closest('[data-progress]')) { openProgress(currentBook(target.closest('[data-progress]').dataset.progress)); return; }
  if (!book) return;
  if (target.closest('[data-add-up-next]') && canQueueBook(book)) void mutateUpNext('add_first', { book_id: book.id });
  else if (target.closest('[data-start]')) openStart(book);
  else if (target.closest('[data-finish]')) openFinish(book);
  else if (target.closest('[data-pause]')) confirmPause(book);
  else if (target.closest('[data-dnf]')) openDnf(book);
  else if (target.closest('[data-wishlist]')) addToWishlist(book, target.closest('[data-wishlist]'));
  else if (target.closest('[data-collection-status]')) openCollectionStatus(book);
  else if (target.closest('[data-review]')) openReview(book);
  else if (target.closest('[data-page-count]')) openPageCount(book);
  else if (target.closest('[data-cover-picker]')) openCoverPicker(book);
  else if (target.closest('[data-refresh-metadata]')) refreshMetadata(book, target.closest('[data-refresh-metadata]'));
  else if (target.closest('[data-book-admin]')) openBookAdmin(book.id);
  else if (target.closest('[data-copy-nfc-book-id]')) copyNfcBookId(book.id, { notify: toast });
  else if (target.closest('[data-editions]')) openEditionBrowser(book.id, targetBook => isbnTool('scan', targetBook));
  else if (target.closest('[data-book-scan]')) void isbnTool('scan', book);
  else if (target.closest('[data-copy-verify]')) handleExactCopyAction('verify', book.id);
  else if (target.closest('[data-copy-photo]')) handleExactCopyAction('photo', book.id);
  else if (target.closest('[data-quote-scan]')) handleQuoteAction('scan', book);
  else if (target.closest('[data-quote-add]')) handleQuoteAction('add', book);
  else if (target.closest('[data-quote-edit]')) handleQuoteAction('edit', book, store.value.detail.quotes.find(quote => quote.id === target.closest('[data-quote-edit]').dataset.quoteEdit));
  else if (target.closest('[data-quote-delete]')) handleQuoteAction('delete', book, store.value.detail.quotes.find(quote => quote.id === target.closest('[data-quote-delete]').dataset.quoteDelete));
  else if (target.closest('[data-quote-toggle]')) toggleQuotes(target.closest('[data-quote-toggle]'));
  else if (target.closest('[data-synopsis]')) toggleSynopsis(target.closest('[data-synopsis]'));
});

app.addEventListener('keydown', event => {
  const tab = event.target.closest('[data-profile-tab]');
  if (tab && ['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) {
    event.preventDefault();
    const tabs = [...app.querySelectorAll('[data-profile-tab]')];
    const index = tabs.indexOf(tab);
    const nextIndex = event.key === 'Home' ? 0 : event.key === 'End' ? tabs.length - 1 : (index + (event.key === 'ArrowRight' ? 1 : -1) + tabs.length) % tabs.length;
    tabs[nextIndex]?.click();
    return;
  }
  if (!['Enter', ' '].includes(event.key)) return;
  const item = event.target.closest('[data-open-book],[data-upnext-id]');
  if (item && !event.target.closest('a,button')) { event.preventDefault(); item.click(); }
});

app.addEventListener('change', async event => {
  const selection=event.target.closest('[data-path-selection]');
  if(selection && store.value.pathDraft) {const work=store.value.pathDraft.works.find(w=>w.key===selection.dataset.pathSelection);if(work) work.selection=selection.value;return;}
  const input = event.target.closest('[data-avatar-input]');
  const file = input?.files?.[0];
  if (!file) return;
  const validTypes = new Set(['image/jpeg', 'image/png', 'image/webp']);
  if (!validTypes.has(file.type) || file.size > 5 * 1024 * 1024) {
    toast('Choose a JPG, PNG or WebP image up to 5 MB.', true);
    input.value = '';
    return;
  }
  const label = app.querySelector('[data-avatar-label]');
  const avatar = app.querySelector('[data-avatar-menu]');
  input.disabled = true;
  if (avatar) avatar.disabled = true;
  if (label) label.textContent = 'UPLOADING…';
  try {
    const generation = sessionGeneration;
    await uploadProfileAvatar(file);
    if (generation !== sessionGeneration) return;
    invalidateData();
    if (store.value.profile) store.value.profile.avatarUrl = null;
    await loadProfileGroups();
    toast('Profile photo updated.');
  } catch (error) {
    toast(error.message || 'Could not upload profile photo.', true);
  } finally {
    input.disabled = false;
    if (avatar) avatar.disabled = false;
    input.value = '';
    if (label) label.textContent = store.value.profile?.avatar_path ? 'CHANGE PHOTO' : 'UPLOAD PHOTO';
  }
});

app.addEventListener('input', event => {
  if(event.target.matches('[data-author-collections]')) {
    store.value.showAuthorCollections=event.target.checked;
    paint(collectionsView(store.value),{preserveScroll:window.scrollY});return;
  }
  if(event.target.matches('[data-collection-search]')) {
    store.value.collectionQuery=event.target.value;
    paint(collectionsView(store.value),{preserveScroll:window.scrollY,reuseCovers:true});app.querySelector('[data-collection-search]')?.focus();return;
  }
  const input = event.target.closest('[data-library-search]');
  if (!input) return;
  const name = input.dataset.librarySearch;
  store.value.queries[name] = input.value;
  const selection = input.selectionStart;
  paint(libraryView(store.value, name), { preserveScroll: window.scrollY, reuseCovers: true });
  const next = app.querySelector('[data-library-search]'); next?.focus(); next?.setSelectionRange(selection, selection);
});

app.addEventListener('click', event => {
  const filter = event.target.closest('[data-filter]');
  if (!filter) return;
  if (filter.dataset.filter === 'Recommended') { navigate({ name: 'recommendations', bookId: null }); return; }
  store.value.filters.library = filter.dataset.filter;
  paint(libraryView(store.value, 'library'), { preserveScroll: window.scrollY, reuseCovers: true });
});

app.addEventListener('click', event => {
  const mode = event.target.closest('[data-auth-mode]');
  if (!mode) return;
  store.value.authMode = mode.dataset.authMode;
  paint(authView(store.value.authMode));
});

app.addEventListener('submit', async event => {
  if(event.target.matches('[data-journey-form]')) {
    event.preventDefault();
    const fields=new FormData(event.target);
    await mutateJourney(event.target.querySelector('[type="submit"]'),path=>changeThematicPath(path,'edit',{
      title:fields.get('title'),description:fields.get('description')
    }));
    return;
  }
  if (event.target.matches('#nfc-finish-form')) {
    event.preventDefault();
    const form = event.target;
    if (form.dataset.saving) return;
    const action = event.submitter?.value ?? form.querySelector('[data-nfc-primary]').value;
    const skip = action === 'skip';
    const finishBook = action === 'finish';
    if (!skip && !form.elements.page.reportValidity()) return;
    if (finishBook && !form.elements.rating.reportValidity()) return;
    const request = {
      page: skip ? null : form.elements.page.valueAsNumber,
      skip, finishBook, kind: form.elements.kind.value,
      rating: finishBook && form.elements.rating.value ? form.elements.rating.valueAsNumber : null,
      readingSessionId: finishBook ? form.dataset.readingSessionId : null
    };
    const controls = [...form.elements].filter(control => !control.disabled);
    form.dataset.saving = 'true';
    controls.forEach(control => { control.disabled = true; });
    const errorMessage = form.querySelector('[data-nfc-error]');
    errorMessage.textContent = '';
    try {
      const result = await finishTimeSession(form.dataset.sessionId, request);
      await loadSnapshot({ invalidate: true }).catch(() => {});
      router.navigate({ name: 'book', bookId: result.book_id }, { replace: true });
    } catch (error) {
      errorMessage.textContent = error.message || 'Could not save session.';
      controls.forEach(control => { control.disabled = false; });
      delete form.dataset.saving;
    }
    return;
  }
  if (event.target.id === 'auth-form') {
    event.preventDefault(); const button = event.target.querySelector('[type="submit"]'); button.disabled = true;
    const result = store.value.authMode === 'signup' ? await supabase.auth.signUp({ email: event.target.email.value.trim(), password: event.target.password.value }) : await supabase.auth.signInWithPassword({ email: event.target.email.value.trim(), password: event.target.password.value });
    if (result.error) { toast(result.error.message, true); button.disabled = false; }
    else if (store.value.authMode === 'signup' && !result.data.session) { toast('Account created. Confirm your email, then sign in.'); store.value.authMode = 'signin'; paint(authView('signin')); }
  }
  if (event.target.id === 'claim-form') {
    event.preventDefault();
    try { await rpc('claim_library', { p_claim_code: event.target['claim-code'].value }); toast('Library claimed.'); await refresh({ quiet: true }); }
    catch (error) { toast(error.message || 'Could not claim library', true); }
  }
});

function toggleQuotes(button) {
  const expanded = button.getAttribute('aria-expanded') !== 'true';
  button.closest('[data-detail-slot="quotes"]').querySelectorAll('[data-extra-quote]').forEach(quote => {
    quote.hidden = !expanded;
  });
  button.setAttribute('aria-expanded', String(expanded));
  button.textContent = expanded ? 'Read less −' : 'Read more +';
}

function toggleSynopsis(button) {
  const text = button.closest('p').querySelector('.synopsis-text');
  const expanded = button.dataset.expanded === '1';
  text.textContent = expanded ? button.dataset.short : button.dataset.full;
  button.textContent = expanded ? 'Read more' : 'Show less';
  button.dataset.expanded = expanded ? '0' : '1';
}

function appearanceEditorMarkup(draft, section) {
  const active = READING_ROOM_THEME;
  const overrides = draft.appearanceOverrides[active] || {};
  const values = effectiveAppearance(draft, active);
  const inherited = key => !(key in overrides);
  const sections = [['colours', 'Colours'], ['typography', 'Typography'], ['geometry', 'Geometry & density'], ['navigation', 'Navigation'], ['labels', 'Labels & titles']];
  const format = (key, value) => ['baseSize','headingAdjust','cardRadius','controlRadius','borderWidth','navHeight','navIconSize','navLabelSize'].includes(key) ? `${value}px` : ['lineHeight','letterSpacing','density'].includes(key) ? Number(value).toFixed(2) : value;
  const number = (key, label, min, max, step = 1) => `<label class="appearance-field">${label}<output data-pref-output="${key}">${format(key, values[key])}${inherited(key) ? ' · Default' : ''}</output><input type="range" data-pref="${key}" min="${min}" max="${max}" step="${step}" value="${values[key]}"></label>`;
  const colour = (key, label) => `<label class="appearance-field">${label}<output data-pref-output="${key}">${values[key]}${inherited(key) ? ' · Default' : ''}</output><span class="appearance-colour"><input type="color" data-pref="${key}" value="${values[key]}"><input class="input" data-pref="${key}" value="${values[key]}" aria-label="${label} hex value${inherited(key) ? ', canonical default' : ''}" maxlength="7"></span></label>`;
  const copyGroups = { nav:['nav.home','nav.library','nav.wishlist','nav.profile'], home:['home.currentlyReading','home.upNext','home.recommended','home.manage','home.seeMore','home.updateProgress','home.openBook'], library:['library.title','library.wishlist'], profile:['profile.title','profile.stats','profile.tasteProfile','profile.history','profile.readingRecord','profile.strongSignals','profile.frictionSignals','profile.completedReads'], book:['book.back','book.synopsis','book.librarianNote','book.yourReview','book.whyRecommended','book.progress'] };
  let body = '';
  if (section === 'typography') body = `<label class="appearance-field">Font<select class="input" data-pref="font"><option value="">Use theme default</option>${FONT_OPTIONS.map(([id,label]) => `<option value="${id}" ${overrides.font === id ? 'selected' : ''}>${label}</option>`).join('')}</select></label>${number('baseSize','Base text size',12,20)}${number('headingAdjust','Heading size',-8,8,1)}${number('lineHeight','Line height',1.2,1.8,.05)}${number('letterSpacing','Letter spacing',-.04,.12,.01)}<label class="appearance-field">Text weight<select class="input" data-pref="fontWeight"><option value="">Use theme default</option>${['400','500','600','700'].map(weight => `<option value="${weight}" ${overrides.fontWeight === weight ? 'selected' : ''}>${weight}</option>`).join('')}</select></label>`;
  if (section === 'colours') body = [['bg','Page background'],['surface','Surface / card'],['surfaceAlt','Secondary surface'],['text','Primary text'],['muted','Muted text'],['border','Border / divider'],['accent','Accent'],['activeBg','Active background'],['activeText','Active text']].map(([key,label]) => colour(key,label)).join('') + `<p class="appearance-warning" data-contrast-warning hidden>Some chosen foreground/background colours may have low contrast.</p>`;
  if (section === 'geometry') body = `${number('cardRadius','Card / panel radius',0,20)}${number('controlRadius','Control radius',0,16)}${number('borderWidth','Border width',0,3)}${number('density','Density / spacing',.85,1.2,.05)}`;
  if (section === 'navigation') body = `${number('navHeight','Navigation height',44,76)}${number('navIconSize','Navigation icon size',14,26)}${number('navLabelSize','Navigation label size',8,16)}<label class="appearance-check"><input type="checkbox" data-pref="showNavLabels" ${values.showNavLabels === false ? '' : 'checked'}> Show navigation labels</label>`;
  if (section === 'labels') body = Object.entries(copyGroups).map(([group, keys]) => `<section class="copy-group"><div><h3>${group === 'nav' ? 'Navigation' : group === 'book' ? 'Book Detail' : group[0].toUpperCase() + group.slice(1)}</h3><button class="text-action" data-copy-reset-section="${group}" type="button">Reset group</button></div>${keys.map(key => `<label class="appearance-field">${UI_COPY[key]}<input class="input" data-copy-key="${key}" value="${escapeHtml(draft.copyOverrides[key] || '')}" placeholder="Default: ${UI_COPY[key]}" maxlength="60"></label>`).join('')}</section>`).join('');
  return `<div class="appearance-editor" role="dialog" aria-modal="true" aria-labelledby="appearance-editor-title"><header class="appearance-editor-head"><div><p class="eyebrow">Appearance</p><h2 id="appearance-editor-title">Customise interface</h2></div><button class="icon-btn" data-appearance-close aria-label="Close appearance editor">×</button></header><div class="appearance-tabs" role="tablist">${sections.map(([id,label]) => `<button data-appearance-section="${id}" role="tab" aria-selected="${id === section}">${label}</button>`).join('')}</div><div class="appearance-editor-body">${body}</div><footer class="appearance-editor-actions"><button class="btn" data-appearance-reset-section>Reset section</button><button class="btn btn-danger" data-appearance-reset-theme>Reset theme</button><span class="appearance-dirty" data-appearance-dirty></span><button class="btn" data-appearance-revert>Revert</button><button class="btn btn-primary" data-appearance-save>Save</button></footer></div>`;
}

function openAppearanceEditor() {
  let saved = normalisePreferences(preferences); let draft = normalisePreferences(preferences); let section = 'colours';
  const theme = READING_ROOM_THEME;
  const root = showModal(appearanceEditorMarkup(draft, section), 'appearance-backdrop');
  const modal = root.querySelector('.modal');
  const dirty = () => !preferenceStatesEqual(draft, saved);
  const syncDirty = () => { const slot = root.querySelector('[data-appearance-dirty]'); if (slot) slot.textContent = dirty() ? 'Unsaved changes' : ''; };
  const repaint = () => { root.querySelector('.modal').innerHTML = appearanceEditorMarkup(draft, section); syncDirty(); };
  const previewAppearance = () => applyPreferences(draft, theme);
  const previewCopy = () => { previewAppearance(); renderRoute({ ...store.value.route }, { mode: 'refresh', detail: store.value.detail }); };
  const syncAppearanceOutput = key => {
    const output = root.querySelector(`[data-pref-output="${key}"]`);
    if (!output) return;
    const value = effectiveAppearance(draft, theme)[key];
    const inherited = !(key in draft.appearanceOverrides[theme]);
    const formatted = ['baseSize','headingAdjust','cardRadius','controlRadius','borderWidth','navHeight','navIconSize','navLabelSize'].includes(key) ? `${value}px` : ['lineHeight','letterSpacing','density'].includes(key) ? Number(value).toFixed(2) : value;
    output.textContent = `${formatted}${inherited ? ' · Default' : ''}`;
  };
  modal.classList.add('appearance-modal');
  modal.addEventListener('click', async event => {
    const target = event.target.closest('button'); if (!target) return;
    if (target.matches('[data-appearance-close]')) { if (dirty() && !confirm('Discard unsaved appearance changes?')) return; draft = normalisePreferences(saved); previewAppearance(); closeModal(); return; }
    if (target.dataset.appearanceSection) { section = target.dataset.appearanceSection; repaint(); return; }
    if (target.matches('[data-appearance-revert]')) { draft = normalisePreferences(saved); previewAppearance(); repaint(); return; }
    if (target.matches('[data-appearance-reset-section]')) { if (section === 'labels') { draft.copyOverrides = {}; previewCopy(); } else { draft = sectionReset(draft, theme, section); previewAppearance(); } repaint(); return; }
    if (target.matches('[data-appearance-reset-theme]')) { if (!confirm('Reset this theme to its canonical appearance?')) return; draft = themeReset(draft, theme); previewAppearance(); repaint(); return; }
    if (target.dataset.copyResetSection) { draft = copySectionReset(draft, target.dataset.copyResetSection); previewCopy(); repaint(); return; }
    if (target.matches('[data-appearance-save]')) {
      const generation = sessionGeneration;
      const revision = ++preferenceRevision;
      try {
        const committed = await saveRemotePreferences(supabase, store.value.session.user.id, draft);
        if (generation !== sessionGeneration || revision !== preferenceRevision) return;
        preferences = committed;
        saved = normalisePreferences(committed);
        draft = normalisePreferences(committed);
        presentationCache?.write('appearance', committed);
        previewAppearance();
        toast('Appearance saved.');
        repaint();
      } catch (error) { if (generation === sessionGeneration) toast(error.message || 'Could not save appearance.', true); }
    }
  });
  modal.addEventListener('input', event => {
    const input = event.target; const key = input.dataset.pref; const copyKey = input.dataset.copyKey;
    if (key) {
      const value = input.type === 'checkbox' ? input.checked : input.value;
      const validColour = input.type === 'color' || !input.closest('.appearance-colour') || validHex(value);
      draft = updateAppearanceDraft(draft, theme, key, value);
      if (validColour) {
        const colour = input.closest('.appearance-colour');
        if (colour) {
          const canonical = effectiveAppearance(draft, theme)[key];
          colour.querySelector('input[type="color"]').value = canonical;
          colour.querySelector('input.input').value = canonical;
        }
        syncAppearanceOutput(key);
        previewAppearance();
      }
      syncDirty();
    }
    if (copyKey) { draft = updateCopyDraft(draft, copyKey, input.value); previewCopy(); syncDirty(); }
  });
  modal.addEventListener('change', event => {
    const input = event.target;
    if (!input.matches('select[data-pref]')) return;
    draft = updateAppearanceDraft(draft, theme, input.dataset.pref, input.value);
    previewAppearance(); syncDirty();
  });
}

function openMenu() {
  document.querySelector('.sidebar-backdrop')?.remove();
  const wrapper = document.createElement('div'); wrapper.className = 'sidebar-backdrop';
  const closeIcon = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="m6 6 12 12M18 6 6 18"/></svg>';
  wrapper.innerHTML = `<aside class="sidebar-panel" role="dialog" aria-modal="true" aria-label="Reading Room menu">
    <div class="sidebar-head"><h2>Reading Room</h2><button type="button" class="icon-btn" data-side-close aria-label="Close menu">${closeIcon}</button></div>
    <section class="sidebar-section"><h3>Appearance</h3><button type="button" class="btn btn-primary" data-open-appearance>Customise appearance</button></section>
    <section class="sidebar-section"><h3>Library tools</h3><div class="sidebar-actions">
      <button type="button" class="btn btn-primary" data-side-scan>Scan ISBN</button>
      <button type="button" class="btn" data-side-nfc>Configure NFC bookmark</button>
      <button type="button" class="btn" data-side-accuracy>Library Accuracy</button>
    </div></section>
    ${diagnosticsMenuMarkup(diagnostics)}
    <section class="sidebar-section"><h3>Log out</h3><button type="button" class="btn btn-danger" data-side-logout>Log out</button></section>
  </aside>`;
  document.body.append(wrapper);
  const closeMenu = () => {
    wrapper.remove();
    app.querySelector('[data-menu]')?.focus({ preventScroll: true });
  };
  const closeButton = wrapper.querySelector('[data-side-close]');
  closeButton.focus({ preventScroll: true });
  wrapper.addEventListener('pointerdown', () => { delete wrapper.dataset.keyboard; });
  wrapper.addEventListener('keydown', event => {
    if (event.key === 'Escape') { event.preventDefault(); closeMenu(); }
    if (event.key !== 'Tab') return;
    wrapper.dataset.keyboard = '';
    const lastButton = [...wrapper.querySelectorAll('button:enabled')].at(-1);
    if ((event.shiftKey && event.target === closeButton) || (!event.shiftKey && event.target === lastButton)) {
      event.preventDefault();
      (event.shiftKey ? lastButton : closeButton).focus();
    }
  });
  if (diagnostics.isEnabled()) diagnostics.listSessions().then(sessions => {
    const slot = wrapper.querySelector('[data-diag-history]');
    if (slot) slot.innerHTML = diagnosticHistoryMarkup(sessions, diagnostics.snapshot().id);
  }).catch(() => {});
  wrapper.addEventListener('click', async event => {
    if (event.target === wrapper || event.target.closest('[data-side-close]')) closeMenu();
    else if (event.target.closest('[data-open-appearance]')) { closeMenu(); openAppearanceEditor(); }
    else if (event.target.closest('[data-side-scan]')) { closeMenu(); void isbnTool('scan'); }
    else if (event.target.closest('[data-side-nfc]')) { closeMenu(); await openNfcBookmarks(store.value.books); }
    else if (event.target.closest('[data-side-accuracy]')) { closeMenu(); void isbnTool('accuracy'); }
    else if (event.target.closest('[data-side-logout]')) { closeMenu(); void supabase.auth.signOut(); }
    else if (event.target.closest('[data-diag-enable]')) {
      await diagnostics.enable(); startDiagnosticRuntime(); await diagnostics.setUserId(store.value.session?.user?.id);
      syncTestIndicator(diagnostics); wrapper.remove(); openMenu();
    } else if (event.target.closest('[data-diag-start]')) {
      await diagnostics.startSession(); await diagnostics.setUserId(store.value.session?.user?.id); startDiagnosticRuntime();
      syncTestIndicator(diagnostics); wrapper.remove(); openMenu();
    } else if (event.target.closest('[data-diag-mark]')) openIssueMarker(diagnostics);
    else if (event.target.closest('[data-diag-copy]')) {
      await navigator.clipboard?.writeText(diagnostics.snapshot().session_code || ''); toast('Session code copied.');
    } else if (event.target.closest('[data-diag-copy-session]')) {
      await navigator.clipboard?.writeText(event.target.closest('[data-diag-copy-session]').dataset.diagCopySession); toast('Session code copied.');
    } else if (event.target.closest('[data-diag-retry]')) {
      try { const result = await diagnostics.upload(event.target.closest('[data-diag-retry]').dataset.diagRetry); toast(`Diagnostic session uploaded · ${result.session_code}`); }
      catch (error) { toast(error.message || 'Diagnostic upload failed.', true); }
      wrapper.remove(); openMenu();
    } else if (event.target.closest('[data-diag-end]')) {
      await requestServiceWorkerDiagnosticSnapshot(diagnostics).catch(() => {});
      await diagnostics.endSession(); syncTestIndicator(diagnostics); wrapper.remove(); openMenu();
    } else if (event.target.closest('[data-diag-upload]')) {
      await requestServiceWorkerDiagnosticSnapshot(diagnostics).catch(() => {});
      const session = await diagnostics.endSession();
      try { const result = await diagnostics.upload(session.id); toast(`Diagnostic session uploaded · ${result.session_code}`); }
      catch (error) { toast(error.message || 'Diagnostic upload failed. Retry from Test Mode.', true); }
      syncTestIndicator(diagnostics); wrapper.remove(); openMenu();
    } else if (event.target.closest('[data-diag-disable]')) {
      await diagnostics.disable(); stopDiagnosticRuntime(); syncTestIndicator(diagnostics); wrapper.remove(); openMenu();
    }
  });
}

window.addEventListener('reading-room:refresh', event => refresh({
  quiet: true,
  mutated: true,
  scope: event.detail?.scope || (store.value.route.name === 'book' ? 'book' : 'library'),
  bookId: event.detail?.bookId || (store.value.route.name === 'book' ? store.value.route.bookId : null)
}));

const checkNfcLifecycle = createNfcLifecycleCheck({
  load: () => loadNfcDestination(parseRoute().name === 'home'),
  allowed: () => Boolean(store.value.session) && document.visibilityState !== 'hidden'
    && ['home','reading-session-active','reading-session-choose'].includes(parseRoute().name),
  identity: () => store.value.session ? sessionGeneration : null,
  navigate: target => {
    if (sameRoute(parseRoute(), target)) return;
    diagnostics.event('nfc_session_redirect', { session_id: target.sessionId, source: startupNfcRecovery ? 'startup' : 'resume' });
    router.navigate(target, { replace: true });
  },
  onError: error => diagnostics.event('nfc_session_redirect_failed', { name: error?.name, message: error?.message })
});
async function redirectPendingNfcOnResume() { await checkNfcLifecycle(); }

function restorePresentation(session) {
  presentationCache = createPresentationCache(session.user.id, window.localStorage);
  const books = readPresentation('library', value => validRows(value, validBookCard));
  const chapters = readPresentation('chapters', value => validRows(value, row => typeof row.id === 'string'));
  const queue = readPresentation('queue', value => validRows(value, validBookCard));
  const paths = readPresentation('journeys', value => validRows(value, path =>
    typeof path.id === 'string' && typeof path.title === 'string' && typeof path.state === 'string' &&
    (!path.timeline || validRows(path.timeline.entries, entry => Boolean(entry.book)))));
  const recommendations = readPresentation('recommendations', value =>
    validRows(value?.recommendations, row => typeof row.book_id === 'string') && validRows(value?.aiRecommendations, validBookCard));
  if (books) {
    store.value.books = books;
    libraryLoaded = libraryIsCached = true;
    syncLibraryStatus(navigator.onLine ? 'Synchronising saved library…' : 'Showing saved library while offline.');
  }
  if (chapters) store.value.chapters = chapters;
  if (queue) store.update({ upNext: queue, queueStatus: 'cached' });
  if (paths) store.value.collectionData = { thematicPaths: paths };
  if (recommendations) store.update({ ...recommendations, recommendationsStatus: 'cached' });
  const savedPreferences = readPresentation('appearance', value => Boolean(value?.appearanceOverrides));
  if (savedPreferences) preferences = normalisePreferences(savedPreferences);
  applyPreferences(preferences);
}

async function syncPreferences(session) {
  const generation = sessionGeneration;
  const revision = preferenceRevision;
  const started = performance.now();
  let outcome = 'complete';
  try {
    const remote = await loadRemotePreferences(supabase, session.user.id);
    if (!remote || generation !== sessionGeneration || revision !== preferenceRevision) return;
    if (document.querySelector('.appearance-editor')) return;
    const changed = !preferenceStatesEqual(preferences, remote);
    preferences = remote;
    applyPreferences(preferences);
    presentationCache?.write('appearance', preferences);
    if (changed) repaintData(['home', 'library', 'wishlist', 'profile', 'recommendations', 'collections', 'collection']);
  } catch { outcome = 'unavailable'; }
  finally { diagnostics.event('preference_sync', { outcome, duration_ms: Math.round(performance.now() - started) }); }
}

function bootstrapSession(session, { start = false } = {}) {
  restorePresentation(session);
  const generation = sessionGeneration;
  const revision = dataRevision;
  const route = parseRoute();
  const cached = libraryIsCached;
  diagnostics.event('auth_bootstrap_started', { cached });
  const nfcStarted = performance.now();
  const nfc = checkNfcLifecycle({ force: true }).finally(() => {
    if (startupNfcRecovery === nfc) startupNfcRecovery = null;
    diagnostics.event('nfc_recovery_settled', { duration_ms: Math.round(performance.now() - nfcStarted) });
  });
  startupNfcRecovery = nfc;
  const initialBooks = loadSnapshot({ retry: true });
  void syncPreferences(session);
  if (route.name === 'home') {
    void loadChapters();
    void loadJourneySummaries();
    void synchroniseQueue();
  }
  if (start) router.start();
  else void renderRoute(route, { mode: 'startup' });
  const apply = changed => {
    if (generation !== sessionGeneration || revision !== dataRevision) return;
    if (changed || !libraryLoaded) {
      const current = store.value.route;
      if (['home', 'library', 'wishlist', 'profile'].includes(current.name) && app.dataset.routeView === 'loading' && sameRoute(route, current)) {
        void renderRoute(current, { mode: 'startup' });
      } else if (!collectionRoute(current) || loadedGroups.has('catalogue')) {
        repaintData(['home', 'library', 'wishlist', 'profile', 'collections', 'collection']);
      }
    }
    if (['home', 'recommendations'].includes(store.value.route.name)) void loadRecommendationGroup();
    diagnostics.event('auth_bootstrap_complete', { cached, has_library: libraryLoaded });
  };
  void initialBooks.then(apply, () => apply(false));
}

async function init() {
  diagnostics.event('app_init_start');
  router = createRouter((route, context) => renderRoute(route, {
    mode: context.source === 'start' ? 'startup' : context.source === 'same-route' ? 'noop' : 'navigation',
    restoreY: context.restoreY
  }), diagnostics);
  diagnostics.event('auth_get_session_start');
  const authStarted = performance.now();
  const { data: { session } } = await supabase.auth.getSession();
  diagnostics.event('auth_get_session_complete', { has_session: Boolean(session), duration_ms: Math.round(performance.now() - authStarted) });
  store.value.session = session;
  if (diagnostics.isEnabled()) void diagnostics.setUserId(session?.user?.id).catch(() => {});
  supabase.auth.onAuthStateChange((authEvent, nextSession) => {
    // Supabase holds its auth lock while notifying listeners.
    window.setTimeout(() => void handleAuthStateChange(authEvent, nextSession), 0);
  });
  if (session) bootstrapSession(session, { start: true });
  else router.start();
  async function handleAuthStateChange(authEvent, nextSession) {
    const previousUserId = store.value.session?.user?.id || null;
    const nextUserId = nextSession?.user?.id || null;
    diagnostics.event('auth_state_change', { event_name: authEvent, previous_user_equals_new: previousUserId === nextUserId, had_user: Boolean(previousUserId), has_user: Boolean(nextUserId) });
    store.value.session = nextSession;
    if (previousUserId === nextUserId) return;
    sessionGeneration += 1;
    invalidateData();
    if (previousUserId) presentationCache?.clear();
    presentationCache = null;
    homeCovers = null;
    homeShelfPositions.clear();
    readingActivityIndex = 0;
    activitySource = null;
    clearTimeout(activityMidnight);
    visibleRouteMeasurement = null;
    journeyRequest = journeyMutation = journeyDetail = null;
    store.beginRender();
    closeModal();
    queueManager = queueEdit = null;
    queueGeneration += 1;
    queueNeedsRead = false;
    disposeSessionDisplay?.(); disposeSessionDisplay = null;
    libraryLoaded = libraryIsCached = false;
    lastLibraryValidation = 0;
    dirtyBooks.clear();
    libraryLoadError = null;
    activityLoadVersion += 1;
    store.update({ collectionData: null, pathDraft: null, pathError: null, pathSaving: false, collectionQuery: '', collectionsLoading: false, showAuthorCollections: false, collectionAddingKey: null, collectionAddError: null, books: [], recommendations: [], aiRecommendations: [], recommendationsStatus: null, queueStatus: null, librarySync: '', upNext: [], chapters: [], profile: null, profileDataStatus: {}, tasteProfile: [], readingHistory: [], readingRecords: null, readingTimeSessions: null, readingActivity: null, detail: null, profileTab: 'feed', activityFeed: { events: [], loading: false, loaded: false, filter: 'all', cursor: null, hasMore: false, error: null } });
    preferences = normalisePreferences({});
    applyPreferences(preferences);
    if (diagnostics.isEnabled()) void diagnostics.setUserId(nextUserId).catch(() => {});
    if (!nextSession) {
      paint(authView(store.value.authMode));
      return;
    }
    paint(chrome('<p role="status">Loading your library…</p>', 'home'));
    bootstrapSession(nextSession);
  }
  if ('serviceWorker' in navigator) navigator.serviceWorker.register('./sw.js').then(registration => {
    serviceWorkerRegistration = registration;
    connectServiceWorkerDiagnostics(diagnostics, registration).catch(() => {});
  }).catch(error => console.info('[Reading Room] service worker unavailable:', error?.message || error));
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') {
      void redirectPendingNfcOnResume();
      tickActivityCalendar();
      if (store.value.route.name === 'book') void loadActivityStats();
      if (store.value.route.name === 'profile') void refresh({ quiet: true });
      else if (store.value.route.name === 'home' && Date.now() - lastLibraryValidation > 30_000) void refresh({ quiet: true });
      else if (collectionRoute(store.value.route)) { void refreshCollections(); void loadJourneySummaries(); }
      else if(store.value.route.name==='journey') void refreshJourney();
    }
  });
  window.addEventListener('focus', () => {
    tickActivityCalendar();
    void redirectPendingNfcOnResume();
  });
  window.addEventListener('pageshow', tickActivityCalendar);
  window.addEventListener('scroll', checkActivityVisibility, { passive: true });
  window.addEventListener('resize', checkActivityVisibility);
  window.addEventListener('online', async () => {
    void redirectPendingNfcOnResume();
    const generation = sessionGeneration;
    const pending = dataLoad;
    if (pending) {
      try { await pending; } catch {}
      if (sessionGeneration !== generation) return;
    }
    void refresh({ quiet: true });
  });
  window.addEventListener('offline', () => { if (libraryLoaded) syncLibraryStatus('Showing saved library while offline.'); });
  diagnostics.event('app_init_complete');
}

installScrollLifecycle({
  getRoute: () => store.value.route,
  save: (name, y) => store.saveScroll(name, y),
  cancelRestore: cancelScrollRestore,
  isSuspended: () => scrollTrackingSuspended
});

motionController = installMotionController({
  getRoute: () => store.value.route,
  goBack: () => {
    skipNextRouteTransition = true;
    app.querySelector('[data-back]')?.click();
  }
});

if ('scrollRestoration' in history) history.scrollRestoration = 'manual';

async function boot() {
  if (diagnostics.isEnabled()) { await diagnostics.initialize(); startDiagnosticRuntime(); }
  await init();
}

boot();
