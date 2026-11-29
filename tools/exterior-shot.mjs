// Headless screenshot harness for the airliner exteriors: node tools/exterior-shot.mjs [shot-name ...]
import { createRequire } from 'node:module';
import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { extname, join } from 'node:path';
import { mkdirSync } from 'node:fs';
const require = createRequire(import.meta.url);
const { chromium } = require('/opt/node-tools/node_modules/playwright');
const PORT = 5301;
const T = (q) => q;
const SHOTS = {};
const add = (name, q) => { SHOTS[name] = q; };
for (const [ac, k] of [['corvid-n200', 1], ['albatross-w300', 1.75], ['kestrel-t70', 0.78]]) {
  const tag = ac.split('-')[0];
  const d = (v) => (v * k).toFixed(1);
  const e = (v) => (v * k * 0.72).toFixed(1);  // wide-shot distances
  add(`ext-${tag}-34front`, `ac=${ac}&x=${e(-44)}&y=${e(11)}&z=${e(-48)}&la=0,${d(2)},${d(-2)}&fov=34&n1=0`);
  add(`ext-${tag}-34rear`, `ac=${ac}&x=${e(38)}&y=${e(13)}&z=${e(58)}&la=0,${d(3)},${d(2)}&fov=34&n1=0`);
  add(`ext-${tag}-side`, `ac=${ac}&x=${e(70)}&y=${e(3.5)}&z=0&la=0,${d(2.5)},0&fov=${ac === 'albatross-w300' ? 36 : 30}&n1=0`);
  add(`ext-${tag}-engine`, `ac=${ac}&x=${d(-12)}&y=${d(1.5)}&z=${d(-16)}&la=${d(-5.5)},${d(-1)},${d(-4)}&fov=40&n1=0`);
  add(`ext-${tag}-gear`, `ac=${ac}&x=${d(-14)}&y=${d(1.2)}&z=${d(2)}&la=${d(-4)},${d(-2)},${d(1)}&fov=42&n1=0`);
  add(`ext-${tag}-nosegear`, `ac=${ac}&x=${d(7)}&y=${d(1.4)}&z=${d(-17)}&la=0,${d(-1.5)},${d(-11)}&fov=45&n1=0`);
  add(`ext-${tag}-landing`, `ac=${ac}&air=1&ay=60&flaps=1&spoil=0.6&gear=1&x=${d(-30)}&y=${d(8)}&z=${d(-32)}&la=0,${d(2)},${d(-2)}&fov=36&n1=60&ail=0.5&el=0.3&spd=70`);
  add(`ext-${tag}-wing`, `ac=${ac}&flaps=1&spoil=1&x=${d(-26)}&y=${d(7)}&z=${d(-4)}&la=${d(-10)},${d(0)},${d(2)}&fov=44&n1=0`);
  add(`ext-${tag}-retract`, `ac=${ac}&air=1&ay=60&gear=0.5&x=${d(-22)}&y=${d(-4)}&z=${d(-18)}&la=0,${d(-2)},${d(-4)}&fov=44&n1=60&spd=70`);
  add(`ext-${tag}-night`, `ac=${ac}&night=1&n1=25&x=${d(-40)}&y=${d(8)}&z=${d(-44)}&la=0,${d(2)},${d(-2)}&fov=34&st=0.03`);
}
add('ext-corvid-rev', 'ac=corvid-n200&rev=1&spoil=1&spd=40&x=-14&y=2.2&z=-14&la=-5.8,-1.2,-3&fov=44&n1=70');
add('ext-corvid-cockpit', 'ac=corvid-n200&x=-7&y=3.6&z=-19.5&la=-0.5,1.6,-16&fov=30&n1=0');
add('ext-corvid-root', 'ac=corvid-n200&x=-9&y=3.2&z=-6&la=-2.5,-0.3,1&fov=44&n1=0');
add('ext-corvid-tailclose', 'ac=corvid-n200&x=-9&y=4.5&z=26&la=0,3.5,18&fov=42&n1=0&el=0.5&rud=0.6&trim=0.6');
add('ext-corvid-belly', 'ac=corvid-n200&x=-8&y=0.35&z=-6&la=0,-0.8,1&fov=60&n1=0&gear=1');
const CLOSE = {
  'corvid-n200': { cock: '-7,3.6,-19.5|-0.5,1.6,-16', tail: '-9,5,27|0,4,19', gearside: '-9,-1.2,3|-3.8,-2.4,3', night: '-14,3,-20|-4,0.5,-6', mainwing: '-12,2,2|-8,0.3,3' },
  'albatross-w300': { cock: '-12,6,-37|-1,2.6,-27', tail: '-16,8,48|0,6,40', gearside: '-12,-1.5,4|-5.5,-3.6,3.2', night: '-24,5,-34|-6,0,-8', mainwing: '-18,4,4|-14,1,4' },
  'kestrel-t70': { cock: '-5,2.6,-16.5|-0.3,1.2,-10.8', tail: '-8,6,24|0,5,19', gearside: '-6,-0.8,1|-4,-1.4,-1.8', night: '-10,2.2,-16|-4,0,-4', mainwing: '-9,3.5,2|-7,1.5,0' },
};
for (const [ac, c] of Object.entries(CLOSE)) {
  const tag = ac.split('-')[0];
  const cam = (v) => { const [p, l] = v.split('|'); const [x, y, z] = p.split(','); return `x=${x}&y=${y}&z=${z}&la=${l}`; };
  add(`cl-${tag}-cockpit`, `ac=${ac}&${cam(c.cock)}&fov=32&n1=0`);
  add(`cl-${tag}-tail`, `ac=${ac}&${cam(c.tail)}&fov=42&n1=0&el=0.5&rud=0.6&trim=0.6`);
  add(`cl-${tag}-gearside`, `ac=${ac}&${cam(c.gearside)}&fov=42&n1=0`);
  add(`cl-${tag}-nightclose`, `ac=${ac}&night=1&n1=30&${cam(c.night)}&fov=46&st=0.03`);
  add(`cl-${tag}-mainwing`, `ac=${ac}&${cam(c.mainwing)}&fov=46&n1=0&flaps=1&spoil=1&ail=0.7`);
}
for (const ac of ['corvid-n200', 'albatross-w300', 'kestrel-t70']) add(`stat-${ac.split('-')[0]}`, `ac=${ac}&bare=1&x=-40&y=10&z=-50&la=0,0,0&fov=40&n1=40&night=1&fog=0`);
add('ext-corvid-front', 'ac=corvid-n200&x=0&y=3&z=-40&la=0,0.5,0&fov=30&n1=0');
add('ext-corvid-nose', 'ac=corvid-n200&x=-8&y=2.2&z=-24&la=0,0.4,-16&fov=36&n1=0');
for (const ac of ['albatross-w300', 'kestrel-t70']) for (const v of ['tail-fin', 'wing-left', 'nose-gear', 'belly']) add(`ext-view-${ac.split('-')[0]}-${v}`, `ac=${ac}&view=${v}&w=960&h=540`);
add('ext-view-tail', 'ac=corvid-n200&view=tail-fin&w=960&h=540');
add('ext-view-wing', 'ac=corvid-n200&view=wing-left&w=960&h=540');
add('ext-view-nose', 'ac=corvid-n200&view=nose-gear&w=960&h=540');
add('ext-view-belly', 'ac=corvid-n200&view=belly&w=960&h=540');
add('ext-corvid-inside', 'ac=corvid-n200&inside=1&x=-30&y=8&z=-34&la=0,0,0&fov=36&n1=0');

const only = process.argv.slice(2);
mkdirSync('screenshots', { recursive: true });
// Build the test page with Vite (no dev server => no dev-lock clash with other agents), then serve it statically on port 5301.
const OUT = '/tmp/claude-0/exterior-dist';
await new Promise((res, rej) => {
  const b = spawn('npx', ['vite', 'build', '--config', 'tools/exterior-vite.config.mjs'], { stdio: 'inherit', env: { ...process.env, EXT_OUT: OUT } });
  b.on('exit', (c) => (c === 0 ? res() : rej(new Error('vite build failed'))));
});
const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.map': 'application/json' };
const server = createServer((req, res) => {
  const u = new URL(req.url, 'http://x');
  let p = join(OUT, u.pathname.replace(/^\/tools\//, '/').replace(/^\/+/, ''));
  if (!existsSync(p) || statSync(p).isDirectory()) p = join(OUT, 'tools', u.pathname.split('/').pop());
  if (!existsSync(p)) { res.writeHead(404); res.end('nf'); return; }
  res.writeHead(200, { 'content-type': MIME[extname(p)] ?? 'application/octet-stream' }); res.end(readFileSync(p));
}).listen(PORT);
const kill = () => { try { server.close(); } catch {} };
process.on('exit', kill);
try {
  const browser = await chromium.launch({ args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] });
  for (const [name, q] of Object.entries(SHOTS)) {
    if (only.length && !only.some((o) => name.includes(o))) continue;
    const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
    page.on('console', (m) => { const t = m.text(); if (!t.includes('GPU stall') && !t.includes('[vite]')) console.log(`[${name}]`, t.slice(0, 400)); });
    let failed = null;
    page.on('pageerror', (e) => { failed = e; console.log(`[${name}] PAGEERROR`, (e.stack ?? e.message).slice(0, 800)); });
    const t0 = Date.now();
    await page.goto(`http://localhost:${PORT}/tools/exterior-test.html?${q}`);
    const ready = page.waitForFunction('window.__ready === true', null, { timeout: 170000, polling: 250 });
    await Promise.race([ready, new Promise((_, rej) => { const iv = setInterval(() => { if (failed) { clearInterval(iv); rej(failed); } }, 200); })]).catch((e) => { console.log(`[${name}] FAILED`, e.message); });
    if (failed) { await page.close(); continue; }
    const info = await page.evaluate('window.__info');
    await page.screenshot({ path: `screenshots/${name}.png` });
    console.log(`${name}: ${Date.now() - t0} ms`, JSON.stringify(info));
    await page.close();
  }
  await browser.close();
} finally { kill(); process.exit(0); }
