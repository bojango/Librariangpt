import { test, expect } from '@playwright/test';
import { join } from 'node:path';
import { mockApp, api, sessionId } from '../helpers/nfc-app.js';

const dark = {
  bg: '#201E1C', surface: '#2B2825', surfaceAlt: '#383430', text: '#F1EEE5',
  muted: '#C0B8AE', border: '#57514A', activeBg: '#F1EEE5', activeText: '#201E1C'
};
const cardNames = ['reading time', 'pages read', 'reading consistency', 'reading pace'];
const screenshotDir = process.env.READING_ROOM_ACTIVITY_SCREENSHOTS;
const offset = (date, days) => new Date(date.getFullYear(), date.getMonth(), date.getDate() + days, date.getHours(), date.getMinutes(), date.getSeconds());

async function mockActivity(page, appearance) {
  const now = new Date(2026, 11, 10, 16);
  await page.clock.setFixedTime(now);
  const prior = { id: 'attempt-prior', book_id: 'book-2', status: 'Completed', current_page: 360, total_pages: 360 };
  const current = { id: 'attempt-current', book_id: 'book-1', status: 'Reading', current_page: 273, total_pages: 364 };
  const oldDate = offset(now, -18).toISOString();
  await mockApp(page, { appearance, bookOverrides: { started_at: oldDate, progress_percent: 75, synopsis: 'A novel about the places we return to.' },
    otherBookOverrides: { overall_status: 'Read', completed_at: oldDate } });
  await page.addInitScript(() => Object.defineProperty(navigator, 'standalone', { value: true }));
  const elapsed = [74, 66, 59, 53, 48, 44, 39, 35, 33, 28, 18, 13, 11, 8, 6, 5, 3, 2, 1];
  const timers = elapsed.map((days, index) => {
    const end = offset(now, -days);
    const minutes = 12 + (index * 7) % 54;
    return {
      id: String(index), book_id: prior.book_id, reading_session_id: prior.id, start_page: index * 18,
      end_page: (index + 1) * 18, started_at: new Date(+end - minutes * 60_000).toISOString(), ended_at: end.toISOString(),
      progress_state: 'submitted', session_kind: 'reading'
    };
  });
  const logs = timers.map(timer => ({
    id: Number(timer.id) + 1, book_id: timer.book_id, session_id: timer.reading_session_id,
    page: timer.end_page, logged_at: timer.ended_at, source: 'nfc'
  }));
  const respond = (route, rows) => route.fulfill({ json: rows, headers: { 'access-control-allow-origin': '*' } });
  await page.route(`${api}/rest/v1/reading_sessions?*`, route => respond(route, [prior, current]));
  await page.route(`${api}/rest/v1/progress_logs?*`, route => respond(route, logs));
  await page.route(`${api}/rest/v1/reading_time_sessions?*`, route => {
    const query = new URL(route.request().url()).searchParams;
    if (query.get('select') === '*' || query.get('select') === 'id') return route.fallback();
    const book = query.get('book_id')?.slice(3);
    return respond(route, book ? timers.filter(timer => timer.book_id === book) : timers);
  });
  await page.route(`${api}/rest/v1/rpc/finish_nfc_reading_session`, route => {
    const { p_page, p_skip } = route.request().postDataJSON();
    if (!p_skip) {
      const end = new Date(+now - 1000);
      timers.push({
        id: sessionId, book_id: current.book_id, reading_session_id: current.id, start_page: current.current_page, end_page: p_page,
        started_at: new Date(+end - 32 * 60_000).toISOString(), ended_at: end.toISOString(),
        progress_state: 'submitted', session_kind: 'reading'
      });
      current.current_page = p_page;
    }
    return route.fallback();
  });
  return now;
}

for (const theme of ['light', 'dark']) {
  test(`activity cards and book estimates in ${theme}`, async ({ page }, info) => {
    await page.emulateMedia({ colorScheme: theme, reducedMotion: 'reduce' });
    const now = await mockActivity(page, theme === 'dark' ? dark : {});
    await page.goto('/#/home');
    const section = page.locator('#reading-activity');
    const dots = section.locator('.reading-activity-dots button');
    await section.scrollIntoViewIfNeeded();
    await expect(dots).toHaveCount(4);
    await expect(section.locator('xpath=preceding-sibling::*[1]').getByRole('heading')).toHaveText('Recently finished');
    const headingStyles = await page.getByRole('heading', { name: /^(Recently finished|Reading activity)$/ }).evaluateAll(headings =>
      headings.map(heading => {
        const style = getComputedStyle(heading);
        return [style.fontFamily, style.fontSize, style.fontWeight, style.letterSpacing, style.color];
      }));
    expect(headingStyles[0]).toEqual(headingStyles[1]);
    const track = page.locator('#reading-activity-track');
    await section.scrollIntoViewIfNeeded();
    const primary = section.getByRole('article').first();
    if (info.project.name === 'iphone') {
      await section.evaluate(node => node.scrollIntoView({ block: 'center' }));
      await expect.poll(() => section.evaluate(node => node.getBoundingClientRect().bottom
        < document.querySelector('.bottom-nav').getBoundingClientRect().top)).toBe(true);
    }
    const widths = await track.evaluate(node => ({ track: node.clientWidth, card: node.firstElementChild.offsetWidth, scroll: node.scrollWidth }));
    expect(widths.card).toBe(widths.track);
    expect(widths.scroll).toBeCloseTo(4 * widths.track, -1);
    const height = (await primary.boundingBox()).height;
    for (let index = 0; index < cardNames.length; index++) {
      const dot = section.getByRole('button', { name: 'Show ' + cardNames[index] });
      await dot.click();
      await expect.poll(() => track.evaluate(node => Math.round(node.scrollLeft / node.clientWidth))).toBe(index);
      await expect(dot).toHaveAttribute('aria-current', 'true');
      const card = section.getByRole('article', { name: cardNames[index] });
      expect((await card.boundingBox()).height).toBe(height);
      await expect(card.locator('.reading-activity-chart')).toHaveAttribute('aria-label', /reading|pages/i);
      if (screenshotDir && info.project.name === 'iphone') await page.screenshot({ path: join(screenshotDir, theme + '-weekly-' + cardNames[index].replaceAll(' ', '-') + '.png') });
    }
    await track.focus();
    await track.press('Home');
    await expect(dots.first()).toHaveAttribute('aria-current', 'true');
    if (info.project.name === 'desktop') {
      const trackBox = await track.boundingBox();
      const input = await page.context().newCDPSession(page);
      await input.send('Emulation.setTouchEmulationEnabled', { enabled: true });
      const y = Math.round(trackBox.y + trackBox.height / 2);
      const x = Math.round(trackBox.x + trackBox.width * 0.8);
      await input.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] });
      for (const fraction of [0.15, 0.3, 0.45, 0.6]) {
        await input.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: Math.round(x - trackBox.width * fraction), y }] });
      }
      await input.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
      await input.send('Emulation.setTouchEmulationEnabled', { enabled: false });
      await input.detach();
    } else {
      await track.evaluate(node => node.scrollBy(node.clientWidth * 0.75, 0));
    }
    await expect(dots.nth(1)).toHaveAttribute('aria-current', 'true');
    await track.press('End');
    await expect(dots.last()).toHaveAttribute('aria-current', 'true');
    const period = section.locator('#reading-activity-period');
    const before = await period.textContent();
    await page.clock.setFixedTime(offset(now, 1));
    await page.evaluate(() => window.dispatchEvent(new Event('pageshow')));
    await expect(period).not.toHaveText(before);
    await expect(dots.last()).toHaveAttribute('aria-current', 'true');
    await page.clock.setFixedTime(now);
    await page.evaluate(() => window.dispatchEvent(new Event('pageshow')));

    const trigger = section.locator('#reading-activity-period');
    const menu = section.locator('#reading-activity-period-options');
    const select = async name => {
      await trigger.click();
      await menu.getByRole('button', { name, exact: true }).click();
      await expect(trigger).toBeFocused();
    };
    await trigger.click();
    await expect(menu).toBeVisible();
    await expect(menu.getByRole('button', { name: 'Last 7 days' })).toBeFocused();
    await expect(menu).toContainText(/Previous: 27 Nov – 3 Dec 2026 through 16:00:00 local time/);
    if (screenshotDir && info.project.name === 'iphone') await page.screenshot({ path: join(screenshotDir, theme + '-date-selector.png') });
    await page.keyboard.press('Escape');
    await expect(menu).toBeHidden();
    await expect(trigger).toBeFocused();
    await select('Last month');
    await expect(trigger).toHaveText('1 Nov – 30 Nov 2026');
    await select('Month to date');
    await expect(trigger).toHaveText('1 Dec – 10 Dec 2026');
    await expect(dots.last()).toHaveAttribute('aria-current', 'true');
    await page.reload();
    await expect(trigger).toHaveText('1 Dec – 10 Dec 2026');
    await select('Last 30 days');
    await expect(trigger).toHaveText('11 Nov – 10 Dec 2026');
    if (info.project.name === 'iphone') {
      await section.evaluate(node => node.scrollIntoView({ block: 'center' }));
      await expect.poll(() => section.evaluate(node => node.getBoundingClientRect().bottom
        < document.querySelector('.bottom-nav').getBoundingClientRect().top)).toBe(true);
    }
    const chartDetails = [/reading time/, /cumulative/, /reading time.*pages.*sessions?/, /recorded pace|pages per hour/];
    let monthlyHeight;
    for (const [index, name] of cardNames.entries()) {
      await dots.nth(index).click();
      await expect(dots.nth(index)).toHaveAttribute('aria-current', 'true');
      const card = section.getByRole('article', { name });
      const cardHeight = (await card.boundingBox()).height;
      monthlyHeight ??= cardHeight;
      expect(cardHeight).toBe(monthlyHeight);
      if (index < 2) {
        const columns = await card.locator('.reading-activity-metrics').evaluate(node => getComputedStyle(node).gridTemplateColumns.split(' '));
        expect(columns).toHaveLength(3);
        expect(new Set(columns.map(column => Math.round(parseFloat(column)))).size).toBe(1);
      }
      if (index === 1) await expect(card.getByText('Previous', { exact: true })).toBeVisible();
      if (index === 2) {
        await expect(card.locator('.reading-activity-calendar-grid button')).toHaveCount(30);
        await expect(card.getByText('Nov – Dec', { exact: true })).toBeVisible();
      }
      if (screenshotDir && info.project.name === 'iphone') await page.screenshot({ path: join(screenshotDir, theme + '-monthly-' + name.replaceAll(' ', '-') + '.png') });
      const mark = card.locator('[data-activity-mark]').nth(12);
      if (info.project.name === 'iphone') await mark.tap();
      else await mark.click();
      const detail = card.getByRole('status');
      await expect(detail).toHaveText(chartDetails[index]);
      await expect(mark).toHaveAttribute('aria-pressed', 'true');
      if (index === 2 && screenshotDir && info.project.name === 'iphone') {
        await page.screenshot({ path: join(screenshotDir, theme + '-monthly-heatmap-detail.png') });
      }
      await mark.focus();
      await mark.press('ArrowRight');
      await expect(card.locator('[data-activity-mark]').nth(13)).toBeFocused();
      await mark.press('Escape');
      await expect(detail).toBeHidden();
    }
    await select('Last 7 days');

    await page.goto('/#/book/book-1');
    const finish = page.locator('[data-finish-date]');
    const readingDays = page.locator('[data-reading-days-left]');
    await expect(finish).toHaveText(/\d+ [A-Za-z]+ 202[6-9]/);
    await expect(readingDays).toHaveText(/\d+ days?/);
    if (screenshotDir && info.project.name === 'iphone') {
      await page.locator('.reading-stats').screenshot({ path: join(screenshotDir, theme + '-book-reading-stats.png') });
    }
    const priorEstimate = await finish.textContent();
    await page.goto('/#/reading-session/' + sessionId + '/finish');
    await page.getByRole('spinbutton', { name: 'Current page' }).fill('301');
    await page.getByRole('button', { name: 'Save session', exact: true }).click();
    await expect(page).toHaveURL(/#\/book\/book-1$/);
    await expect(finish).not.toHaveText(priorEstimate);
    await expect(finish).toHaveText(/\d+ [A-Za-z]+ 202[6-9]/);
    await page.locator('.bottom-nav [data-route=home]').click();
    await section.getByRole('button', { name: 'Show pages read' }).click();
    await expect(section.getByRole('article', { name: 'Pages read' })).toContainText('118');
  });
}
