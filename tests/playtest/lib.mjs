// Shared playtest harness: serves the game, launches Chrome (software GL, as tools/browser-play.mjs),
// plays a step list through real input and saves screenshots. Used by tests/playtest/<persona>.mjs.
//   import { play } from './lib.mjs';
//   await play({ name:'phone', viewport:{width:390,height:844}, mobile:true, steps:[['key','Enter'],['wait',3000],['shot'],['click',700,400]] });
// Steps: key K | click X Y | tap X Y (px) | wait MS | shot | type TEXT. Every step is followed by a PT_SETTLE (default 6 s) settle: software GL renders a frame every few seconds, so inputs land slowly.
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { existsSync, readFileSync, readdirSync, statSync, mkdirSync } from 'node:fs';
import { extname, join, normalize, resolve } from 'node:path';

const dir = resolve(new URL('../..', import.meta.url).pathname);
function findPlaywright() {
  for (const r of [dir, resolve(dir, '..'), ...readdirSync(resolve(dir, '..')).map((d) => resolve(dir, '..', d))]) {
    const p = join(r, 'node_modules', 'playwright-core');
    if (existsSync(p)) return createRequire(join(r, 'package.json'))('playwright-core');
  }
  throw new Error('playwright-core not found');
}
const types = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.ts': 'text/plain', '.json': 'application/json',
  '.png': 'image/png', '.jpg': 'image/jpeg', '.webp': 'image/webp', '.svg': 'image/svg+xml', '.ogg': 'audio/ogg', '.wav': 'audio/wav',
  '.mp3': 'audio/mpeg', '.glb': 'model/gltf-binary', '.ttf': 'font/ttf', '.woff2': 'font/woff2' };

export async function play({ name, viewport, mobile = false, steps, outDir = process.env.PT_OUT || `out/playtest/${name}` }) {
  const { chromium } = findPlaywright();
  const server = createServer((req, res) => {
    const path = normalize(decodeURIComponent(new URL(req.url, 'http://x').pathname)).replace(/^\/+/, '') || 'index.html';
    const parts = path.split('/');
    const file = join(dir, path);
    if (parts.some((p) => p.startsWith('.') || p === '..') || ['tests', 'tools', 'node_modules', 'out'].includes(parts[0]) || !existsSync(file) || !statSync(file).isFile()) { res.writeHead(404).end(); return; }
    res.writeHead(200, { 'content-type': types[extname(file)] ?? 'application/octet-stream' }).end(readFileSync(file));
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const url = `http://127.0.0.1:${server.address().port}/`;
  const browser = await chromium.launch({ channel: 'chrome', headless: true, args: ['--enable-unsafe-swiftshader', '--use-angle=swiftshader', '--enable-features=Vulkan'] });
  const ctx = await browser.newContext({ viewport, isMobile: mobile, hasTouch: mobile, deviceScaleFactor: 1 });
  const page = await ctx.newPage();
  const problems = [];
  const envNoise = /^No available adapters\.$|GL Driver Message/;
  page.on('console', (m) => {
    const platformRoute = /\/api\//.test(m.location()?.url ?? '');
    if ((m.type() === 'error' || m.type() === 'warning') && !envNoise.test(m.text()) && !platformRoute) problems.push(`${m.type()}: ${m.text()}`);
  });
  page.on('pageerror', (e) => problems.push(`pageerror: ${e.message}`));
  mkdirSync(outDir, { recursive: true });
  await page.goto(url, { waitUntil: 'load' });
  const started = await page.waitForFunction(() => {
    const s = document.getElementById('starhermit-status');
    return document.documentElement.dataset.starhermit === 'error' || (s && s.hidden);
  }, null, { timeout: 90000 }).then(() => true, () => false);
  console.log(`started=${started}`);
  await page.waitForTimeout(8000); // same settle as tools/browser-play.mjs
  let n = 0;
  const t0 = Date.now();
  for (const [op, a, b] of steps) {
    if (op === 'key') { await page.keyboard.down(a); await page.waitForTimeout(120); await page.keyboard.up(a); }
    else if (op === 'click') await page.mouse.click(a, b);
    else if (op === 'move') await page.mouse.move(a, b);
    else if (op === 'tap') await page.touchscreen.tap(a, b);
    else if (op === 'type') await page.keyboard.type(a);
    else if (op === 'wait') { await page.waitForTimeout(a); continue; }
    else if (op === 'shot') {
      const f = join(outDir, `${String(n++).padStart(2, '0')}.png`);
      await page.screenshot({ path: f, timeout: 120000 }).then(() => console.log('shot', f, Math.round((Date.now() - t0) / 1000) + 's'), (e) => console.log('shot failed', e.message.split('\n')[0]));
      continue;
    }
    await page.waitForTimeout(Number(process.env.PT_SETTLE || 4000));
  }
  console.log('state=' + (await page.evaluate(() => document.documentElement.dataset.starhermit ?? '')));
  if (problems.length) console.log('problems=' + problems.join(' | '));
  else console.log('problems=none');
  await browser.close();
  server.close();
}
