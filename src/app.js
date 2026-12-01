import { clearInflightRequests, supabase } from './data/supabase.js';
import { loadTimeSession, loadNfcDestination, loadPendingStart, controlTimeSession, setTimeSessionKind, finishTimeSession } from './data/nfc.js';
import { readingSessionFinishView } from './views/reading-session-finish.js';
import { readingSessionActiveView } from './views/reading-session-active.js';
import { attachSessionDisplay, createNfcLifecycleCheck } from './features/reading-session.js';
import { attachSessionBookPicker, sessionBookPickerMarkup } from './features/session-book-picker.js';
import { chrome } from './ui/chrome.js';
import { openNfcBookmarks } from './features/nfc-bookmark.js';
import { clearRequestDedupe, editUpNext, invoke, loadBookDetail, loadUpNext, refreshLibrary, rpc, setDataDiagnosticHook, updateReaderProfile, uploadProfileAvatar } from './data/library.js';
import { createAppState } from './state.js';
import { createRouter, parseRoute, routeHash } from './router.js';
import { detailFingerprint, sameRoute, snapshotFingerprint } from './lifecycle.js';
import { authView, claimView, errorView } from './views/auth.js';
import { homeView, upNextShelf, VISIBLE_UP_NEXT_COUNT } from './views/home.js';
import { libraryView } from './views/library.js';
import { collectionsView, collectionDetailView, catalogueBookView } from './views/collections.js';
import { thematicPathView } from './views/thematic-paths.js';
import { buildCollections, catalogueBook, workRouteId } from './features/collections.js';
import { addCatalogueToWishlist, addThematicBookToWishlist, changeThematicAddition, changeThematicPath, loadCollectionData, readThematicPaths, saveReadingPath } from './data/collections.js';
import { profileEditMarkup, profilePhotoActionsMarkup, profileView } from './views/profile.js';
import { recommendationsView } from './views/recommendations.js';
import { bookDetailView } from './views/book-detail.js';
import { loadingBookView } from './views/loading.js';
import { closeModal, showModal, toast } from './ui/feedback.js';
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
import { connectServiceWorkerDiagnostics, diagnosticScrollTo, installDiagnosticsInstrumentation, recordCurrentTitleState, requestServiceWorkerDiagnosticSnapshot } from './diagnostics/instrumentation.js';
import { diagnosticHistoryMarkup, diagnosticsMenuMarkup, openIssueMarker, syncTestIndicator } from './diagnostics/ui.js';
import { isGoodreadsRefreshDue } from './utils/metadata.js';
import { activateAwardLogos } from './features/accolades.js';

async function isbnTool(kind, book = null) {
  const route = location.hash;
  const ownerId = store.value.session?.user?.id;
  try {
    const tools = await import(new URL('./isbn-scanner.js?v=135', import.meta.url));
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
import { applyTheme, initialiseTheme, savedTheme, themeSelectorMarkup } from './ui/theme.js';
import { FONT_OPTIONS, applyPreferences, cachePreferences, copySectionReset, effectiveAppearance, preferenceStatesEqual, readCachedPreferences, loadRemotePreferences, normalisePreferences, saveRemotePreferences, sectionReset, themeReset, updateAppearanceDraft, updateCopyDraft, validHex } from './ui/preferences.js';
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
let preferences = readCachedPreferences();
applyPreferences(preferences, savedTheme());
const store = createAppState();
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
let readingDataRevision = 0;
let snapshotReadingRevision = 0;
let scrollRestoreFrame = null;
let sessionBootstrapUser = null;
let scrollTrackingSuspended = false;
let diagnosticDisposer = null;
let serviceWorkerRegistration = null;
let motionController = null;
let skipNextRouteTransition = false;
let activityLoadVersion = 0;
let collectionRefresh = null;
let journeyDetail = null;
let journeyRequest = null;
let journeyMutation = null;

async function refreshCollections() {
  if(collectionRefresh || !store.value.session || store.value.pathDraft || store.value.pathSaving) return;
  const generation=sessionGeneration,route={...store.value.route};
  const before=JSON.stringify(store.value.collectionData);
  const pending=loadCollectionData().then(async data=>{
    if(sessionGeneration!==generation || store.value.pathDraft || store.value.pathSaving) return;
    // Retain a previously loaded catalogue during a temporary provider/API error.
    const next=data.error&&store.value.collectionData?.available?{...store.value.collectionData,error:data.error,
      thematicPaths:data.thematicPaths ?? store.value.collectionData.thematicPaths,thematicPathsError:data.thematicPathsError}:data;
    if(before===JSON.stringify(next)) return;
    store.value.collectionData=next;
    if(sameRoute(store.value.route,route)&&['collections','collection','book'].includes(route.name)) await renderRoute(route,{mode:'refresh'});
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
  if(['collections','collection','book'].includes(store.value.route.name)) void refreshCollections();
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
  const controllerChange = () => {
    diagnostics.event('sw_controllerchange', { controlled: Boolean(navigator.serviceWorker?.controller) });
    connectServiceWorkerDiagnostics(diagnostics, serviceWorkerRegistration).catch(() => {});
  };
  navigator.serviceWorker?.addEventListener('controllerchange', controllerChange);
  setCoverDiagnosticHook(diagnostics);
  setDataDiagnosticHook(diagnostics);
  diagnosticDisposer = () => {
    disposeLifecycle();
    navigator.serviceWorker?.removeEventListener('controllerchange', controllerChange);
    navigator.serviceWorker?.controller?.postMessage({ type: 'SET_DIAGNOSTICS', enabled: false });
    setCoverDiagnosticHook(null);
    setDataDiagnosticHook(null);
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

function paint(html, { restore = false, restoreY: requestedRestoreY = null, preserveScroll = null, positionY = null, positionReason = 'route_position', lockScrollAnchor = false, reuseCovers = false, transition = false, renderMode = 'direct' } = {}) {
  const tracing = diagnostics.isActive();
  cancelScrollRestore();
  if (restore || Number.isFinite(positionY) || Number.isFinite(preserveScroll)) {
    scrollTrackingSuspended = true;
    motionController?.suspend();
  }
  const restoreRoute = restore ? { ...store.value.route } : null;
  const restoreY = restore ? (Number.isFinite(requestedRestoreY) ? requestedRestoreY : store.scrollFor(restoreRoute.name)) : null;
  const oldCoverCount = tracing ? app.querySelectorAll('.cover-image').length : 0;
  const previousProgress = progressSnapshot(app);
  const coverPool = reuseCovers ? collectCoverImages(app) : null;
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
    const openEditionDetails = currentMain.querySelector('.metadata-accordion[open] [data-cover-picker]');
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
  app.dataset.routeView = store.value.route.name;
  syncQueueControls();
  revealStartup(app);
  syncStatusSurface(document, { force: true });
  activateCovers(activationRoot);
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
    diagnostics.event('paint_complete', { route: store.value.route.name, render_mode: renderMode, replacement, transition, restore_requested: Boolean(restore), preserve_scroll: Number.isFinite(preserveScroll), old_cover_count: oldCoverCount, new_cover_count: newCoverCount, covers_reused: reusedCoverCount, covers_recreated: Math.max(0, newCoverCount - reusedCoverCount) });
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
  if (!store.value.session) { paint(authView(store.value.authMode), { renderMode: mode }); diagnostics.event('route_render_complete', { route: route.name, mode, render_generation: version }); return; }
  if(route.name==='collection') {
    const collection=buildCollections(store.value).find(c=>c.key===route.collectionKey);
    if(collection?.catalogue_type==='serialized_novel'&&collection.works.length===1) {
      router.navigate({name:'book',bookId:workRouteId(collection.works[0])},{replace:true});return;
    }
  }
  if (route.name === 'reading-session-choose') {
    try {
      await loadPendingStart(route.sessionId);
      if (!store.isCurrent(version)) return;
      paint(chrome(`<section class="reading-session-finish">${sessionBookPickerMarkup(store.value.books, { pending: true })}</section>`, 'home', { route: route.name, title: 'Choose book' }), { positionY: 0, renderMode: mode });
      attachSessionBookPicker(app, {
        select: async bookId => {
          const result = await controlTimeSession(route.sessionId, 'select', bookId);
          await loadSnapshot();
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
    paint(errorView(libraryLoadError, { retryLibrary: true }), { renderMode: mode });
    return;
  }
  if (!store.value.books.length && !['collections','collection','journey','book','recommendations'].includes(route.name) && !store.value.aiRecommendations.length) { paint(claimView(), { renderMode: mode }); diagnostics.event('route_render_complete', { route: route.name, mode, render_generation: version }); return; }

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
    const shelfBook = store.value.aiRecommendations.find(book => book.id === route.bookId);
    const seed = currentBook(route.bookId) || shelfBook || catalogueBook(store.value, route.bookId);
    const paintedLoading = seed && !detail && store.value.detail?.routeBookId !== route.bookId && mode === 'navigation';
    if (paintedLoading) paint(loadingBookView(seed), { transition, positionY: 0, positionReason: 'book_open_top', lockScrollAnchor: true, renderMode: mode });
    try {
      const loadStarted = performance.now();
      diagnostics.event('book_detail_load_start', { book_id: route.bookId });
      const nextDetail = detail || await loadBookDetail(route.bookId);
      diagnostics.event('book_detail_load_complete', { book_id: route.bookId, duration_ms: Math.round(performance.now() - loadStarted) });
      if (!store.isCurrent(version) || store.value.route.name !== 'book' || store.value.route.bookId !== route.bookId) { diagnostics.event('route_render_cancelled', { route: route.name, mode, render_generation: version, reason: 'stale_render' }); return; }
      if (!nextDetail.book) {
        store.value.detail = null;
        const catalogue = catalogueBook(store.value, route.bookId);
        paint(catalogue ? catalogueBookView(store.value, catalogue) : errorView('This book could not be found.'), {
          positionY: routeChanged ? 0 : null, preserveScroll: preservedY, transition: transition && !paintedLoading, renderMode: mode
        });
        return;
      }
      store.value.detail = nextDetail;
      store.value.route.returnTo = previousRoute;
      paint(bookDetailView(store.value), { preserveScroll: preservedY, positionY: !paintedLoading && routeChanged ? 0 : null, positionReason: 'book_open_top', lockScrollAnchor: !paintedLoading && routeChanged, reuseCovers: mode === 'refresh' || paintedLoading, transition: transition && !paintedLoading, renderMode: mode });
      diagnostics.event('route_render_complete', { route: route.name, mode, render_generation: version });
      if (!nextDetail.external) maybeEnrich(nextDetail, version);
    } catch (error) {
      diagnostics.event('book_detail_load_failed', { book_id: route.bookId, name: error?.name, message: error?.message });
      if (store.isCurrent(version)) paint(errorView(error.message || 'Could not load this book'), { renderMode: mode });
    }
    return;
  }

  store.value.detail = null;
  if (route.name === 'profile' && snapshotReadingRevision !== readingDataRevision) {
    try {
      if (dataLoad) await dataLoad;
      if (store.isCurrent(version) && snapshotReadingRevision !== readingDataRevision) await loadSnapshot();
    } catch (error) {
      diagnostics.event('profile_snapshot_deferred', { name: error?.name, message: error?.message });
    }
    if (!store.isCurrent(version)) return;
  }
  const options = mode === 'navigation'
    ? { restore: true, restoreY: routeRestoreY, transition, renderMode: mode }
    : mode === 'startup'
      ? { restore: 'startup', restoreY: routeRestoreY, renderMode: mode }
      : { preserveScroll: preservedY, reuseCovers: true, renderMode: mode };
  if (route.name === 'home') paint(homeView(store.value), options);
  else if (route.name === 'collections') paint(collectionsView(store.value), options);
  else if (route.name === 'collection') paint(collectionDetailView(store.value), {...options, restore: false, positionY: routeChanged ? 0 : null});
  else if (route.name === 'library' || route.name === 'wishlist') paint(libraryView(store.value, route.name), options);
  else if (route.name === 'recommendations') paint(recommendationsView(store.value), options);
  else {
    paint(profileView(store.value), options);
    if (store.value.profileTab === 'feed') void refreshActivity({ background: store.value.activityFeed.loaded });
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
  store.update({ upNext: queue });
  syncQueueControls();
  if (store.value.route.name !== 'home') return;
  const current = app.querySelector('#up-next-section > :last-child');
  const visible = items => JSON.stringify(items.slice(0, VISIBLE_UP_NEXT_COUNT), (key, value) =>
    key === 'queue_updated_at' ? undefined : value);
  if (!current || visible(previous) === visible(queue)) return;
  const template = document.createElement('template');
  template.innerHTML = upNextShelf(queue);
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
    if (store.value.session?.user?.id === user && queueGeneration === generation && readVersion === queueReadVersion) setUpNext(queue);
  } catch {
    diagnostics.event('queue_reconcile_failed');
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
  diagnostics.event('queue_mutation_start', { action, queue_count: previous.length });
  setUpNext(previewQueueEdit(previous, action, args, store.value.books));
  try {
    const queue = await editUpNext(action, args);
    if (!isCurrent()) return false;
    setUpNext(queue);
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

async function loadSnapshot() {
  if (!store.value.session) { diagnostics.event('snapshot_load_skipped', { reason: 'no_session' }); return; }
  if (dataLoad) { diagnostics.event('request_deduped', { request_key: 'app-library-snapshot' }); return dataLoad; }
  const started = performance.now();
  diagnostics.event('snapshot_load_start');
  const snapshotUser = store.value.session.user.id;
  const generation = sessionGeneration;
  const readingRevision = readingDataRevision;
  const snapshotQueueGeneration = queueGeneration;
  const snapshotDuringEdit = Boolean(queueEdit);
  const pending = refreshLibrary().then(snapshot => {
    if (generation !== sessionGeneration || store.value.session?.user?.id !== snapshotUser) return snapshot;
    const { upNext, ...library } = snapshot;
    store.update(library);
    snapshotReadingRevision = readingRevision;
    if (snapshotDuringEdit || queueEdit || snapshotQueueGeneration !== queueGeneration) {
      queueNeedsRead = true;
      void reconcileUpNext();
    } else if (upNext) {
      queueReadVersion += 1;
      setUpNext(upNext);
    }
    syncQueueControls();
    libraryLoaded = true;
    libraryLoadError = null;
    diagnostics.event('snapshot_load_complete', { duration_ms: Math.round(performance.now() - started), book_count: snapshot.books.length });
    return snapshot;
  }).catch(error => {
    if (generation === sessionGeneration && !libraryLoaded) libraryLoadError = error.message || 'Check your connection and retry.';
    diagnostics.event('snapshot_load_failed', { duration_ms: Math.round(performance.now() - started), name: error?.name, message: error?.message });
    throw error;
  }).finally(() => { if (dataLoad === pending) dataLoad = null; });
  dataLoad = pending;
  return pending;
}

async function refresh({ quiet = false, scope = 'library', bookId = null } = {}) {
  const routeAtStart = { ...store.value.route };
  const started = performance.now();
  diagnostics.event('refresh_start', { scope, book_id: bookId, route: routeAtStart.name });
  try {
    if (scope === 'book' && routeAtStart.name === 'book' && routeAtStart.bookId === bookId) {
      readingDataRevision += 1;
      const before = detailFingerprint(store.value.detail);
      clearRequestDedupe();
      const detail = await loadBookDetail(bookId);
      if (!sameRoute(store.value.route, routeAtStart)) { diagnostics.event('refresh_skipped', { reason: 'route_changed', scope }); return; }
      store.value.detail = detail;
      if (detail.book && !detail.external) store.value.books = store.value.books.map(book => book.id === bookId ? detail.book : book);
      if (before !== detailFingerprint(detail)) { diagnostics.event('snapshot_changed', { scope: 'book', book_id: bookId }); await renderRoute(routeAtStart, { mode: 'refresh', detail }); }
      else diagnostics.event('snapshot_unchanged', { scope: 'book', book_id: bookId });
    } else {
      const before = snapshotFingerprint({ ...store.value, upNext: [] });
      await loadSnapshot();
      if (!sameRoute(store.value.route, routeAtStart)) { diagnostics.event('refresh_skipped', { reason: 'route_changed', scope }); return; }
      if (before !== snapshotFingerprint({ ...store.value, upNext: [] })) { diagnostics.event('snapshot_changed', { scope: 'library' }); await renderRoute(routeAtStart, { mode: 'refresh' }); }
      else {
        diagnostics.event('snapshot_unchanged', { scope: 'library' });
        if (routeAtStart.name === 'profile') void refreshActivity({ background: true });
      }
    }
    diagnostics.event('refresh_complete', { scope, duration_ms: Math.round(performance.now() - started) });
    if (!quiet) toast('Library refreshed.');
  } catch (error) { diagnostics.event('refresh_failed', { scope, duration_ms: Math.round(performance.now() - started), name: error?.name, message: error?.message }); toast(error.message || 'Could not refresh library', true); }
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
    if(outcome.path) void readThematicPaths().then(async thematicPaths => {
      if(sessionGeneration!==generation || !thematicPaths || !store.value.collectionData) return;
      store.value.collectionData.thematicPaths=thematicPaths;
      if(store.value.route.name==='home') await renderRoute(store.value.route,{mode:'refresh'});
    }).catch(()=>{});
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
  button.disabled = true;
  try {
    const recommendationId = detail.recommendation?.recommendation_id;
    let bookId = detail.book.id;
    if (recommendationId) await rpc('recommendation_add_to_wishlist', { p_recommendation_id: recommendationId });
    else bookId = (await addThematicBookToWishlist(detail.book)).book_id;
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
      store.value.profile = { ...store.value.profile, ...saved };
      closeModal();
      paint(profileView(store.value), { preserveScroll: window.scrollY, reuseCovers: true });
      await refresh({ quiet: true });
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
      await loadSnapshot();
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
      await loadSnapshot();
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
    const userId=store.value.session?.user?.id;
    store.value.collectionsLoading=true;
    await renderRoute({...store.value.route},{mode:'refresh'});
    const data=await loadCollectionData();
    if(store.value.session?.user?.id!==userId) return;
    store.value.collectionData=data;store.value.collectionsLoading=false;
    await renderRoute({...store.value.route},{mode:'refresh'});return;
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
      const data=await loadCollectionData();
      if(store.value.session?.user?.id!==userId) return;
      store.value.collectionData=data;store.value.pathDraft=null;
    } catch(error) { if(store.value.session?.user?.id===userId) store.value.pathError=error.message || 'Could not save reading path.'; }
    finally {store.value.pathSaving=false;if(store.value.route.name==='collection'&&store.value.route.collectionKey===draft.collectionKey&&store.value.session?.user?.id===userId) paint(collectionDetailView(store.value),{preserveScroll:window.scrollY});}
    return;
  }
  if (handleFeedDisclosure(target)) return;
  const feedFilter = target.closest('[data-feed-filter]');
  if (feedFilter) { await refreshActivity({ filter: feedFilter.dataset.feedFilter }); return; }
  if (target.closest('[data-feed-more]')) { await refreshActivity({ more: true }); return; }
  if (target.closest('[data-feed-retry]')) { await refreshActivity(); return; }
  const identityButton = target.closest('[data-identity-edit],[data-library-name-edit]');
  if (identityButton) {
    editProfileIdentity(identityButton, store.value.profile, store.value.session?.user?.user_metadata, async values => {
      const saved = await updateReaderProfile(values);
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
      closeModal(); await loadSnapshot();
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
  if (target.closest('[data-nfc-skip]')) {
    const button = target.closest('[data-nfc-skip]'); button.disabled = true;
    try {
      const form = button.closest('.reading-session-finish')?.querySelector('#nfc-finish-form');
      await setTimeSessionKind(button.dataset.nfcSkip, form?.elements.kind?.value || 'reading');
      const result = await finishTimeSession(button.dataset.nfcSkip, null, true);
      router.navigate({ name: 'book', bookId: result.book_id }, { replace: true });
    } catch (error) { button.disabled = false; toast(error.message || 'Could not skip page entry.', true); }
    return;
  }
  if (target.closest('[data-avatar-menu]')) { openAvatarMenu(); return; }
  const profileTab = target.closest('[data-profile-tab]');
  if (profileTab) {
    store.value.profileTab = profileTab.dataset.profileTab;
    paint(profileView(store.value), { preserveScroll: window.scrollY, reuseCovers: true });
    app.querySelector(`[data-profile-tab="${store.value.profileTab}"]`)?.focus();
    if (store.value.profileTab === 'feed') void refreshActivity({ background: store.value.activityFeed.loaded });
    return;
  }
  const retryLibrary = target.closest('[data-retry-library]');
  if (retryLibrary) {
    const generation = sessionGeneration;
    retryLibrary.disabled = true;
    try {
      await loadSnapshot();
      if (generation === sessionGeneration) await renderRoute(parseRoute(), { mode: 'refresh' });
    } catch {
      if (generation === sessionGeneration) paint(errorView(libraryLoadError, { retryLibrary: true }));
    }
    return;
  }
  if (target.closest('[data-signout]')) { supabase.auth.signOut(); return; }
  if (target.closest('[data-add-book]')) { openAddBook(); return; }
  if (target.closest('[data-library-accuracy]')) { void isbnTool('accuracy'); return; }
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
    await uploadProfileAvatar(file);
    await refresh({ quiet: true });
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
    const form = event.target; const button = form.querySelector('[type="submit"]'); button.disabled = true;
    try {
      const page = Number(form.elements.page.value);
      if (!form.elements.page.value || !Number.isInteger(page) || page < 0) throw new Error('Enter a non-negative current page.');
      await setTimeSessionKind(form.dataset.sessionId, form.elements.kind.value);
      const result = await finishTimeSession(form.dataset.sessionId, page);
      await loadSnapshot();
      router.navigate({ name: 'book', bookId: result.book_id }, { replace: true });
    } catch (error) { form.querySelector('[data-nfc-error]').textContent = error.message || 'Could not save page.'; button.disabled = false; }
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

function toggleSynopsis(button) {
  const text = button.closest('p').querySelector('.synopsis-text');
  const expanded = button.dataset.expanded === '1';
  text.textContent = expanded ? button.dataset.short : button.dataset.full;
  button.textContent = expanded ? 'Read more' : 'Show less';
  button.dataset.expanded = expanded ? '0' : '1';
}

function appearanceEditorMarkup(draft, theme, section = 'preset') {
  const active = theme;
  const overrides = draft.appearanceOverrides[active] || {};
  const values = effectiveAppearance(draft, active);
  const inherited = key => !(key in overrides);
  const sections = [['preset', 'Preset'], ['typography', 'Typography'], ['colours', 'Colours'], ['geometry', 'Geometry & density'], ['navigation', 'Navigation'], ['labels', 'Labels & titles']];
  const format = (key, value) => ['baseSize','headingAdjust','cardRadius','controlRadius','borderWidth','navHeight','navIconSize','navLabelSize'].includes(key) ? `${value}px` : ['lineHeight','letterSpacing','density'].includes(key) ? Number(value).toFixed(2) : value;
  const number = (key, label, min, max, step = 1) => `<label class="appearance-field">${label}<output data-pref-output="${key}">${format(key, values[key])}${inherited(key) ? ' · Default' : ''}</output><input type="range" data-pref="${key}" min="${min}" max="${max}" step="${step}" value="${values[key]}"></label>`;
  const colour = (key, label) => `<label class="appearance-field">${label}<output data-pref-output="${key}">${values[key]}${inherited(key) ? ' · Default' : ''}</output><span class="appearance-colour"><input type="color" data-pref="${key}" value="${values[key]}"><input class="input" data-pref="${key}" value="${values[key]}" aria-label="${label} hex value${inherited(key) ? ', canonical default' : ''}" maxlength="7"></span></label>`;
  const copyGroups = { nav:['nav.home','nav.library','nav.wishlist','nav.profile'], home:['home.currentlyReading','home.upNext','home.recommended','home.manage','home.seeMore','home.updateProgress','home.openBook'], library:['library.title','library.wishlist'], profile:['profile.title','profile.stats','profile.tasteProfile','profile.history','profile.readingRecord','profile.strongSignals','profile.frictionSignals','profile.completedReads'], book:['book.back','book.synopsis','book.librarianNote','book.yourReview','book.whyRecommended','book.progress'] };
  let body = '';
  if (section === 'preset') body = `<div class="theme-selector" role="radiogroup" aria-label="Appearance preset">${[['reading-room','Reading Room'],['terminal','Terminal']].map(([id,label]) => `<button class="theme-option ${id === active ? 'active' : ''}" data-editor-theme="${id}" role="radio" aria-checked="${id === active}">${label}${Object.keys(draft.appearanceOverrides[id] || {}).length ? ' · Modified' : ''}</button>`).join('')}</div><p class="appearance-help">Customisations are saved separately for each canonical preset.</p>`;
  if (section === 'typography') body = `<label class="appearance-field">Font<select class="input" data-pref="font"><option value="">Use theme default</option>${FONT_OPTIONS.map(([id,label]) => `<option value="${id}" ${overrides.font === id ? 'selected' : ''}>${label}</option>`).join('')}</select></label>${number('baseSize','Base text size',12,20)}${number('headingAdjust','Heading size',-8,8,1)}${number('lineHeight','Line height',1.2,1.8,.05)}${number('letterSpacing','Letter spacing',-.04,.12,.01)}<label class="appearance-field">Text weight<select class="input" data-pref="fontWeight"><option value="">Use theme default</option>${['400','500','600','700'].map(weight => `<option value="${weight}" ${overrides.fontWeight === weight ? 'selected' : ''}>${weight}</option>`).join('')}</select></label>`;
  if (section === 'colours') body = [['bg','Page background'],['surface','Surface / card'],['surfaceAlt','Secondary surface'],['text','Primary text'],['muted','Muted text'],['border','Border / divider'],['accent','Accent'],['activeBg','Active background'],['activeText','Active text']].map(([key,label]) => colour(key,label)).join('') + `<p class="appearance-warning" data-contrast-warning hidden>Some chosen foreground/background colours may have low contrast.</p>`;
  if (section === 'geometry') body = `${number('cardRadius','Card / panel radius',0,20)}${number('controlRadius','Control radius',0,16)}${number('borderWidth','Border width',0,3)}${number('density','Density / spacing',.85,1.2,.05)}`;
  if (section === 'navigation') body = `${number('navHeight','Navigation height',44,76)}${number('navIconSize','Navigation icon size',14,26)}${number('navLabelSize','Navigation label size',8,16)}<label class="appearance-check"><input type="checkbox" data-pref="showNavLabels" ${values.showNavLabels === false ? '' : 'checked'}> Show navigation labels</label>`;
  if (section === 'labels') body = Object.entries(copyGroups).map(([group, keys]) => `<section class="copy-group"><div><h3>${group === 'nav' ? 'Navigation' : group === 'book' ? 'Book Detail' : group[0].toUpperCase() + group.slice(1)}</h3><button class="text-action" data-copy-reset-section="${group}" type="button">Reset group</button></div>${keys.map(key => `<label class="appearance-field">${UI_COPY[key]}<input class="input" data-copy-key="${key}" value="${escapeHtml(draft.copyOverrides[key] || '')}" placeholder="Default: ${UI_COPY[key]}" maxlength="60"></label>`).join('')}</section>`).join('');
  return `<div class="appearance-editor" role="dialog" aria-modal="true" aria-labelledby="appearance-editor-title"><header class="appearance-editor-head"><div><p class="eyebrow">Appearance</p><h2 id="appearance-editor-title">Customise interface</h2></div><button class="icon-btn" data-appearance-close aria-label="Close appearance editor">×</button></header><div class="appearance-tabs" role="tablist">${sections.map(([id,label]) => `<button data-appearance-section="${id}" role="tab" aria-selected="${id === section}">${label}</button>`).join('')}</div><div class="appearance-editor-body">${body}</div><footer class="appearance-editor-actions"><button class="btn" data-appearance-reset-section ${section === 'preset' ? 'disabled' : ''}>Reset section</button><button class="btn btn-danger" data-appearance-reset-theme>Reset theme</button><span class="appearance-dirty" data-appearance-dirty></span><button class="btn" data-appearance-revert>Revert</button><button class="btn btn-primary" data-appearance-save>Save</button></footer></div>`;
}

function openAppearanceEditor() {
  let saved = normalisePreferences(preferences); let draft = normalisePreferences(preferences); let theme = savedTheme(); let section = 'preset';
  const root = showModal(appearanceEditorMarkup(draft, theme, section), 'appearance-backdrop');
  const modal = root.querySelector('.modal');
  const dirty = () => !preferenceStatesEqual(draft, saved);
  const syncDirty = () => { const slot = root.querySelector('[data-appearance-dirty]'); if (slot) slot.textContent = dirty() ? 'Unsaved changes' : ''; };
  const repaint = () => { root.querySelector('.modal').innerHTML = appearanceEditorMarkup(draft, theme, section); syncDirty(); };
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
    if (target.matches('[data-appearance-close]')) { if (dirty() && !confirm('Discard unsaved appearance changes?')) return; draft = normalisePreferences(saved); theme = draft.selectedTheme; applyTheme(theme); previewAppearance(); closeModal(); return; }
    if (target.dataset.appearanceSection) { section = target.dataset.appearanceSection; repaint(); return; }
    if (target.dataset.editorTheme) { theme = target.dataset.editorTheme; draft.selectedTheme = theme; applyTheme(theme); previewAppearance(); repaint(); return; }
    if (target.matches('[data-appearance-revert]')) { draft = normalisePreferences(saved); theme = draft.selectedTheme; applyTheme(theme); previewAppearance(); repaint(); return; }
    if (target.matches('[data-appearance-reset-section]')) { if (section === 'labels') { draft.copyOverrides = {}; previewCopy(); } else { draft = sectionReset(draft, theme, section); previewAppearance(); } repaint(); return; }
    if (target.matches('[data-appearance-reset-theme]')) { if (!confirm('Reset this theme to its canonical appearance?')) return; draft = themeReset(draft, theme); previewAppearance(); repaint(); return; }
    if (target.dataset.copyResetSection) { draft = copySectionReset(draft, target.dataset.copyResetSection); previewCopy(); repaint(); return; }
    if (target.matches('[data-appearance-save]')) { try { draft.selectedTheme = theme; const committed = normalisePreferences(await saveRemotePreferences(supabase, store.value.session.user.id, draft)); preferences = committed; saved = normalisePreferences(committed); draft = normalisePreferences(committed); cachePreferences(committed); previewAppearance(); toast('Appearance saved.'); repaint(); } catch (error) { toast(error.message || 'Could not save appearance.', true); } }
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
  wrapper.innerHTML = `<aside class="sidebar-panel" aria-label="Reading Room menu"><div class="sidebar-head"><h2>Reading Room</h2><button class="icon-btn" data-side-close aria-label="Close menu">${closeIcon}</button></div>${themeSelectorMarkup(savedTheme())}<section class="sidebar-section"><button class="btn btn-primary btn-full" data-open-appearance>Customise appearance</button></section><section class="sidebar-section"><h3>Library tools</h3><div class="sidebar-actions"><button class="btn" data-side-add>Add book</button><button class="btn btn-primary" data-side-scan>Scan ISBN</button><button class="btn" data-side-refresh>Refresh library data</button></div></section><details class="sidebar-section nfc-menu-section"><summary>NFC Bookmark</summary><p>Record reading time with your bookmark.</p><button class="btn btn-full" data-side-nfc>Configure bookmark</button></details>${diagnosticsMenuMarkup(diagnostics)}<section class="sidebar-section"><div class="sidebar-actions"><button class="btn btn-danger" data-side-logout>Log out</button></div></section></aside>`;
  document.body.append(wrapper);
  if (diagnostics.isEnabled()) diagnostics.listSessions().then(sessions => {
    const slot = wrapper.querySelector('[data-diag-history]');
    if (slot) slot.innerHTML = diagnosticHistoryMarkup(sessions, diagnostics.snapshot().id);
  }).catch(() => {});
  wrapper.addEventListener('click', async event => {
    if (event.target === wrapper || event.target.closest('[data-side-close]')) wrapper.remove();
    else if (event.target.closest('[data-theme-choice]')) {
      const nextTheme = applyTheme(event.target.closest('[data-theme-choice]').dataset.themeChoice); preferences.selectedTheme = nextTheme; cachePreferences(preferences); applyPreferences(preferences, nextTheme);
      wrapper.querySelectorAll('[data-theme-choice]').forEach(option => {
        const selected = option.dataset.themeChoice === savedTheme();
        option.classList.toggle('active', selected);
        option.setAttribute('aria-checked', String(selected));
      });
    }
    else if (event.target.closest('[data-open-appearance]')) { wrapper.remove(); openAppearanceEditor(); }
    else if (event.target.closest('[data-side-add]')) { wrapper.remove(); openAddBook(); }
    else if (event.target.closest('[data-side-scan]')) { wrapper.remove(); void isbnTool('scan'); }
    else if (event.target.closest('[data-side-refresh]')) { wrapper.remove(); refresh(); }
    else if (event.target.closest('[data-side-nfc]')) { wrapper.remove(); await openNfcBookmarks(store.value.books); }
    else if (event.target.closest('[data-side-logout]')) supabase.auth.signOut();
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
  scope: event.detail?.scope || (store.value.route.name === 'book' ? 'book' : 'library'),
  bookId: event.detail?.bookId || (store.value.route.name === 'book' ? store.value.route.bookId : null)
}));

let nfcStartingUp = true;
const checkNfcLifecycle = createNfcLifecycleCheck({
  load: () => loadNfcDestination(parseRoute().name === 'home'),
  allowed: () => Boolean(store.value.session) && document.visibilityState !== 'hidden'
    && ['home','reading-session-active','reading-session-choose'].includes(parseRoute().name),
  identity: () => store.value.session?.user?.id,
  navigate: target => {
    if (sameRoute(parseRoute(), target)) return;
    diagnostics.event('nfc_session_redirect', { session_id: target.sessionId, source: nfcStartingUp ? 'startup' : 'resume' });
    if (nfcStartingUp) history.replaceState(null, '', routeHash(target));
    else router.navigate(target, { replace: true });
  },
  onError: error => diagnostics.event('nfc_session_redirect_failed', { name: error?.name, message: error?.message })
});
async function redirectPendingNfcOnStartup() { await checkNfcLifecycle({ force: true }); nfcStartingUp = false; }
async function redirectPendingNfcOnResume() { await checkNfcLifecycle(); }

async function init() {
  diagnostics.event('app_init_start');
  router = createRouter((route, context) => renderRoute(route, {
    mode: context.source === 'start' ? 'startup' : context.source === 'same-route' ? 'noop' : 'navigation',
    restoreY: context.restoreY
  }), diagnostics);
  diagnostics.event('auth_get_session_start');
  const { data: { session } } = await supabase.auth.getSession();
  diagnostics.event('auth_get_session_complete', { has_session: Boolean(session) });
  store.value.session = session;
  if (diagnostics.isEnabled()) await diagnostics.setUserId(session?.user?.id);
  if (session) {
    diagnostics.event('auth_bootstrap_started', { same_user: true });
    try {
      const remotePreferences = await loadRemotePreferences(supabase, session.user.id);
      if (remotePreferences) { preferences = remotePreferences; applyTheme(preferences.selectedTheme, { persist: true }); applyPreferences(preferences, preferences.selectedTheme); cachePreferences(preferences); }
    } catch (error) { console.info('[Reading Room] preference sync deferred:', error?.message || error); }
    // Settle the one automatic recovery before exposing a manual Retry button.
    for (let attempt = 0; attempt < 2; attempt += 1) {
      try { await loadSnapshot(); break; }
      catch { /* loadSnapshot retains the error for the startup route. */ }
    }
    diagnostics.event('auth_bootstrap_complete', { has_library: libraryLoaded });
  } else diagnostics.event('auth_bootstrap_skipped', { reason: 'no_session' });
  await redirectPendingNfcOnStartup();
  router.start();
  supabase.auth.onAuthStateChange((authEvent, nextSession) => {
    // Supabase holds its auth lock while notifying listeners.
    window.setTimeout(() => void handleAuthStateChange(authEvent, nextSession), 0);
  });
  async function handleAuthStateChange(authEvent, nextSession) {
    const previousUserId = store.value.session?.user?.id || null;
    const nextUserId = nextSession?.user?.id || null;
    diagnostics.event('auth_state_change', { event_name: authEvent, previous_user_equals_new: previousUserId === nextUserId, had_user: Boolean(previousUserId), has_user: Boolean(nextUserId) });
    // Startup already handled this session, including its bounded recovery.
    if (authEvent === 'INITIAL_SESSION' && previousUserId === nextUserId) return;
    if (nextUserId && previousUserId === nextUserId && libraryLoadError && !libraryLoaded) {
      store.value.session = nextSession;
      return;
    }
    const enteringSession = !store.value.session && Boolean(nextSession);
    store.value.session = nextSession;
    if (previousUserId !== nextUserId) {
      sessionGeneration += 1;
      dataLoad = null;
      collectionRefresh = null;
      journeyRequest = journeyMutation = journeyDetail = null;
      clearRequestDedupe();
      clearInflightRequests();
      store.beginRender();
      closeModal();
      queueManager = queueEdit = null;
      queueGeneration += 1;
      queueNeedsRead = false;
      disposeSessionDisplay?.(); disposeSessionDisplay = null;
      libraryLoaded = false;
      libraryLoadError = null;
      readingDataRevision = snapshotReadingRevision = 0;
      sessionBootstrapUser = null;
      activityLoadVersion += 1;
      store.update({ collectionData: null, pathDraft: null, pathError: null, pathSaving: false, collectionQuery: '', showAuthorCollections: false, collectionAddingKey: null, collectionAddError: null, books: [], recommendations: [], aiRecommendations: [], upNext: [], chapters: [], profile: null, tasteProfile: [], readingHistory: [], readingRecords: null, readingTimeSessions: null, detail: null, profileTab: 'feed', activityFeed: { events: [], loading: false, loaded: false, filter: 'all', cursor: null, hasMore: false, error: null } });
      if (previousUserId && nextSession) paint(chrome('<p role="status">Loading your library…</p>', 'home'));
    }
    const generation = sessionGeneration;
    if (diagnostics.isEnabled()) await diagnostics.setUserId(nextUserId);
    if (generation !== sessionGeneration) return;
    if (!nextSession) {
      paint(authView(store.value.authMode));
      return;
    }
    if (previousUserId !== nextUserId || !libraryLoaded) {
      if (sessionBootstrapUser === nextUserId) { diagnostics.event('auth_bootstrap_skipped', { reason: 'already_in_progress' }); return; }
      sessionBootstrapUser = nextUserId;
      diagnostics.event('auth_bootstrap_started', { entering_session: enteringSession, same_user: previousUserId === nextUserId });
      try {
        try {
          const remotePreferences = await loadRemotePreferences(supabase, nextUserId);
          if (generation !== sessionGeneration) return;
          if (remotePreferences) { preferences = remotePreferences; applyTheme(preferences.selectedTheme, { persist: true }); applyPreferences(preferences, preferences.selectedTheme); cachePreferences(preferences); }
        } catch (error) { console.info('[Reading Room] preference sync deferred:', error?.message || error); }
        if (generation !== sessionGeneration) return;
        await loadSnapshot();
        if (generation !== sessionGeneration) return;
        await checkNfcLifecycle({ force: true });
        if (generation !== sessionGeneration) return;
        await renderRoute({ ...parseRoute() }, { mode: enteringSession ? 'startup' : 'refresh' });
        diagnostics.event('auth_bootstrap_complete', { entering_session: enteringSession });
      } catch (error) { if (generation === sessionGeneration) { diagnostics.event('auth_bootstrap_failed', { name: error?.name, message: error?.message }); paint(errorView(libraryLoadError || error.message, { retryLibrary: !libraryLoaded })); } }
      finally { if (generation === sessionGeneration) sessionBootstrapUser = null; }
    }
  }
  if ('serviceWorker' in navigator) navigator.serviceWorker.register('./sw.js').then(registration => {
    serviceWorkerRegistration = registration;
    connectServiceWorkerDiagnostics(diagnostics, registration).catch(() => {});
  }).catch(error => console.info('[Reading Room] service worker unavailable:', error?.message || error));
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') {
      void redirectPendingNfcOnResume();
      if (store.value.route.name === 'profile') void refresh({ quiet: true });
      else if(['collections','collection','book'].includes(store.value.route.name)) void refreshCollections();
      else if(store.value.route.name==='journey') void refreshJourney();
    }
  });
  window.addEventListener('focus', () => { void redirectPendingNfcOnResume(); });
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
