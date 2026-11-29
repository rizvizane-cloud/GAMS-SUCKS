// Renders a colour-coded top-down map of the procedural heightfield to screenshots/heightmap.png
// usage: node tools/heightmap.mjs [halfSizeKm=60] [px=900] [cx=0] [cz=0]
import { createServer } from 'vite';
import zlib from 'node:zlib';
import fs from 'node:fs';
const half = (+process.argv[2] || 60) * 1000, px = +process.argv[3] || 900;
const cx = (+process.argv[4] || 0) * 1000, cz = (+process.argv[5] || 0) * 1000;
const vite = await createServer({ server: { middlewareMode: true }, appType: 'custom', logLevel: 'error' });
const hf = await vite.ssrLoadModule('/src/world/heightfield.ts');
const prov = hf.createTerrainProvider(1337);
const H = prov.heightfield;
const rgba = Buffer.alloc(px * px * 3);
const lc = hf.newLandcover();
let mn = 1e9, mx = -1e9;
const nrm = { x: 0, y: 1, z: 0 };
for (let j = 0; j < px; j++) for (let i = 0; i < px; i++) {
  const x = cx + (i / px - 0.5) * 2 * half, z = cz + (j / px - 0.5) * 2 * half;
  const h = H.heightAt(x, z);
  mn = Math.min(mn, h); mx = Math.max(mx, h);
  const e = half * 2 / px;
  const hl = H.heightAt(x - e, z), hr = H.heightAt(x + e, z), hu = H.heightAt(x, z - e), hd = H.heightAt(x, z + e);
  const sx = (hl - hr) / (2 * e), sz = (hu - hd) / (2 * e);
  const shade = Math.max(0.2, Math.min(1.4, 0.7 + 4 * (-sx * 0.6 + -sz * 0.8) / 1));
  let c;
  if (h <= 0) { const d = Math.min(1, -h / 120); c = [20 - d * 10, 90 - d * 50, 160 - d * 70]; }
  else {
    const ny = 1 / Math.sqrt(1 + sx * sx + sz * sz);
    H.landcover(x, z, h, ny, lc);
    c = [0, 0, 0];
    const cols = { g: [70, 120, 45], d: [140, 105, 70], r: [120, 115, 110], s: [240, 245, 250] };
    for (const k of ['g', 'd', 'r', 's']) { const w = { g: lc.grass, d: lc.dirt, r: lc.rock, s: lc.snow }[k]; for (let q = 0; q < 3; q++) c[q] += cols[k][q] * w; }
    c = c.map((v) => v * (1 - lc.forest * 0.45));
    c = c.map((v) => v * shade);
  }
  const o = (j * px + i) * 3; rgba[o] = Math.min(255, c[0]); rgba[o + 1] = Math.min(255, c[1]); rgba[o + 2] = Math.min(255, c[2]);
}
// PNG encode
const raw = Buffer.alloc((px * 3 + 1) * px);
for (let j = 0; j < px; j++) { raw[j * (px * 3 + 1)] = 0; rgba.copy(raw, j * (px * 3 + 1) + 1, j * px * 3, (j + 1) * px * 3); }
const crcT = new Uint32Array(256); for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; crcT[n] = c >>> 0; }
const crc = (b) => { let c = 0xffffffff; for (const v of b) c = crcT[(c ^ v) & 255] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
const chunk = (t, d) => { const l = Buffer.alloc(4); l.writeUInt32BE(d.length); const td = Buffer.concat([Buffer.from(t), d]); const cr = Buffer.alloc(4); cr.writeUInt32BE(crc(td)); return Buffer.concat([l, td, cr]); };
const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(px, 0); ihdr.writeUInt32BE(px, 4); ihdr[8] = 8; ihdr[9] = 2;
fs.mkdirSync('screenshots', { recursive: true });
fs.writeFileSync('screenshots/heightmap.png', Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]));
console.log('range', mn.toFixed(0), mx.toFixed(0));
await vite.close();
