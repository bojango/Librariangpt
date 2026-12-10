export function attachReadingActivityCarousel(section, initialIndex = 0) {
  const track = section?.querySelector('.reading-activity-track');
  if (!track) return;
  const dots = [...section.querySelectorAll('.reading-activity-dots button')];
  const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)');
  const index = () => Math.min(dots.length - 1, Math.max(0, Math.round(track.scrollLeft / track.clientWidth) || 0));
  const indicate = current => dots.forEach((dot, i) => {
    if (i === current) dot.setAttribute('aria-current', 'true');
    else dot.removeAttribute('aria-current');
  });
  const goTo = (target, smooth = true) => {
    const next = Math.min(dots.length - 1, Math.max(0, target));
    track.scrollTo({ left: track.clientWidth * next, behavior: smooth && !reducedMotion.matches ? 'smooth' : 'auto' });
    if (!smooth || reducedMotion.matches) indicate(next);
  };
  track.addEventListener('scroll', () => indicate(index()), { passive: true });
  dots.forEach((dot, i) => dot.addEventListener('click', () => goTo(i)));
  section.addEventListener('keydown', event => {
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
