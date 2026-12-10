export function attachReadingActivityCarousel(section, initialIndex = 0, selectPeriod) {
  const track = section?.querySelector('.reading-activity-track');
  if (!track) return;
  const dots = [...section.querySelectorAll('.reading-activity-dots button')];
  const cards = [...track.children];
  const trigger = section.querySelector('#reading-activity-period');
  const menu = section.querySelector('#reading-activity-period-options');
  const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)');
  const index = () => Math.min(dots.length - 1, Math.max(0, Math.round(track.scrollLeft / track.clientWidth) || 0));
  let shown = null;
  function closeDetail() {
    if (!shown) return;
    shown.removeAttribute('aria-pressed');
    shown.closest('article').querySelector('.reading-activity-detail').hidden = true;
    shown = null;
  }
  function indicate(current) {
    if (shown && !cards[current].contains(shown)) closeDetail();
    dots.forEach((dot, i) => {
      if (i === current) dot.setAttribute('aria-current', 'true');
      else dot.removeAttribute('aria-current');
      if (i !== current && cards[i].contains(document.activeElement)) track.focus({ preventScroll: true });
      cards[i].inert = i !== current;
    });
  }
  const goTo = (target, smooth = true) => {
    const next = Math.min(dots.length - 1, Math.max(0, target));
    track.scrollTo({ left: track.clientWidth * next, behavior: smooth && !reducedMotion.matches ? 'smooth' : 'auto' });
    if (!smooth || reducedMotion.matches) indicate(next);
  };
  track.addEventListener('scroll', () => indicate(index()), { passive: true });
  dots.forEach((dot, i) => dot.addEventListener('click', () => goTo(i)));
  menu.addEventListener('beforetoggle', event => {
    if (event.newState !== 'open') return;
    closeDetail();
    const anchor = trigger.getBoundingClientRect();
    menu.style.setProperty('--menu-left', `${anchor.left + scrollX}px`);
    menu.style.setProperty('--menu-top', `${anchor.bottom + scrollY + 4}px`);
  });
  menu.addEventListener('toggle', event => {
    if (event.newState === 'open') menu.querySelector('[aria-pressed="true"]')?.focus({ preventScroll: true });
  });
  section.addEventListener('click', event => {
    const period = event.target.closest('[data-activity-period]');
    if (period) {
      menu.hidePopover();
      selectPeriod(period.dataset.activityPeriod);
      return;
    }
    const mark = event.target.closest('[data-activity-detail]');
    const wasShown = mark === shown;
    closeDetail();
    if (!mark || wasShown) return;
    if (mark.hasAttribute('data-activity-mark')) {
      mark.closest('.reading-activity-chart').querySelector('[data-activity-mark][tabindex="0"]')?.setAttribute('tabindex', '-1');
      mark.tabIndex = 0;
    }
    const detail = mark.closest('article').querySelector('.reading-activity-detail');
    mark.setAttribute('aria-pressed', 'true');
    detail.textContent = mark.dataset.activityDetail;
    detail.hidden = false;
    shown = mark;
  });
  section.addEventListener('keydown', event => {
    if (event.key === 'Escape' && menu.matches(':popover-open')) {
      event.preventDefault();
      menu.hidePopover();
      trigger.focus({ preventScroll: true });
      return;
    }
    if (event.key === 'Escape' && shown) closeDetail();
    if (event.target.hasAttribute('data-activity-mark')) {
      const marks = [...event.target.closest('.reading-activity-chart').querySelectorAll('[data-activity-mark]')];
      const current = marks.indexOf(event.target);
      const row = event.target.closest('.reading-activity-calendar-grid') ? 7 : 1;
      const target = { ArrowLeft: current - 1, ArrowRight: current + 1, ArrowUp: current - row,
        ArrowDown: current + row, Home: 0, End: marks.length - 1 }[event.key];
      if (Number.isInteger(target)) {
        event.preventDefault();
        const next = marks[Math.min(marks.length - 1, Math.max(0, target))];
        next.focus({ preventScroll: true });
        if (next !== shown) next.click();
      }
      return;
    }
    if (event.target !== track && !dots.includes(event.target)) return;
    const current = dots.includes(event.target) ? dots.indexOf(event.target) : index();
    const target = { ArrowLeft: current - 1, ArrowRight: current + 1, Home: 0, End: dots.length - 1 }[event.key];
    if (!Number.isInteger(target)) return;
    event.preventDefault();
    goTo(target);
    if (event.target !== track) dots[Math.min(dots.length - 1, Math.max(0, target))].focus({ preventScroll: true });
  });
  goTo(initialIndex, false);
}
