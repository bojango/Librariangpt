import { test, expect } from '@playwright/test';
import { existsSync, readFileSync } from 'node:fs';

const project = 'fbbpovieqfsjunmqtxvf';
const api = `https://${project}.supabase.co`;

async function plannerApp(page, { refreshFails = false, theme = 'reading-room', hash = '/#/home', recommendations = [], journey = null } = {}) {
  const user = { id: '10000000-0000-0000-0000-000000000001', aud: 'authenticated', role: 'authenticated', email: 'planner@example.test' };
  const encode = value => Buffer.from(JSON.stringify(value)).toString('base64url');
  const token = `${encode({ alg: 'HS256' })}.${encode({ sub: user.id, role: 'authenticated', exp: Math.floor(Date.now() / 1000) + 3600 })}.fixture`;
  await page.addInitScript(({ key, value }) => localStorage.setItem(key, JSON.stringify(value)), {
    key: `sb-${project}-auth-token`, value: { access_token: token, refresh_token: 'fixture', expires_at: Math.floor(Date.now() / 1000) + 3600, user }
  });
  await page.addInitScript(value => {
    localStorage.setItem('reading-room-theme', 'reading-room');
    if (value === 'dark') {
      const appearance = { bg: '#151619', surface: '#1c1e22', surfaceAlt: '#30343b', text: '#f1eee5', muted: '#d3d1cd', border: '#777a81' };
      localStorage.setItem('reading-room-ui-preferences-v1', JSON.stringify({ selectedTheme: 'reading-room', appearanceOverrides: { 'reading-room': appearance } }));
    }
  }, theme);
  const books = Array.from({ length: 10 }, (_, i) => ({
    id: `20000000-0000-0000-0000-${String(i + 1).padStart(12, '0')}`, title: `Planner book ${i + 1}`, authors: 'Fixture Author',
    overall_status: i === 8 ? 'Wishlist' : 'Owned - Unread', ownership_status: i === 8 ? 'On Order' : 'Owned',
    metadata_status: 'resolved', synopsis: 'Fixture synopsis', total_pages: 240, primary_genre: 'Nonfiction',
    fiction_nonfiction: 'Nonfiction', edition_year: 2024, original_publication_year: i === 0 ? 2017 : null,
    cover_url: i === 0 ? '/assets/reading-room-logo.png' : null,
    current_edition_id: i === 0 ? 'latest-edition' : null,
    public_rating_5: i === 0 ? 4.2 : null, public_rating_provider: i === 0 ? 'Goodreads' : null
  }));
  if (journey?.timeline) {
    for (const {book} of journey.entries.filter(entry => entry.book.overall_status)) {
      const existing = books.find(item => item.id === book.book_id);
      if (existing) Object.assign(existing, book);
    }
  }
  let queue = books.filter(book => !['Read','Currently Reading'].includes(book.overall_status)).slice(0, 8).map((b, i) => ({ ...b, queue_id: `queue-${i + 1}`, position: i + 1,
    source: i === 0 ? 'Manual' : 'AI', locked: i === 0, ai_score: 9.3 - i * .2,
    decision_origin: ['pinned', 'intent', 'librarian', 'fallback'][i] ?? 'fallback',
    librarian_reconsidered_at: i === 2 ? '2026-11-24T10:00:00Z' : null,
    match_score_10: i === 2 ? 8.7 : null,
    reason: i === 2 ? 'An excavation story follows your interest in archaeology.' :
      'After the current read, this subject follows your temporary interest in a shorter nonfiction book.' }));
  let activeRecommendations = recommendations;
  const calls = [];
  const gates = { edit: null, queueRead: null };
  let failNextEdit = false;
  const hold = key => {
    let release;
    gates[key] = new Promise(resolve => { release = resolve; });
    return release;
  };
  await page.route(`${api}/**`, async route => {
    const url = new URL(route.request().url());
    const path = url.pathname;
    const json = (body, status = 200) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });
    if (path === '/auth/v1/user') return json(user);
    if (path.endsWith('/v_up_next_contextual')) {
      const captured = queue;
      calls.push({ name: 'queue_read' });
      const gate = gates.queueRead;
      gates.queueRead = null;
      await gate;
      return json(captured);
    }
    if (path.endsWith('/v_ai_recommendations')) return json(activeRecommendations);
    if (path.endsWith('/library_entries') && journey && route.request().method() === 'POST') {
      const {book_id} = route.request().postDataJSON();
      const entry = [...journey.entries,...(journey.proposal?.entries || [])].find(item => item.book.book_id === book_id);
      entry.book.overall_status = 'Wishlist';
      entry.book.ownership_status = 'Not Owned';
      books.push({ id:book_id,title:entry.book.title,authors:entry.book.authors,overall_status:'Wishlist',ownership_status:'Not Owned' });
      calls.push({ name:'explicit_wishlist',args:{book_id} });
      return json([{book_id}]);
    }
    if (path.endsWith('/v_library')) {
      const id = url.searchParams.get('id')?.slice(3);
      calls.push({ name: id ? 'book_read' : 'library_read' });
      return json(id ? books.find(book => book.id === id) : books);
    }
    if (path.endsWith('/reading_sessions') && url.searchParams.get('status') === 'eq.Completed') {
      return json([
        { id: 'reread', book_id: books[0].id, edition_id: 'latest-edition', total_pages: 410, started_at: '2026-10-01', completed_at: '2026-10-10', user_rating_5: 4.7 },
        { id: 'first', book_id: books[0].id, edition_id: 'old-edition', edition: { book_id: books[0].id, page_count: 326, page_count_verified: true }, started_at: '2025-10-01', completed_at: '2025-10-10', user_rating_5: 4.8 },
        { id: 'unknown', book_id: books[0].id, edition_id: 'missing-edition', started_at: '2024-10-01', completed_at: '2024-10-10' }
      ]);
    }
    if (path.includes('/rpc/')) {
      const name = path.split('/').at(-1);
      const args = route.request().method() === 'GET' ? Object.fromEntries(url.searchParams) : route.request().postDataJSON();
      calls.push({ name, args });
      if (name === 'read_thematic_paths') {
        if (!journey) return json({ code:'PGRST202' },404);
        if (args.p_path) return json(args.p_path === journey.id ? journey : null);
        const { entries,proposal,...summary } = journey;
        return json([{...summary,pending_id:proposal?.id || null}]);
      }
      if (name === 'read_recommendation_book') {
        const item = recommendations.find(rec => rec.id === args.p_book_id);
        return json(item ? {
          book: { ...item, has_library_entry: books.some(book => book.id === item.id) },
          recommendation: { ...item, match_score_10: item.compatibility_score, why_recommended: item.compatibility_reason }
        } : null);
      }
      if (name === 'change_thematic_path' && journey) {
        if (args.p_expected_revision !== journey.revision) return json({status:'stale'});
        if (args.p_action === 'accept') {
          if (args.p_proposal !== journey.proposal?.id) return json({status:'stale'});
          journey.entries.push(...journey.proposal.entries);
          journey.progress.total = journey.entries.length;
          journey.proposal = null;
          journey.pending_id = null;
        }
        if (args.p_action === 'edit') {
          const row = journey.entries.find(entry => entry.id === args.p_changes.entry_id);
          if (row) row.reader_pinned = args.p_changes.pinned;
          else Object.assign(journey,args.p_changes);
        }
        if (args.p_action === 'focus') journey.current_focus = true;
        if (args.p_action === 'acknowledge') journey.order_warnings = journey.order_warnings.filter(w => w.id !== args.p_changes.dependency_id);
        if (args.p_action === 'pause' || args.p_action === 'resume') journey.state = args.p_action === 'pause' ? 'paused' : 'accepted';
        if (args.p_action === 'archive') journey.state = 'archived';
        journey.revision += 1;
        return json({status:'applied',path:journey});
      }
      if (name === 'refresh_up_next' && refreshFails) return route.fulfill({ status: 503, contentType: 'application/json', body: JSON.stringify({ message: 'Planner temporarily unavailable' }) });
      if (name === 'recommendation_add_to_wishlist') {
        const item = activeRecommendations.find(rec => rec.recommendation_id === args.p_recommendation_id);
        if (item) books.push({ ...item, overall_status: 'Wishlist', ownership_status: 'Not Owned' });
        activeRecommendations = activeRecommendations.filter(item => item.recommendation_id !== args.p_recommendation_id);
        return json('new-wishlist-entry');
      }
      if (name === 'edit_up_next') {
        const { p_action: action, p_args: edit } = args;
        const gate = gates.edit;
        gates.edit = null;
        await gate;
        if (failNextEdit || (action === 'refresh' && refreshFails)) {
          failNextEdit = false;
          return json({ message: 'Planner temporarily unavailable', code: '57014' }, 503);
        }
        if (action === 'lock') queue = queue.map(q => q.queue_id === edit.queue_id ? { ...q, locked: edit.locked } : q);
        if (action === 'reorder') {
          queue = edit.queue_ids.map((id, i) => {
            const item = queue.find(q => q.queue_id === id);
            const position = queue[i].position;
            return id === edit.moved_queue_id ? { ...item, position, locked: true, source: 'Manual' } : { ...item, position };
          });
        }
        if (action === 'remove') {
          queue = [...queue.filter(q => q.queue_id !== edit.queue_id), { ...books[8], queue_id: 'queue-9', source: 'AI', locked: false }];
          queue = queue.map((q, i) => ({ ...q, position: i + 1 }));
        }
        if (action === 'add' || action === 'add_first') {
          const existing = queue.find(q => q.id === edit.book_id);
          const book = books.find(b => b.id === edit.book_id);
          const item = { ...(existing || book), queue_id: existing?.queue_id || `queue-${books.indexOf(book) + 1}`,
            position: queue.length + 1, locked: true, source: 'Manual', reason: 'Added manually from Library.' };
          const remaining = queue.filter(q => q.id !== item.id);
          queue = (action === 'add_first' ? [item, ...remaining] : [...remaining, item]).map((q, i) => ({ ...q, position: i + 1 }));
        }
        return json(queue);
      }
      return json({ refreshed: true });
    }
    return json([]);
  });
  await page.goto(hash);
  if (hash === '/#/home') await expect(page.locator('.upnext-card')).toHaveCount(5);
  return { calls, books, hold, fail: () => { failNextEdit = true; } };
}

for (const theme of ['reading-room','dark']) {
  test(`Phase 3E journey timeline and detail in ${theme}`, async ({ page }, testInfo) => {
    const evidence = 'output/phase3e-covers';
    const id = '40000000-0000-0000-0000-000000000001';
    const bookId = number => `20000000-0000-0000-0000-${String(number).padStart(12,'0')}`;
    const cover = name => existsSync(`${evidence}/${name}.jpg`) ? `/phase3e-covers/${name}.jpg` : null;
    await page.route('**/phase3e-covers/*.jpg',route=>{
      const filename = new URL(route.request().url()).pathname.split('/').at(-1);
      return route.fulfill({contentType:'image/jpeg',body:readFileSync(`${evidence}/${filename}`)});
    });
    const entry = (number,title,authors,image,reading,ownership,reasoning,extra={}) => ({
      id:`entry-${number}`,position:number,selection:'recommended',reasoning,reader_pinned:number===6,
      book:{book_id:bookId(number),title,authors,fiction_nonfiction:extra.fiction_nonfiction || 'Fiction',reading_state:reading,
        cover_url:cover(image),completed:reading==='completed',ownership_status:ownership,
        overall_status:reading==='completed'?'Read':reading==='current'?'Currently Reading'
          : ownership==='Owned'?'Owned - Unread':ownership==='On Order'?'Wishlist':null,...extra}
    });
    const entries = [
      entry(1,'Thunderhead','Douglas Preston, Lincoln Child','thunderhead','completed','Owned','The expedition that started the journey.',{personal_rating:4.5,goodreads_rating:4.09}),
      entry(2,'The Lost City of the Monkey God','Douglas Preston','monkey-god','completed','Owned','A real expedition into the Honduran rainforest.',{personal_rating:4.75,fiction_nonfiction:'Nonfiction'}),
      entry(3,'The Codex','Douglas Preston','the-codex','current','Owned','A fictional expedition through a familiar landscape.',{current_page:218,total_pages:404}),
      entry(4,'The Lost City of Z','David Grann','lost-city-z','upcoming','Owned','An historical investigation into an expedition that vanished.',{compatibility:9.4,fiction_nonfiction:'Nonfiction'}),
      entry(5,'Riptide','Douglas Preston, Lincoln Child','riptide','upcoming','Owned','A high-tech island excavation in the service of an old mystery.',{compatibility:8.8}),
      entry(6,'Tyrannosaur Canyon','Douglas Preston','tyrannosaur','upcoming','Owned','A fossil discovery widens the journey into palaeontology.'),
      entry(7,'Ordered expedition','Fixture Author','','upcoming','On Order','An order that has not arrived.'),
      entry(8,'Borrowed expedition','Fixture Author','','upcoming','Borrowed','A borrowed copy.',{overall_status:'Wishlist'}),
      ...Array.from({length:10},(_,index)=>entry(index+11,
        index===2?'Field Notes and Expedition Diaries from a Remarkably Long Journey Through the Whole of Central America':`Expedition archive, volume ${index+1}`,
        'Fixture Author','','upcoming',null,'A controlled large-journey placeholder.'))
    ];
    const discovery = entry(31,'Jungle of Stone','William Carlsen','jungle-of-stone','upcoming',null,
      'Follow two nineteenth-century explorers documenting Maya cities across Central America.',{
        fiction_nonfiction:'Nonfiction',discovered:true,compatibility:8.9,
        discovery:{narrative:'Expedition history with biographical chapters.',compatibility:'Field documentation matches your recent feedback.',
          appetite:'Fits the current wish for nonfiction.',journey_fit:'Brings a new period and expedition to the same region.',
          potential_frustrations:'The biographical groundwork takes some time.',reading_order:'A self-contained history.',
          evidence_quality:'Controlled fixture.',sources:[{url:'https://example.test/book',fact:'Simulated publication record'}]}
      });
    const warning = { id:'44000000-0000-0000-0000-000000000001',dependent_id:bookId(5),prerequisite_title:'An earlier expedition',
      level:'strongly_advised',reason:'The earlier story introduces a relationship this book assumes.' };
    const proposal = entry(32,'Dinosaurs in the Attic','Douglas Preston','','upcoming',null,
      'Follow the expeditions behind the specimens and how they became part of a museum collection.',{
        fiction_nonfiction:'Nonfiction',discovered:true,compatibility:8.6,
        discovery:{...discovery.book.discovery,journey_fit:'Connects a field discovery to the museum that preserved it.'}
      });
    entries.splice(6,0,discovery);
    const journey = { id,title:'Lost Worlds & Forgotten Civilisations',description:'Expeditions and historical mysteries through fiction and reportage.',
      origin_reason:'Your notes on field archaeology kept returning to how discoveries are made.',state:'accepted',current_focus:true,revision:7,
      progress:{read:2,total:entries.length},entries,order_warnings:[warning],
      timeline:{entries:entries.slice(0,15),outside_current:false,order_warnings:[warning]},
      history:[{id:'revision-1',recorded_at:'2026-11-30T10:00:00Z',action:'reorder',reason:'Moved The Lost City of Z earlier to fit your appetite for nonfiction.'}],
      proposal:{id:'40000000-0000-0000-0000-000000000002',before_title:'Riptide',reason:'A museum history offers a different kind of fieldwork before the next thriller.',entries:[proposal]} };
    const errors=[];
    page.on('pageerror',error=>errors.push(error.message));
    const {calls}=await plannerApp(page,{journey,theme,recommendations:[{recommendation_id:'rec-1',id:'outside-fixture',title:'Beyond the Map',
      authors:'Fixture Author',match_score_10:8.5,why_recommended:'A controlled recommendation fixture.'}]});
    const timeline = page.getByRole('region',{name:'Browse reading journey'});
    const home = page.getByRole('region',{name:'Reading Journey',exact:true});
    const stop = title => home.locator('.journey-stop').filter({has:page.getByRole('link',{name:title,exact:true})});
    const detailBook = title => page.locator('.collection-book').filter({has:page.getByRole('heading',{name:title,exact:true})});
    await expect(home.getByText('218 of 404 pages')).toBeVisible();
    await expect(home.getByText('Goodreads',{exact:false})).toHaveCount(0);
    await expect(home.getByText('Your rating 4.5/5')).toHaveCount(1);
    await expect(home.getByRole('button',{name:/Scroll to/})).toHaveCount(0);
    await expect(page.locator('html')).toHaveAttribute('data-theme','reading-room');
    expect(await timeline.evaluate(node=>node.scrollWidth>node.clientWidth)).toBe(true);
    const start = await timeline.evaluate(node=>{
      const focal = node.querySelector('[data-timeline-focal]');
      return {actual:node.scrollLeft, expected:Math.min(focal.offsetLeft,node.scrollWidth-node.clientWidth)};
    });
    expect(start.actual).toBeGreaterThan(0);
    expect(start.actual).toBeCloseTo(start.expected,0);
    await expect(timeline).toHaveCSS('scrollbar-width','none');
    expect(await timeline.evaluate(node=>getComputedStyle(node,'::-webkit-scrollbar').display)).toBe('none');
    await expect(home.getByRole('link',{name:'The Codex',exact:true})).toHaveCSS('text-decoration-line','none');
    await expect(stop('The Lost City of Z').getByText('9.4/10 compatibility')).toHaveCount(1);
    await expect(stop('Tyrannosaur Canyon').getByText('Assessment pending')).toHaveCount(1);
    for (const [title,status] of [['The Lost City of Z','Owned'],['Ordered expedition','On Order'],['Borrowed expedition','Borrowed']]) {
      await expect(stop(title).locator('.journey-stop-state')).toHaveText(status);
      await expect(page.locator('.upnext-card').filter({has:page.getByRole('heading',{name:title,exact:true})}).locator('[title="Availability"]')).toHaveText(status);
    }
    await expect(home.locator('.journey-stop-copy a').filter({hasText:'Field Notes and Expedition Diaries'})).toHaveCount(1);
    expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(page.viewportSize().width);
    expect(calls.filter(call=>call.name==='read_thematic_paths')).toHaveLength(1);
    if (process.env.READING_ROOM_MEASURE_JOURNEY) {
      const result=await page.evaluate(()=>{
        const main=document.querySelector('#app main');
        const clone=main.cloneNode(true);
        clone.querySelectorAll('img').forEach(img=>img.removeAttribute('src'));
        const timeline=clone.querySelector('.home-journey');
        const withTimeline=clone.innerHTML;
        timeline.remove();
        const withoutTimeline=clone.innerHTML;
        const host=document.createElement('section');
        host.style.cssText=`position:absolute;left:-10000px;top:0;width:${main.clientWidth}px;visibility:hidden`;
        document.body.append(host);
        const measure=markup=>{
          const start=performance.now();
          host.innerHTML=markup;
          const height=host.offsetHeight;
          const elapsed=performance.now()-start;
          host.replaceChildren();
          return {height,elapsed};
        };
        const pairs=Array.from({length:17},(_,i)=>i%2 ?
          {with:measure(withTimeline),without:measure(withoutTimeline)} :
          {without:measure(withoutTimeline),with:measure(withTimeline)}).slice(2);
        host.remove();
        const median=samples=>[...samples].sort((a,b)=>a-b)[7];
        return {without_ms:median(pairs.map(p=>p.without.elapsed)),with_ms:median(pairs.map(p=>p.with.elapsed)),
          added_ms:median(pairs.map(p=>p.with.elapsed-p.without.elapsed)),samples:pairs.length};
      });
      await testInfo.attach('home-layout-timing',{body:JSON.stringify(result),contentType:'application/json'});
      console.log(`Phase 3E timing ${testInfo.project.name} ${theme} ${JSON.stringify(result)}`);
    }
    if (testInfo.project.name==='iphone') {
      expect(await timeline.evaluate(node=>node.scrollLeft)).toBeGreaterThan(0);
      await page.evaluate(()=>{window.scrollTo(0,0);});
      const timelineBox = await timeline.boundingBox();
      expect(timelineBox.width).toBeLessThanOrEqual(390);
    }
    await home.evaluate(node=>{
      const dock=document.querySelector('.bottom-nav').getBoundingClientRect();
      const top=innerWidth<=450 ? 90 : Math.min(innerHeight-node.offsetHeight-20,Math.max(100,dock.bottom+15));
      window.scrollTo(0,window.scrollY+node.getBoundingClientRect().top-top);
    });
    await home.screenshot({path:testInfo.outputPath(`home-journey-${theme}.png`),animations:'disabled',scale:'css'});
    await timeline.focus();
    await page.keyboard.press('ArrowLeft');
    await expect.poll(()=>timeline.evaluate(node=>node.scrollLeft)).toBeLessThan(start.actual);
    const earlier = await timeline.evaluate(node=>node.scrollLeft);
    await page.keyboard.press('ArrowRight');
    await expect.poll(()=>timeline.evaluate(node=>node.scrollLeft)).toBeGreaterThan(earlier);
    await timeline.evaluate(node=>{node.scrollLeft=0; node.blur();});
    await expect(stop('Thunderhead')).toBeInViewport();
    await home.screenshot({path:testInfo.outputPath(`home-completed-${theme}.png`),animations:'disabled',scale:'css'});
    await timeline.evaluate(node=>{
      node.scrollLeft=node.querySelector('[data-timeline-focal]').nextElementSibling.offsetLeft;
    });
    await expect(stop('Tyrannosaur Canyon')).toBeInViewport();
    await home.screenshot({path:testInfo.outputPath(`home-upcoming-${theme}.png`),animations:'disabled',scale:'css'});
    await home.getByRole('link',{name:'View journey'}).click();
    await expect(page.getByRole('heading',{name:journey.title,level:1})).toBeVisible();
    await expect(detailBook('The Lost City of Z').getByText('Owned',{exact:true})).toBeVisible();
    await expect(detailBook('The Lost City of Z').getByText('Available to read')).toBeVisible();
    await expect(detailBook('The Lost City of Z').getByText('9.4/10 compatibility')).toBeVisible();
    await expect(detailBook('Ordered expedition').getByText('On Order',{exact:true})).toBeVisible();
    await expect(detailBook('Borrowed expedition').getByText('Borrowed',{exact:true})).toBeVisible();
    await expect(detailBook('Tyrannosaur Canyon').getByText('Assessment pending')).toBeVisible();
    await detailBook('The Lost City of Z').screenshot({path:testInfo.outputPath(`journey-detail-status-${theme}.png`),animations:'disabled',scale:'css'});
    await expect(page.getByText('Proposed position', {exact:false})).toContainText('Riptide');
    await expect(page.getByText('Reader-pinned')).toBeVisible();
    await page.getByText('Automatic ordering history').click();
    await expect(page.getByText('Moved The Lost City of Z earlier',{exact:false})).toBeVisible();
    await page.locator('.journey-review').getByText('Discovery assessment').click();
    await expect(page.locator('.journey-review').getByText('The biographical groundwork takes some time.')).toBeVisible();
    await page.locator('.journey-detail').screenshot({path:testInfo.outputPath(`journey-detail-${theme}.png`),animations:'disabled',scale:'css'});
    await page.getByRole('button',{name:'Acknowledge reading order'}).click();
    await expect(page.getByRole('dialog').getByText(warning.reason,{exact:false})).toBeVisible();
    await page.getByRole('button',{name:'Read in my order'}).click();
    await expect(page.getByRole('button',{name:'Acknowledge reading order'})).toHaveCount(0);
    expect(calls.some(call=>call.name==='change_thematic_path' && call.args.p_action==='acknowledge')).toBe(true);
    const homeReads = () => Promise.all(['recommendations', 'v_ai_recommendations', 'refresh_up_next'].map(endpoint =>
      page.waitForResponse(response => new URL(response.url()).pathname.endsWith('/' + endpoint) && response.ok())));
    const returning = homeReads();
    await page.getByRole('navigation',{name:'Main navigation'}).locator('[data-route="home"]').click();
    await expect(home).toBeVisible();
    await returning;
    journey.timeline.outside_current=true;
    entries[2].book.reading_state='completed';
    entries[2].book.completed=true;
    entries[5].book.compatibility=8.4;
    const restarting = homeReads();
    await page.reload();
    await expect(home.getByText('You’re currently reading outside this journey.')).toBeVisible();
    await expect(home.locator('[data-timeline-focal]')).toContainText('The Lost City of Z');
    await expect(stop('Tyrannosaur Canyon').getByText('8.4/10 compatibility')).toHaveCount(1);
    await restarting;
    expect(errors).toEqual([]);
  });
}

test('real app shows the committed queue, reconciles after the planner and manages all reserves', async ({ page }) => {
  const { calls } = await plannerApp(page);
  await expect.poll(() => calls.filter(c => c.name === 'queue_read').length).toBe(2);
  const planner = calls.findIndex(c => c.name === 'refresh_up_next');
  expect(planner).toBeGreaterThan(calls.findIndex(c => c.name === 'queue_read'));
  expect(planner).toBeLessThan(calls.findLastIndex(c => c.name === 'queue_read'));
  expect(calls.find(c => c.name === 'refresh_up_next').args.p_force).toBe(false);
  await expect(page.getByRole('heading', { name: 'On order', exact: true })).toBeVisible();
  await page.locator('[data-manage-upnext]').click();
  await expect(page.locator('[data-queue-id]')).toHaveCount(8);
  await page.getByRole('button', { name: 'Reconsider unlocked picks' }).click();
  await expect(page.getByRole('dialog')).toHaveAttribute('aria-busy', 'false');
  expect(calls.some(c => c.name === 'edit_up_next' && c.args.p_action === 'refresh')).toBe(true);
  await expect(page.locator('.upnext-card').first()).toContainText('Your pinned choice');
});

test('Home explains the committed origins and separates suggestion timing from compatibility', async ({ page }) => {
  await plannerApp(page);
  const cards = page.locator('.upnext-card');
  await expect(cards.locator('.upnext-source')).toHaveText([
    'Your pinned choice', 'Your reading intention', 'Librarian suggestion', 'Automatic fallback', 'Automatic fallback'
  ]);
  await cards.nth(2).click();
  const detail = page.getByRole('dialog');
  await expect(detail.getByText('An excavation story follows your interest in archaeology.')).toBeVisible();
  await expect(detail.getByText('Reconsidered')).toBeVisible();
  await expect(detail.locator('time')).toHaveAttribute('datetime', '2026-11-24T10:00:00.000Z');
  await expect(detail.getByTitle('Long-term compatibility')).toHaveText('Match 8.7/10');
  await expect(detail.getByTitle('Next Fit')).toHaveCount(0);
});

test('thematic journey reviews additions and uses explicit Library and Up Next actions', async ({page},testInfo) => {
  const title = 'Lost Worlds & Forgotten Civilisations';
  const id = '40000000-0000-0000-0000-000000000001';
  const bookId = number => `20000000-0000-0000-0000-${String(number).padStart(12,'0')}`;
  const entry = (number,title,authors,kind,reading,status,ownership,reasoning) => ({
    id:`entry-${number}`,selection:'recommended',reasoning,
    book:{book_id:bookId(number),title,authors,fiction_nonfiction:kind,reading_state:reading,
      completed:reading==='completed',overall_status:status,ownership_status:ownership,available_on:null}
  });
  const journey = {
    id,title,description:'Expeditions in fiction and history.',origin_reason:'Your reading feedback kept returning to field archaeology.',
    state:'accepted',revision:1,progress:{read:2,total:4},
    entries:[
      entry(1,'Thunderhead','Douglas Preston, Lincoln Child','Fiction','completed','Read','Owned','An expedition in search of a lost settlement.'),
      entry(2,'The Lost City of the Monkey God','Douglas Preston','Nonfiction','completed','Read','Owned','An account of the Honduran rainforest survey.'),
      entry(3,'The Codex','Douglas Preston','Fiction','current','Currently Reading','Owned','A fictional expedition through the same landscape.'),
      entry(11,'The Lost City of Z','David Grann','Nonfiction','upcoming',null,null,'An account of a different search for a lost city.')
    ],
    proposal:{id:'40000000-0000-0000-0000-000000000002',reason:'The field discoveries you enjoyed extend into these two books.',entries:[
      entry(9,'Riptide','Douglas Preston, Lincoln Child','Fiction','upcoming','Wishlist','On Order','An island excavation for a buried treasure.'),
      entry(10,'Tyrannosaur Canyon','Douglas Preston','Fiction','upcoming','Owned - Unread','Owned','A field discovery broadens the journey into palaeontology.')
    ]}
  };
  const theme = testInfo.project.name === 'iphone' ? 'dark' : 'reading-room';
  const {calls} = await plannerApp(page,{journey,theme});
  await expect(page.locator('.home-journey-link')).toHaveCount(1);
  await page.getByRole('link',{name:title}).click();
  await expect(page.getByRole('heading',{name:title,level:1})).toBeVisible();
  await expect(page.getByRole('heading',{name:'Why the Librarian created it'})).toBeVisible();
  await expect(page.getByText('2 of 4 read')).toBeVisible();
  const books = page.getByRole('listitem').filter({has:page.getByRole('heading',{level:3})});
  await expect(books.filter({hasText:'Thunderhead'})).toContainText('Completed');
  await expect(books.filter({hasText:'The Codex'})).toContainText('Currently reading');
  await expect(books.filter({hasText:'The Lost City of Z'})).toContainText('David Grann · Nonfiction');
  await expect(books.filter({hasText:'Riptide'})).toContainText('Arrival date unknown');
  if (theme === 'dark') {
    await expect(page.getByRole('heading',{name:title,level:1})).toHaveCSS('color','rgb(241, 238, 229)');
    await expect(page.getByRole('button',{name:'Add Riptide to Up Next'})).toHaveCSS('color','rgb(241, 238, 229)');
  } else {
    const heading = await page.getByRole('heading',{name:title,level:1}).boundingBox();
    const nav = await page.getByRole('navigation',{name:'Main navigation'}).boundingBox();
    expect(heading.y).toBeGreaterThanOrEqual(nav.y + nav.height);
  }
  expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
  await page.screenshot({path:testInfo.outputPath('thematic-journey.png'),fullPage:true});
  await page.getByRole('button',{name:'Accept additions'}).click();
  await expect(page.getByRole('heading',{name:'Proposed additions'})).toHaveCount(0);
  await expect(page.getByText('2 of 6 read')).toBeVisible();
  expect(calls.find(call=>call.name==='change_thematic_path').args).toMatchObject({p_expected_revision:1,p_action:'accept',p_proposal:'40000000-0000-0000-0000-000000000002'});
  expect(calls.some(call=>['edit_up_next','explicit_wishlist'].includes(call.name))).toBe(false);

  await page.getByRole('button',{name:'Add The Lost City of Z to Wishlist'}).click();
  await expect(books.filter({hasText:'The Lost City of Z'}).locator('.status-pill').filter({hasText:/^Wishlist$/})).toBeVisible();
  await page.getByRole('button',{name:'Add Tyrannosaur Canyon to Up Next'}).click();
  await expect(books.filter({hasText:'Tyrannosaur Canyon'})).toContainText('In Up Next');
  expect(calls.some(call=>call.name==='explicit_wishlist'&&call.args.book_id===bookId(11))).toBe(true);
  expect(calls.some(call=>call.name==='edit_up_next'&&call.args.p_action==='add_first'&&call.args.p_args.book_id===bookId(10))).toBe(true);

  await page.getByText('Edit journey',{exact:true}).click();
  await page.getByRole('textbox',{name:'Description'}).fill('Field expeditions in fiction and nonfiction.');
  await page.getByRole('button',{name:'Save details'}).click();
  await expect(page.locator('.journey-detail header').getByText('Field expeditions in fiction and nonfiction.',{exact:true})).toBeVisible();
  await page.getByRole('button',{name:'Pause journey'}).click();
  await expect(page.getByRole('button',{name:'Resume journey'})).toBeVisible();
  await page.getByRole('link',{name:'← Collections',exact:true}).click();
  const section = page.getByRole('region',{name:'Thematic reading paths'});
  await expect(section.getByRole('link',{name:title})).toBeVisible();
  await expect(section.getByText('Paused')).toBeVisible();
  await expect(page.getByRole('region',{name:'Official collections and series'})).toBeVisible();
});

test('a failed Read now action can be retried from the same Up Next card', async ({ page }) => {
  await plannerApp(page);
  let attempts = 0;
  await page.route('**/rpc/start_reading', route => {
    attempts += 1;
    return route.fulfill({
      status: attempts === 1 ? 503 : 200,
      json: attempts === 1 ? { message: 'Start temporarily unavailable' } : { saved: true }
    });
  });
  await page.locator('.upnext-card').first().click();
  const read = page.getByRole('button', { name: 'Read now' });
  await read.click();
  await expect(page.locator('#toast')).toHaveText('Start temporarily unavailable');
  await expect(read).toBeEnabled();
  await read.click();
  await expect(page.locator('#toast')).toContainText('is now your current read.');
  expect(attempts).toBe(2);
});

test('real manager reorders, locks, unlocks, adds and removes in one modal', async ({ page }, testInfo) => {
  const { calls, books } = await plannerApp(page);
  const currentHeading = await page.locator('#app main > :first-child').elementHandle();
  const cover = await page.locator('[data-upnext-id="queue-1"] .cover-image').elementHandle();
  await page.locator('[data-manage-upnext]').click();
  const dialog = page.getByRole('dialog');
  const row2 = dialog.locator('[data-queue-id="queue-2"]');
  await row2.getByRole('button', { name: 'Lock', exact: true }).click();
  await expect(row2.getByRole('button', { name: 'Unlock', exact: true })).toBeEnabled();
  await row2.getByRole('button', { name: 'Unlock', exact: true }).click();
  await expect(row2.getByRole('button', { name: 'Lock', exact: true })).toBeEnabled();
  const reorderRow = dialog.locator('[data-queue-id="queue-7"]');
  const up = reorderRow.getByRole('button', { name: 'Move up' });
  await up.scrollIntoViewIfNeeded();
  const scroll = await dialog.evaluate(node => node.scrollTop);
  for (const position of [6, 5]) {
    await up.click();
    await expect(dialog).toHaveAttribute('aria-busy', 'false');
    await expect(reorderRow.locator('.queue-manager-order')).toHaveText(String(position));
    expect(await dialog.evaluate(node => node.scrollTop)).toBe(scroll);
  }
  expect(calls.find(c => c.args?.p_action === 'reorder').args.p_args.queue_ids).toHaveLength(8);
  expect(calls.find(c => c.args?.p_action === 'reorder').args.p_args.moved_queue_id).toBe('queue-7');
  await expect(dialog.locator('[data-queue-id="queue-6"]').getByRole('button', { name: 'Lock', exact: true })).toBeEnabled();
  await expect(page.locator('[data-upnext-id="queue-7"]')).toBeVisible();
  expect(await cover.evaluate(node => node.isConnected)).toBe(true);
  await page.locator('[data-queue-id="queue-1"] [data-queue-remove]').click();
  await expect(dialog).toHaveAttribute('aria-busy', 'false');
  await expect(dialog.locator('[data-queue-id="queue-9"]')).toHaveCount(1);
  const selector = page.locator('#upnext-add-book');
  await expect(selector.locator(`option[value="${books[0].id}"]`)).toHaveCount(1);
  await selector.selectOption(books[9].id);
  await page.getByRole('button', { name: 'Add to queue', exact: true }).click();
  await expect(dialog).toHaveAttribute('aria-busy', 'false');
  await expect(dialog.locator('[data-queue-id="queue-10"]')).toContainText('Your pinned choice');
  await expect(selector.locator(`option[value="${books[9].id}"]`)).toHaveCount(0);
  await expect(page.locator('#toast')).toContainText('position 9');
  expect(calls.filter(c => c.name === 'library_read' || c.name === 'queue_read')).toHaveLength(3);
  expect(await currentHeading.evaluate(node => node.isConnected)).toBe(true);
  await dialog.getByRole('button', { name: 'Done' }).scrollIntoViewIfNeeded();
  await page.screenshot({ animations: 'disabled', path: `output/playwright/queue-history/${testInfo.project.name}-queue-manager.png` });
  await dialog.getByRole('button', { name: 'Done' }).click();
  await expect(dialog).toHaveCount(0);
});

test('planner outage preserves existing queue and surfaces explicit refresh errors', async ({ page }) => {
  await plannerApp(page, { refreshFails: true });
  await page.locator('[data-manage-upnext]').click();
  await page.getByRole('button', { name: 'Reconsider unlocked picks' }).click();
  await expect(page.locator('#toast')).toContainText('Could not update Up Next');
  await expect(page.locator('[data-queue-id]')).toHaveCount(8);
  await expect(page.getByRole('button', { name: 'Reconsider unlocked picks' })).toBeEnabled();
});

test('a slow edit rolls back on failure and ignores a stale snapshot during the next reorder', async ({ page }) => {
  const { calls, fail, hold } = await plannerApp(page);
  await page.locator('[data-manage-upnext]').click();
  const dialog = page.getByRole('dialog');
  const first = dialog.locator('[data-queue-id]').first();
  const up = dialog.locator('[data-queue-id="queue-2"]').getByRole('button', { name: 'Move up' });
  const releaseFailure = hold('edit');
  fail();
  await up.click();
  await expect(first).toHaveAttribute('data-queue-id', 'queue-2');
  await expect(dialog).toHaveAttribute('aria-busy', 'true');
  await expect.poll(() => calls.filter(c => c.name === 'edit_up_next').length).toBe(1);
  await dialog.locator('[data-queue-id="queue-1"] [data-queue-remove]').dispatchEvent('click');
  expect(calls.filter(c => c.name === 'edit_up_next')).toHaveLength(1);
  releaseFailure();
  await expect(page.locator('#toast')).toContainText('Could not update Up Next');
  await expect(first).toHaveAttribute('data-queue-id', 'queue-1');
  await expect(up).toBeEnabled();
  await expect.poll(() => calls.filter(c => c.name === 'queue_read').length).toBe(3);

  const releaseSnapshot = hold('queueRead');
  await page.evaluate(() => window.dispatchEvent(new CustomEvent('reading-room:refresh', { detail: { quiet: true } })));
  await expect.poll(() => calls.filter(c => c.name === 'queue_read').length).toBe(4);
  await up.click();
  await expect(dialog).toHaveAttribute('aria-busy', 'false');
  await expect(first).toHaveAttribute('data-queue-id', 'queue-2');
  const read = page.waitForResponse(response => response.url().includes('/v_up_next'));
  releaseSnapshot();
  await read;
  await expect.poll(() => calls.filter(c => c.name === 'queue_read').length).toBe(5);
  await expect(first).toHaveAttribute('data-queue-id', 'queue-2');
  await expect(page.locator('.upnext-card').first()).toHaveAttribute('data-upnext-id', 'queue-2');
});

for (const theme of ['reading-room', 'dark']) {
  test(`${theme} book action promotes once per request and updates Home immediately`, async ({ page }, testInfo) => {
    const { calls, books, hold } = await plannerApp(page, { theme });
    const book = books[1];
    await page.evaluate(id => { location.hash = `#/book/${id}`; }, book.id);
    await expect(page.locator('.detail-copy > .eyebrow').first()).toHaveText('Nonfiction');
    const start = page.getByRole('button', { name: 'Start reading' });
    const add = page.getByRole('button', { name: 'Add to Up Next' });
    await expect(add).toBeVisible();
    const geometry = await page.evaluate(() => {
      const rect = selector => document.querySelector(selector).getBoundingClientRect().toJSON();
      const style = selector => {
        const css = getComputedStyle(document.querySelector(selector));
        return { font: css.font, radius: css.borderRadius, foreground: css.color, background: css.backgroundColor };
      };
      return { start: rect('[data-start]'), add: rect('[data-add-up-next]'), first: style('[data-start]'), second: style('[data-add-up-next]') };
    });
    expect(geometry.start.right).toBeLessThan(geometry.add.left);
    expect(geometry.start.width).toBeCloseTo(geometry.add.width, 0);
    expect(geometry.start.height).toBeCloseTo(geometry.add.height, 0);
    expect(geometry.first.font).toBe(geometry.second.font);
    expect(geometry.first.radius).toBe(geometry.second.radius);
    expect(geometry.first.background).not.toBe(geometry.second.background);
    await expect(start).toBeEnabled();
    const release = hold('edit');
    await add.click();
    const pending = page.getByRole('button', { name: 'Adding…' });
    await expect(pending).toBeDisabled();
    await expect.poll(() => calls.filter(c => c.name === 'edit_up_next').length).toBe(1);
    await pending.dispatchEvent('click');
    expect(calls.filter(c => c.name === 'edit_up_next')).toHaveLength(1);
    await page.locator('.bottom-nav [data-route="home"]').click();
    await expect(page.locator('.upnext-card').first()).toContainText(book.title);
    release();
    await expect(page.locator('#toast')).toContainText('position 1');
    await expect(page.locator('.upnext-card').first()).toContainText('Your pinned choice');
    await expect(page.locator(`[data-upnext-id="queue-2"]`)).toHaveCount(1);
    expect(calls.filter(c => c.name === 'library_read' || c.name === 'queue_read')).toHaveLength(3);
    await page.evaluate(id => { location.hash = `#/book/${id}`; }, books[0].id);
    await expect(page.locator('.detail-copy > .eyebrow').first()).toHaveText('Nonfiction • 2017');
    await add.evaluate(button => button.scrollIntoView({ block: 'center', behavior: 'instant' }));
    await expect(add).toBeInViewport();
    await page.screenshot({ animations: 'disabled', style: '#toast { visibility: hidden; }',
      path: `output/playwright/queue-history/${testInfo.project.name}-${theme}-book.png` });
  });
}

test('History displays the correct count for each completed edition and omits missing counts', async ({ page }, testInfo) => {
  await plannerApp(page);
  await page.locator('.bottom-nav [data-route="profile"]').click();
  await page.getByRole('tab', { name: 'History' }).click();
  const history = page.getByRole('tabpanel', { name: 'History' });
  await expect(history.locator('.profile-history-details')).toHaveText([
    /4\.7\/5 · 410 pages$/, /4\.8\/5 · 326 pages$/, /Unrated$/
  ]);
  await page.screenshot({ animations: 'disabled', path: `output/playwright/queue-history/${testInfo.project.name}-history.png`, fullPage: true });
});

test('Up Next cards and modal show compact decision metadata without missing ratings', async ({ page }) => {
  await plannerApp(page);
  const first = page.locator('.upnext-card').first();
  await expect(first.locator('.upnext-fact')).toHaveCount(4);
  await expect(first).toContainText('240 pages');
  await expect(first).toContainText('Owned');
  await expect(first).toContainText('9.3/10');
  await expect(first.locator('[title="Goodreads rating"]')).toContainText('4.2');
  await expect(page.locator('.upnext-card').nth(1).locator('.upnext-fact')).toHaveCount(3);
  await first.click();
  const modal = page.locator('.upnext-detail-backdrop .modal');
  await expect(modal.locator('.upnext-fact')).toHaveCount(4);
  await expect(modal).toContainText('4.2 Goodreads');
  await expect(modal.getByRole('button', { name: 'Read now' })).toBeVisible();
  await expect(modal.getByRole('button', { name: 'Open book' })).toBeVisible();
});

test('Up Next metadata fits the mobile card and modal', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await plannerApp(page);
  const first = page.locator('.upnext-card').first();
  await expect(first.locator('.upnext-fact')).toHaveCount(4);
  const cardBox = await first.boundingBox();
  expect(cardBox.width).toBeLessThan(390);
  await first.click();
  const modal = page.locator('.upnext-detail-backdrop .modal');
  await expect(modal.locator('.upnext-fact')).toHaveCount(4);
  const modalBox = await modal.boundingBox();
  expect(modalBox.width).toBeLessThan(390);
  expect(modalBox.height).toBeLessThan(844);
});

test('dynamic recommendations show timing and long-term fit on Home and the Recommendations page', async ({ page }) => {
  const { calls } = await plannerApp(page, { recommendations: [
    { recommendation_id: 'sf-fit', id: 'sf-fit', title: 'Science fiction pick', display_rank: 1, frontend_featured: true,
      assessment_id: 'sf-assessment', compatibility_score: 8.4, current_relevance_score: 3.2,
      compatibility_reason: 'A durable science-fiction fit.' },
    { recommendation_id: 'codex-fit', id: 'codex-fit', title: 'The Codex', display_rank: 2,
      assessment_id: 'codex-assessment', compatibility_score: 8.4, current_relevance_score: 9.4,
      compatibility_confidence: 'Medium', assessed_at: '2026-11-29T15:00:00Z',
      compatibility_reason: 'An expedition mystery within your wider interests.',
      current_relevance_reason: 'It follows your current appetite for archaeological adventure.' }
  ] });
  const homePick = page.locator('#ai-recommended-section .recommended-card').first();
  await expect(homePick).toContainText('The Codex');
  await expect(homePick).toContainText('Long-term fit 8.4/10');
  await expect(homePick).toContainText('Now 9.4/10');
  await expect(homePick).toContainText('Medium confidence');
  await expect(homePick).toContainText('29 Nov 2026');
  await page.locator('#ai-recommended-section [data-route="recommendations"]').click();
  const first = page.locator('.recommendation-editorial-card').first();
  await expect(first).toContainText('The Codex');
  await expect(first).toContainText('Current relevance 9.4/10');
  await expect(first).toContainText('It follows your current appetite');
  await first.click();
  await expect(page).toHaveURL(/#\/book\/codex-fit$/);
  await expect(page.getByRole('heading', { name: 'Why now · 9.4/10 relevance' })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Why you might like it' })).toBeVisible();
  expect(calls.some(call => /claim|publish|recommendation_add_to_wishlist/.test(call.name))).toBe(false);
  await page.getByRole('button', { name: 'Add to Wishlist' }).click();
  await expect(page.getByRole('button', { name: 'Add to Wishlist' })).toHaveCount(0);
  expect(calls.find(call => call.name === 'recommendation_add_to_wishlist').args).toEqual({ p_recommendation_id: 'codex-fit' });
});
