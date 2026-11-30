import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { cp, mkdir, mkdtemp, readFile, readdir, stat, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { extname, join, resolve, sep } from 'node:path';
import { chromium, devices, webkit } from 'playwright';

const output = resolve(process.argv[2] ?? 'output/phase3e-consolidated');
const generation = process.env.READING_ROOM_PAGES_GENERATION ?? '131';
assert.match(generation,/^[1-9][0-9]+$/);
await mkdir(output,{recursive:true});
const work = await mkdtemp(join(output,'pages-'));
const project = join(work,'Librariangpt');
await mkdir(join(project,'src','styles'),{recursive:true});
const workflow = await readFile('.github/workflows/deploy-pages.yml','utf8');
const staged = workflow.match(/cp -a (.+) _site\//)?.[1].split(' ');
assert.deepEqual(staged,['index.html','manifest.webmanifest','sw.js','supabase-config.js','.nojekyll','assets','icons','dist','widgets']);
await Promise.all([...staged,'src/styles/app.css'].map(file=>cp(file,join(project,file),{recursive:true,preserveTimestamps:true})));
const archive = join(work,'artifact.tar');
const tar = spawnSync('tar',['-cf',archive,'-C',project,'.'],{encoding:'utf8'});
assert.equal(tar.status,0,tar.stderr);
const list = spawnSync('tar',['-tf',archive],{encoding:'utf8'});
assert.equal(list.status,0,list.stderr);
assert.doesNotMatch(list.stdout,/^\.\/(?:docs|supabase|scripts|tests|output|\.git)\//m);
const files = await readdir(project,{recursive:true,withFileTypes:true});
const artifactFiles = files.filter(entry=>entry.isFile()).length;
const sha256 = createHash('sha256').update(await readFile(archive)).digest('hex');
const root = new URL('http://127.0.0.1:0/Librariangpt/');
const scope = root.pathname;
const types = {'.html':'text/html','.js':'text/javascript','.css':'text/css','.webmanifest':'application/manifest+json',
  '.svg':'image/svg+xml','.png':'image/png','.woff2':'font/woff2','.ttf':'font/ttf'};
let online = true;
const server = createServer(async (request,response)=>{
  if (!online) {
    request.socket.destroy();
    return;
  }
  try {
    const path = decodeURIComponent(new URL(request.url,root).pathname);
    if (!path.startsWith(scope)) throw new Error('Outside Pages scope');
    let file = resolve(project,path.slice(scope.length));
    if (file!==project && !file.startsWith(project+sep)) throw new Error('Outside stage');
    if ((await stat(file)).isDirectory()) file=join(file,'index.html');
    response.writeHead(200,{'Content-Type':types[extname(file)]||'application/octet-stream','Cache-Control':'no-store'});
    response.end(await readFile(file));
  } catch {
    if (!response.headersSent) response.writeHead(404);
    response.end();
  }
});
await new Promise((ready,fail)=>server.once('error',fail).listen(0,'127.0.0.1',ready));
root.port=String(server.address().port);
try {
  const shell = (await readFile(join(project,'sw.js'),'utf8')).split('const APP_SHELL = [')[1].split('];')[0];
  const assets=[...shell.matchAll(/['`](\.\/[^'`]+)['`]/g)].map(match=>match[1].replaceAll('${GENERATION}',generation));
  const widgetAssets=['widgets/currently-reading/index.html','widgets/currently-reading/setup.html','dist/widget.js','dist/setup.js'];
  for (const path of [...assets,...widgetAssets]) {
    const response=await fetch(new URL(path,root));
    assert.equal(response.status,200,path);
    assert.ok((await response.arrayBuffer()).byteLength>0,path);
  }
  for (const path of ['docs/phase-3e-release-readiness.md','supabase/operations/phase-3e-baseline.sql',
    'docs/phase-4a-release-runbook.md','supabase/operations/phase-4a-baseline.sql']) {
    assert.equal((await fetch(new URL(path,root))).status,404);
  }
  const browsers=[];
  for (const [label,engine,profile] of [['Chromium',chromium,devices['Desktop Chrome']],['iPhone WebKit',webkit,devices['iPhone 13']]]) {
    const browser=await engine.launch();
    try {
      for (const theme of ['reading-room','terminal']) {
        const context=await browser.newContext({...profile,serviceWorkers:'allow'});
        await context.route('https://**',route=>route.abort());
        await context.addInitScript(value=>localStorage.setItem('reading-room-theme',value),theme);
        const page=await context.newPage();
        const errors=[];
        page.on('pageerror',error=>errors.push(error.message));
        await page.goto(new URL('assets/reading-room-books.svg',root).href);
        await page.evaluate(previous=>caches.open(`reading-room-shell-v${previous}`),Number(generation)-1);
        await page.goto(root.href);
        await page.getByLabel('Email').waitFor({state:'visible'});
        await page.waitForFunction(()=>Boolean(navigator.serviceWorker?.controller),null,{timeout:15000});
        assert.equal(await page.locator('meta[name="reading-room-generation"]').getAttribute('content'),generation);
        assert.equal(await page.locator('html').getAttribute('data-theme'),theme);
        const cache=await page.evaluate(async name=>({
          shells:(await caches.keys()).filter(key=>key.startsWith('reading-room-shell-')),
          urls:(await (await caches.open(name)).keys()).map(request=>request.url)
        }),`reading-room-shell-v${generation}`);
        assert.deepEqual(cache.shells,[`reading-room-shell-v${generation}`]);
        assert.ok(assets.every(path=>cache.urls.includes(new URL(path,root).href)),'Missing precached asset');
        online=false;
        try {
          await page.goto(new URL('?after-network-loss',root).href);
          await page.getByLabel('Email').waitFor({state:'visible'});
        } finally {
          online=true;
        }
        assert.equal(await page.locator('meta[name="reading-room-generation"]').getAttribute('content'),generation);
        assert.deepEqual(errors,[]);
        await context.close();
        browsers.push({browser:label,theme,generation,precache:assets.length,offline:true});
      }
    } finally {
      await browser.close();
    }
  }
  const evidence={archive,sha256,artifactFiles,widgetAssets:widgetAssets.length,browsers};
  await writeFile(join(work,'verified.json'),JSON.stringify(evidence,null,2)+'\n');
  console.log(JSON.stringify(evidence,null,2));
} finally {
  server.closeAllConnections();
  await new Promise(ready=>server.close(ready));
}
