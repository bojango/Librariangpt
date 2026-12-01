import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createStartupReveal, installMotionController } from '../../src/ui/motion.js';

test('startup reveal is consumed once, caps major groups and does not wait for animations', async () => {
  const options = []; let removed = 0, completed = 0, appended = 0;
  const classes = new Set(['booting']);
  let settle;
  const splash = { remove: () => removed++, setAttribute() {}, animate: (_, config) => { options.push(config); return { finished: new Promise(resolve => { settle = resolve; }) }; } };
  const groups = Array.from({ length: 100 }, () => ({ getBoundingClientRect: () => ({ top: 20 }), animate: (_, config) => options.push(config) }));
  const root = { dataset: { routeView: 'home' }, querySelector: () => ({ children: groups }) };
  const reveal = createStartupReveal(splash, { win: { innerHeight: 844, matchMedia: () => ({ matches: false }) }, doc: { body: { append: () => appended++ }, documentElement: { classList: { remove: name => classes.delete(name) } } }, onComplete: () => completed++ });
  assert.equal(reveal(root), undefined);
  reveal(root);
  assert.equal(options.length, 5); assert.equal(appended, 1); assert.equal(removed, 0);
  assert.ok(options.every(option => option.duration + (option.delay || 0) <= 300));
  settle(); await Promise.resolve();
  assert.equal(removed, 1); assert.equal(completed, 1); assert.equal(classes.has('booting'), false);
});

test('reduced motion removes the startup screen synchronously without animation', () => {
  let removed = 0;
  const reveal = createStartupReveal({ remove: () => removed++, animate: () => assert.fail('unexpected motion') }, { win: { matchMedia: () => ({ matches: true }) }, doc: { documentElement: { classList: { remove() {} } } } });
  reveal({}); reveal({}); assert.equal(removed, 1);
});

function target(properties = {}) {
  const events = new EventTarget();
  return Object.assign(properties, { addEventListener: events.addEventListener.bind(events), removeEventListener: events.removeEventListener.bind(events), dispatchEvent(event) { Object.defineProperty(event, 'target', { value: properties, configurable: true }); return events.dispatchEvent(event); } });
}

function classList() {
  const values = new Set();
  return { add: value => values.add(value), remove: value => values.delete(value), contains: value => values.has(value), toggle: (value, force) => { if (force === undefined ? !values.has(value) : force) values.add(value); else values.delete(value); } };
}

function createHarness({ reduced = false, standalone = false } = {}) {
  let nextFrame = 1;
  const frames = new Map();
  const navClasses = classList();
  const mainClasses = classList();
  const navStyle = new Map();
  const nav = { classList: navClasses, style: { setProperty: (name, value) => navStyle.set(name, value) } };
  const main = target({ classList: mainClasses, style: { setProperty() {}, removeProperty() {} }, getBoundingClientRect: () => ({ width: 390 }) });
  const win = target({ scrollY: 0, innerHeight: 800, navigator: { standalone }, matchMedia: query => ({ matches: query.includes('reduced-motion') ? reduced : standalone }), requestAnimationFrame(callback) { const id = nextFrame++; frames.set(id, callback); return id; }, cancelAnimationFrame(id) { frames.delete(id); } });
  const doc = target({ documentElement: { scrollHeight: 2000 }, querySelector: selector => ({ '.bottom-nav': nav, main, '#app main': main }[selector] || null) });
  const runFrames = () => { for (const [id, callback] of [...frames]) { frames.delete(id); callback(); } };
  return { win, doc, navClasses, main, mainClasses, navStyle, runFrames };
}

function touchEvent(type, touches) {
  const event = new Event(type, { cancelable: true });
  Object.defineProperty(event, 'touches', { value: touches });
  return event;
}

test('programmatic scroll is ignored while restoration is suspended, while deliberate scrolling controls the nav', () => {
  const harness = createHarness();
  const controller = installMotionController({ getRoute: () => ({ name: 'home' }), goBack() {}, ...harness });
  controller.suspend();
  harness.win.scrollY = 600;
  harness.win.dispatchEvent(new Event('scroll'));
  harness.runFrames();
  assert.equal(harness.navClasses.contains('compact'), false);
  controller.resume();
  harness.win.scrollY = 660;
  harness.win.dispatchEvent(new Event('scroll'));
  harness.runFrames();
  assert.equal(harness.navClasses.contains('compact'), true);
  harness.win.scrollY = 642;
  harness.win.dispatchEvent(new Event('scroll'));
  harness.runFrames();
  assert.equal(harness.navClasses.contains('compact'), false);
  controller.destroy();
});

test('tab navigation can explicitly expand the nav and reset its scroll baseline', () => {
  const harness = createHarness();
  const controller = installMotionController({ getRoute: () => ({ name: 'home' }), goBack() {}, ...harness });
  harness.navClasses.add('compact');
  harness.win.scrollY = 421;
  controller.suspend({ expand: true });
  assert.equal(harness.navClasses.contains('compact'), false);
  controller.resume();
  harness.win.scrollY = 440;
  harness.win.dispatchEvent(new Event('scroll'));
  harness.runFrames();
  assert.equal(harness.navClasses.contains('compact'), false);
  controller.destroy();
});

test('the shared nav indicator maps routes to deterministic indexes without geometry measurement', () => {
  const harness = createHarness();
  const controller = installMotionController({ getRoute: () => ({ name: 'home' }), goBack() {}, ...harness });
  for (const [route, index] of Object.entries({ home: 0, library: 1, wishlist: 2, profile: 3 })) {
    controller.setNavRoute(route);
    assert.equal(harness.navStyle.get('--nav-index'), String(index));
  }
  controller.setNavRoute('library', { animate: true });
  controller.resume();
  assert.equal(harness.navClasses.contains('indicator-instant'), false);
  assert.equal(harness.navStyle.get('--nav-index'), '1');
  controller.destroy();
  const reducedHarness = createHarness({ reduced: true });
  const reducedController = installMotionController({ getRoute: () => ({ name: 'home' }), goBack() {}, ...reducedHarness });
  reducedController.setNavRoute('library');
  assert.equal(reducedHarness.navClasses.contains('indicator-instant'), true);
  reducedController.destroy();
});

test('elastic overscroll does not alter compact navigation, while a real upward scroll from bottom expands it', () => {
  const harness = createHarness();
  const controller = installMotionController({ getRoute: () => ({ name: 'home' }), goBack() {}, ...harness });
  harness.navClasses.add('compact');
  harness.win.scrollY = 1200;
  controller.resume();
  harness.win.scrollY = 1240;
  harness.win.dispatchEvent(new Event('scroll'));
  harness.runFrames();
  assert.equal(harness.navClasses.contains('compact'), true);
  harness.win.scrollY = 1200;
  harness.win.dispatchEvent(new Event('scroll'));
  harness.runFrames();
  assert.equal(harness.navClasses.contains('compact'), true);
  harness.win.scrollY = 1181;
  harness.win.dispatchEvent(new Event('scroll'));
  harness.runFrames();
  assert.equal(harness.navClasses.contains('compact'), false);

  harness.navClasses.add('compact');
  harness.win.scrollY = -18;
  harness.win.dispatchEvent(new Event('scroll'));
  harness.runFrames();
  assert.equal(harness.navClasses.contains('compact'), true);
  controller.destroy();
});

test('standalone book swipe waits for settling before back navigation and cancellation stays put', () => {
  const harness = createHarness({ standalone: true });
  let backCalls = 0;
  const controller = installMotionController({ getRoute: () => ({ name: 'book' }), goBack: () => { backCalls += 1; }, ...harness });
  harness.doc.dispatchEvent(touchEvent('touchstart', [{ clientX: 10, clientY: 100 }]));
  harness.doc.dispatchEvent(touchEvent('touchmove', [{ clientX: 72, clientY: 105 }]));
  harness.doc.dispatchEvent(touchEvent('touchend', []));
  assert.equal(backCalls, 0);
  assert.equal(harness.mainClasses.contains('swipe-settling'), true);
  const completed = new Event('transitionend');
  Object.defineProperty(completed, 'propertyName', { value: 'transform' });
  harness.main.dispatchEvent(completed);
  assert.equal(backCalls, 1);
  harness.doc.dispatchEvent(touchEvent('touchstart', [{ clientX: 10, clientY: 100 }]));
  harness.doc.dispatchEvent(touchEvent('touchmove', [{ clientX: 35, clientY: 104 }]));
  harness.doc.dispatchEvent(touchEvent('touchend', []));
  harness.main.dispatchEvent(completed);
  assert.equal(backCalls, 1);
  controller.destroy();
});

test('book detail hydration does not replay a route entrance', async () => {
  const app = await readFile(new URL('../../src/app.js', import.meta.url), 'utf8');
  assert.doesNotMatch(app, /markRouteExit|route-leave-overlay|detailResolve/);
  assert.match(app, /transition: transition && !painted/);
  assert.match(app, /lockScrollAnchor: !painted && routeChanged/);
  assert.match(app, /route-scroll-lock/);
});

test('missing transitionend falls back once, ignores unrelated transitions and cleans gesture state', async () => {
  const h=createHarness({standalone:true});let calls=0;
  const c=installMotionController({getRoute:()=>({name:'book'}),goBack:()=>calls++,...h});
  h.doc.dispatchEvent(touchEvent('touchstart',[{clientX:10,clientY:100}]));
  h.doc.dispatchEvent(touchEvent('touchmove',[{clientX:80,clientY:102}]));
  h.doc.dispatchEvent(touchEvent('touchend',[]));
  const unrelated=new Event('transitionend');Object.defineProperty(unrelated,'propertyName',{value:'opacity'});h.main.dispatchEvent(unrelated);
  await new Promise(resolve=>setTimeout(resolve,380));
  assert.equal(calls,1);assert.equal(h.mainClasses.contains('swipe-settling'),false);c.destroy();
});

test('navigation, cancellation, multi-touch and destruction cancel stale swipe callbacks', async () => {
  for(const interruption of ['suspend','hashchange','touchcancel','transitioncancel','multi','destroy']) {
    const h=createHarness({standalone:true});let calls=0;
    const c=installMotionController({getRoute:()=>({name:'book'}),goBack:()=>calls++,...h});
    h.doc.dispatchEvent(touchEvent('touchstart',[{clientX:10,clientY:100}]));
    h.doc.dispatchEvent(touchEvent('touchmove',[{clientX:80,clientY:102}]));
    if(interruption==='multi')h.doc.dispatchEvent(touchEvent('touchmove',[{clientX:80,clientY:102},{clientX:90,clientY:102}]));
    else { h.doc.dispatchEvent(touchEvent('touchend',[]));
      if(interruption==='suspend')c.suspend();else if(interruption==='destroy')c.destroy();else (interruption==='hashchange'?h.win:interruption==='transitioncancel'?h.main:h.doc).dispatchEvent(new Event(interruption)); }
    assert.equal(h.mainClasses.contains('swipe-tracking'),false);assert.equal(h.mainClasses.contains('swipe-settling'),false);
    await new Promise(resolve=>setTimeout(resolve,360));assert.equal(calls,0);c.destroy();
  }
});
