import { test, expect } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { owner } from '../helpers/planner-db.js';
import { followups, jungleCover, lastDiveCover, pathRead, proactiveDb, proposeAddition, publishExpeditionScenario,
  readerValue, shadowCover, value } from '../helpers/proactive-librarian-db.js';

const project = 'fbbpovieqfsjunmqtxvf';
const api = `https://${project}.supabase.co`;

async function installAppFixture(page, db, journeyId) {
  const user = { id: owner, aud: 'authenticated', role: 'authenticated', email: 'reading-fixture@example.test' };
  const expires = Math.floor(Date.now() / 1000) + 3600;
  const encode = object => Buffer.from(JSON.stringify(object)).toString('base64url');
  const token = `${encode({ alg: 'HS256' })}.${encode({ sub: user.id, role: 'authenticated', exp: expires })}.fixture`;
  await page.addInitScript(({ key, session }) => {
    localStorage.setItem(key, JSON.stringify(session));
    localStorage.setItem('reading-room-theme', 'reading-room');
  }, { key: `sb-${project}-auth-token`, session: { access_token: token, refresh_token: 'fixture', expires_at: expires, user } });

  const coverDirectory = process.env.READING_ROOM_EVIDENCE_COVERS;
  for (const [url, isbn] of [[shadowCover, '9780375760983'], [jungleCover, '9780062407399'], [lastDiveCover, '9780060932596']]) {
    const file = coverDirectory ? join(coverDirectory, `book-${isbn}.jpg`) : 'icons/icon-192.png';
    const image = await readFile(file);
    await page.route(url, route => route.fulfill({ contentType: coverDirectory ? 'image/jpeg' : 'image/png', body: image }));
  }
  const writes = [];
  const errors = [];
  await page.route(`${api}/**`, async route => {
    const request = route.request();
    const url = new URL(request.url());
    const name = url.pathname.split('/').at(-1);
    const json = (data, status = 200) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(data) });
    const id = url.searchParams.get('id')?.slice(3) ?? null;
    const book = url.searchParams.get('book_id')?.slice(3) ?? null;
    try {
      if (url.pathname === '/auth/v1/user') return json(user);
      if (name === 'read_thematic_paths') return json(await pathRead(db, url.searchParams.get('p_path')));
      if (name === 'read_recommendation_book') return json(await readerValue(db, 'public.read_recommendation_book($1,$2)',
        [url.searchParams.get('p_book_id'), url.searchParams.get('p_work_key')]));
      if (name === 'change_thematic_addition') {
        const body = request.postDataJSON();
        writes.push(name);
        return json(await readerValue(db, 'public.change_thematic_addition($1,$2,$3,$4)',
          [body.p_path, body.p_expected_revision, body.p_proposal, body.p_decision]));
      }
      if (name === 'recommendation_add_to_wishlist') {
        writes.push(name);
        return json(await readerValue(db, 'public.recommendation_add_to_wishlist($1)', [request.postDataJSON().p_recommendation_id]));
      }
      if (name === 'v_library') return json(await readerValue(db,
        "(select coalesce(jsonb_agg(to_jsonb(l) order by l.title),'[]') from public.v_library l where $1::uuid is null or l.id=$1)", [id]));
      if (name === 'v_ai_recommendations') return json(await readerValue(db,
        "(select coalesce(jsonb_agg(to_jsonb(r) order by r.title),'[]') from public.v_ai_recommendations r)"));
      if (name === 'public_ratings') return json(await readerValue(db,
        "(select coalesce(jsonb_agg(to_jsonb(p)),'[]') from public.public_ratings p where p.book_id=$1)", [book]));
      if (url.pathname.startsWith('/functions/v1/')) return json(null);
      return json(name === 'reader_profiles' || url.pathname.includes('/rpc/') ? null : []);
    } catch (error) {
      errors.push({ name, message: error.message });
      return json({ message: error.message, code: error.code }, 500);
    }
  });
  await page.goto('/#/recommendations');
  return { writes, errors, journeyUrl: new RegExp(`#/journey/${journeyId}$`) };
}

async function evidence(page, info, file) {
  if (info.project.name !== 'iphone') return;
  await page.evaluate(() => document.fonts.ready);
  await page.screenshot({ path: info.outputPath(file), fullPage: true, scale: 'css', animations: 'disabled',
    style: file === 'recommendations-iphone.png' ? undefined : '.bottom-nav, .top-actions { visibility: hidden !important; }' });
}

test('reader feedback becomes a recommendation, a full book page and separate journey decisions', async ({ page }, info) => {
  test.setTimeout(60000);
  const db = await proactiveDb({ worker: true });
  try {
    const { path, refs, shadow, jungle } = await publishExpeditionScenario(db);
    const fixture = await installAppFixture(page, db, path.id);
    const shadowCard = page.getByRole('link', { name: 'Open recommendation for Shadow Divers' });
    await expect(shadowCard).toBeVisible();
    await expect(shadowCard.locator('img.cover-image')).toHaveJSProperty('complete', true);
    await evidence(page, info, 'recommendations-iphone.png');
    await shadowCard.click();
    await expect(page).toHaveURL(new RegExp(`#/book/${shadow.book_id}$`));
    await expect(page.getByRole('heading', { name: 'Shadow Divers' })).toBeVisible();
    await expect(page.locator('.detail-header img.cover-image')).toHaveJSProperty('complete', true);
    await expect(page.getByText('Robert Kurson')).toBeVisible();
    await expect(page.getByText(/unidentified Second World War submarine/)).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Potential frustrations' })).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Why you might like it' })).toBeVisible();
    await expect(page.getByRole('link', { name: /Goodreads.*ratings/ })).toHaveAttribute('href', /goodreads\.com\/book\/show\/9530/);
    await expect(page.locator('.compatibility-card')).toContainText('8.9/10');
    await expect(page.getByText('Not in Library')).toBeVisible();
    await expect(page.getByText('Awaiting approval')).toBeVisible();
    await expect(page.getByRole('link', { name: /Find a copy/ })).toHaveAttribute('href', /Shadow\+Divers/);
    await expect(page.locator('[data-review]')).toHaveCount(0);
    expect(fixture.writes).toEqual([]);
    await evidence(page, info, 'recommendation-book-iphone.png');
    await page.getByRole('button', { name: 'Back' }).click();
    await expect(page).toHaveURL(/#\/recommendations$/);

    await page.getByRole('button', { name: 'Go to Reading Room home' }).click();
    await page.getByRole('link', { name: '2 additions to review' }).click();
    await expect(page).toHaveURL(fixture.journeyUrl);
    const pending = page.getByRole('region', { name: 'Proposed additions' });
    await expect(pending).toContainText('2 awaiting approval');
    await expect(pending).toContainText('Goodreads 4.38/5');
    await expect(pending).toContainText('8.9/10 compatibility');
    await expect(pending).toContainText('Goodreads rating unavailable');
    await pending.locator('img.cover-image').first().scrollIntoViewIfNeeded();
    await expect(pending.locator('img.cover-image').first()).toHaveJSProperty('complete', true);
    await evidence(page, info, 'pending-journey-additions-iphone.png');
    await pending.locator('.collection-book-cover a').first().click();
    await expect(page).toHaveURL(new RegExp(`#/book/${shadow.book_id}$`));
    await page.getByRole('button', { name: 'Back' }).click();
    await expect(page).toHaveURL(fixture.journeyUrl);
    await pending.getByRole('link', { name: 'Jungle of Stone' }).click();
    await expect(page.getByText('Rating unavailable')).toBeVisible();
    await page.getByRole('button', { name: 'Back' }).click();

    const catalogue = await proposeAddition(db, path, 'fixture:last-dive:browser', { work_key: 'last-dive', evidence_refs: refs,
      reasoning: 'A different diving expedition shows the risks of field investigation.' });
    expect(catalogue.status).toBe('proposed');
    await page.reload();
    await pending.getByRole('link', { name: 'The Last Dive' }).click();
    await expect(page).toHaveURL(/catalogue%3Alast-dive$/);
    await expect(page.getByRole('heading', { name: 'The Last Dive' })).toBeVisible();
    await expect(page.getByText(/father-and-son team/)).toBeVisible();
    await expect(page.getByText('Awaiting approval')).toBeVisible();
    await page.getByRole('button', { name: 'Back' }).click();
    expect(fixture.writes).toEqual([]);
    await pending.getByRole('button', { name: 'Accept Shadow Divers' }).click();
    await expect(pending.getByRole('link', { name: 'Shadow Divers' })).toHaveCount(0);
    await expect(page.locator('ol.collection-book-list').getByRole('link', { name: 'Shadow Divers' })).toBeVisible();
    await expect(pending.getByRole('button', { name: 'Reject Jungle of Stone' })).toBeVisible();
    await pending.getByRole('button', { name: 'Reject Jungle of Stone' }).click();
    await expect(pending).toContainText('1 awaiting approval');
    await expect(pending.getByRole('link', { name: 'The Last Dive' })).toBeVisible();
    const updated = await pathRead(db, path.id);
    expect(updated.history.map(row => row.action)).toEqual(expect.arrayContaining(['accept_addition', 'reject_addition']));
    expect(updated.entries.some(entry => entry.book.book_id === shadow.book_id)).toBe(true);
    expect(updated.entries.some(entry => entry.book.book_id === jungle.book_id)).toBe(false);
    expect(await followups(db)).toEqual([]);
    expect(await value(db, '(select count(*)::int from public.library_entries where book_id in ($1,$2))', [shadow.book_id, jungle.book_id])).toBe(0);

    await db.query("insert into public.books(title,metadata_source) values('Into the Silence','Legacy fixture')");
    await db.query(`insert into public.recommendations(user_id,book_id,match_score_10,why_recommended,is_active,recommendation_status)
      select $1,id,8.4,'The history and expedition reporting fit.',true,'New' from public.books where title='Into the Silence'`, [owner]);
    await page.goto('/#/recommendations');
    await page.reload();
    await page.getByRole('link', { name: 'Open recommendation for Into the Silence' }).click();
    await expect(page.getByRole('heading', { name: 'Why you might like it' })).toBeVisible();
    await page.getByRole('button', { name: 'Add to Wishlist' }).click();
    await expect(page.locator('.status-group')).toContainText('Wishlist');
    expect(fixture.writes).toEqual(['change_thematic_addition', 'change_thematic_addition', 'recommendation_add_to_wishlist']);
    expect(fixture.errors).toEqual([]);
  } finally {
    await db.close();
  }
});
