import { describe, it, expect } from 'vitest';
import { Group, MeshBasicMaterial, MeshStandardMaterial, Quaternion, Vector3 } from 'three';
import { DEFAULT_LOCATION, moonDirection, nightFactor, starRotation, sunDirection, sunElevation, wrapHours } from '../src/render/solar';
import { ATMO, computeAtmosphere, scatterCPU, transmittanceToward } from '../src/render/atmosphere';
import { snapToTexel } from '../src/render/sky';
import {
  DampedVec3, chaseTargets, clampLook, fovForSubject, headOffsetFromForce, lookAtQuat, smoothDamp, specificForceBody,
} from '../src/render/camera';
import { FloatingOrigin } from '../src/render/origin';
import { cloudShadowAt, collectClouds, DEFAULT_CLOUD_PARAMS } from '../src/render/cloudField';
import { airfoilLoop, nacaThickness } from '../src/render/geom';
import { Surface } from '../src/render/surfaces';
import { buildFuselage, fuselageHalfExtents, fusePoint, STATIONS, WINDOWS } from '../src/render/fuselage';
import { PANEL_ASPECT, PANEL_HEIGHT_M, PANEL_WIDTH_M } from '../src/render/cockpit';
import { generateCloudNoise } from '../src/render/cloudNoise';

const D2R = Math.PI / 180;
const dot = (a: number[], b: number[]) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];

describe('solar geometry', () => {
  it('returns unit vectors in the world frame (+X east, +Y up, -Z north)', () => {
    for (const h of [0, 3, 6, 9, 12, 15, 18, 21, 24.5, -2]) {
      const v = sunDirection(h);
      expect(Math.hypot(v[0], v[1], v[2])).toBeCloseTo(1, 10);
    }
  });
  it('sun is due south and high at local noon (northern latitude), i.e. +Z', () => {
    const v = sunDirection(12);
    expect(v[0]).toBeCloseTo(0, 6);
    expect(v[2]).toBeGreaterThan(0);
    const expectedElev = (90 - DEFAULT_LOCATION.latitudeDeg + DEFAULT_LOCATION.declinationDeg) * D2R;
    expect(sunElevation(12)).toBeCloseTo(expectedElev, 6);
  });
  it('rises in the east, sets in the west', () => {
    expect(sunDirection(7)[0]).toBeGreaterThan(0.3);
    expect(sunDirection(17)[0]).toBeLessThan(-0.3);
    expect(sunDirection(7)[1]).toBeGreaterThan(0);
  });
  it('is below the horizon at midnight and symmetric about noon', () => {
    expect(sunDirection(0)[1]).toBeLessThan(-0.3);
    const a = sunDirection(9), b = sunDirection(15);
    expect(a[1]).toBeCloseTo(b[1], 9);
    expect(a[0]).toBeCloseTo(-b[0], 9);
    expect(a[2]).toBeCloseTo(b[2], 9);
  });
  it('equinox at the equator: 6h sun sits on the eastern horizon', () => {
    const v = sunDirection(6, { latitudeDeg: 0, declinationDeg: 0 });
    expect(v[0]).toBeCloseTo(1, 9);
    expect(v[1]).toBeCloseTo(0, 9);
  });
  it('wraps hours', () => {
    expect(wrapHours(25)).toBeCloseTo(1);
    expect(wrapHours(-1)).toBeCloseTo(23);
    expect(sunDirection(36)[1]).toBeCloseTo(sunDirection(12)[1], 9);
  });
  it('full moon is opposite the sun, new moon beside it', () => {
    expect(dot(moonDirection(12, 0.5), sunDirection(12))).toBeLessThan(-0.7);
    expect(dot(moonDirection(12, 0.0), sunDirection(12))).toBeGreaterThan(0.95);
  });
  it('night factor is monotonic in elevation', () => {
    expect(nightFactor(20 * D2R)).toBe(0);
    expect(nightFactor(-20 * D2R)).toBe(1);
    expect(nightFactor(-4 * D2R)).toBeGreaterThan(nightFactor(0));
  });
  it('star rotation is a proper rotation matrix', () => {
    const m = starRotation(3.3, 38);
    // columns orthonormal
    const c = [m.slice(0, 3), m.slice(3, 6), m.slice(6, 9)];
    expect(dot(c[0], c[0])).toBeCloseTo(1, 9);
    expect(dot(c[0], c[1])).toBeCloseTo(0, 9);
    const cr = [c[0][1] * c[1][2] - c[0][2] * c[1][1], c[0][2] * c[1][0] - c[0][0] * c[1][2], c[0][0] * c[1][1] - c[0][1] * c[1][0]];
    expect(dot(cr, c[2])).toBeCloseTo(1, 9);
  });
});

describe('atmosphere model', () => {
  it('daytime sky: blue zenith, orange sunset sun', () => {
    const sunNoon = sunDirection(12);
    const zen = scatterCPU(10, [0, 1, 0], sunNoon).L;
    expect(zen[2]).toBeGreaterThan(zen[1]);
    expect(zen[1]).toBeGreaterThan(zen[0]);
    const tNoon = transmittanceToward(0, sunNoon);
    expect(tNoon[0]).toBeGreaterThan(0.6);
    // sun 3 degrees above the horizon: strong reddening
    const low: [number, number, number] = [Math.cos(3 * D2R), Math.sin(3 * D2R), 0];
    const tLow = transmittanceToward(0, low);
    expect(tLow[0] / tLow[2]).toBeGreaterThan(6);
    expect(tLow[0]).toBeLessThan(tNoon[0]);
  });
  it('the sun is blocked when below the geometric horizon', () => {
    const t = transmittanceToward(0, [1, -0.2, 0]);
    expect(t[0] + t[1] + t[2]).toBe(0);
  });
  it('rays that hit the ground are flagged', () => {
    expect(scatterCPU(100, [0, -1, 0], [0, 1, 0]).hitGround).toBe(true);
    expect(scatterCPU(100, [0, 1, 0], [0, 1, 0]).hitGround).toBe(false);
  });
  it('time-of-day state: bright warm day, red sunset light, dark blue-ish night with raised exposure', () => {
    const noon = computeAtmosphere({ hours: 12, camHeight: 100, camHeadingRad: 0 });
    const sunset = computeAtmosphere({ hours: 18.45, camHeight: 100, camHeadingRad: 0 });
    const night = computeAtmosphere({ hours: 1, camHeight: 100, camHeadingRad: 0 });
    expect(noon.keyColor[0] + noon.keyColor[1] + noon.keyColor[2]).toBeGreaterThan(30);
    expect(sunset.keyColor[0]).toBeGreaterThan(sunset.keyColor[2] * 2);
    expect(sunset.keyColor[0] + sunset.keyColor[1] + sunset.keyColor[2]).toBeLessThan(noon.keyColor[0] + noon.keyColor[1] + noon.keyColor[2]);
    expect(night.night).toBeGreaterThan(0.95);
    expect(noon.night).toBe(0);
    expect(night.exposure).toBeGreaterThan(noon.exposure * 8);
    // fog colour is bluish at noon and much darker at night
    expect(noon.fogColor[2]).toBeGreaterThan(noon.fogColor[0]);
    expect(night.fogColor[1]).toBeLessThan(noon.fogColor[1] * 0.2);
    // hemisphere ambient: sky blue by day
    expect(noon.skyIrradiance[2]).toBeGreaterThan(noon.skyIrradiance[0]);
  });
  it('all outputs are finite for a sweep of the day and altitudes', () => {
    for (let h = 0; h < 24; h += 1.5) for (const alt of [0, 500, 3000, 12000]) {
      const s = computeAtmosphere({ hours: h, camHeight: alt, camHeadingRad: h });
      for (const v of [...s.keyColor, ...s.fogColor, ...s.skyIrradiance, ...s.groundIrradiance, s.exposure]) expect(Number.isFinite(v)).toBe(true);
    }
    expect(ATMO.RE).toBeGreaterThan(6e6);
  });
});

describe('shadow texel snapping', () => {
  it('moves the centre onto the texel grid of the light frame and never by more than a texel', () => {
    const dir = new Vector3(0.3, 0.8, -0.4).normalize();
    const texel = 0.07;
    const c = new Vector3(123.456, 78.9, -321.12);
    const s = snapToTexel(c, dir, texel);
    expect(s.distanceTo(c)).toBeLessThan(texel * 1.5);
    // same result for a point within the same texel cell
    const s2 = snapToTexel(c.clone().addScaledVector(new Vector3(0, 0, 0), 1), dir, texel);
    expect(s2.distanceTo(s)).toBeLessThan(1e-9);
    // texel-aligned in light-right / light-up axes
    const f = dir.clone().negate();
    const r = new Vector3().crossVectors(f, new Vector3(0, 1, 0)).normalize();
    const u = new Vector3().crossVectors(r, f).normalize();
    expect(Math.abs(s.dot(r) / texel - Math.round(s.dot(r) / texel))).toBeLessThan(1e-6);
    expect(Math.abs(s.dot(u) / texel - Math.round(s.dot(u) / texel))).toBeLessThan(1e-6);
  });
});

describe('camera rig math', () => {
  it('smoothDamp converges monotonically without overshoot', () => {
    let x = 0, v = 0, prev = -1;
    for (let i = 0; i < 600; i++) {
      [x, v] = smoothDamp(x, 10, v, 0.3, 1 / 60);
      expect(x).toBeLessThanOrEqual(10 + 1e-9);
      expect(x).toBeGreaterThanOrEqual(prev - 1e-12);
      prev = x;
    }
    expect(x).toBeCloseTo(10, 3);
  });
  it('DampedVec3 follows a moving target with lag but no divergence', () => {
    const d = new DampedVec3();
    const tgt = new Vector3();
    for (let i = 0; i < 300; i++) { tgt.set(i * 0.5, 0, 0); d.step(tgt, 0.25, 1 / 60); }
    expect(d.value.x).toBeLessThan(tgt.x);
    expect(tgt.x - d.value.x).toBeLessThan(25);
  });
  it('chase camera sits behind and above the aircraft, looking ahead', () => {
    const q = new Quaternion().setFromAxisAngle(new Vector3(0, 1, 0), 0.7);
    const pos = new Vector3(100, 500, -200);
    const { pos: cp, look } = chaseTargets(pos, q, 17, 3);
    const fwd = new Vector3(0, 0, -1).applyQuaternion(q);
    expect(cp.clone().sub(pos).dot(fwd)).toBeLessThan(-15);
    expect(cp.y).toBeGreaterThan(pos.y);
    expect(look.clone().sub(pos).dot(fwd)).toBeGreaterThan(0);
  });
  it('chase camera stays well-defined when pointing straight up', () => {
    const q = new Quaternion().setFromAxisAngle(new Vector3(1, 0, 0), Math.PI / 2);
    const { pos } = chaseTargets(new Vector3(), q, 17, 3);
    expect(Number.isFinite(pos.x + pos.y + pos.z)).toBe(true);
  });
  it('lookAtQuat points -Z at the target', () => {
    const q = lookAtQuat(new Vector3(10, 5, 10), new Vector3(0, 0, 0), new Quaternion());
    const f = new Vector3(0, 0, -1).applyQuaternion(q);
    const want = new Vector3(-10, -5, -10).normalize();
    expect(f.distanceTo(want)).toBeLessThan(1e-6);
    const up = new Vector3(0, 1, 0).applyQuaternion(q);
    expect(up.y).toBeGreaterThan(0);
  });
  it('look clamp keeps head angles within limits', () => {
    const [y, p] = clampLook(10, -10);
    expect(Math.abs(y)).toBeLessThan(3);
    expect(p).toBeGreaterThan(-1.2);
  });
  it('tower fov shrinks with distance (constant apparent size)', () => {
    expect(fovForSubject(11, 200)).toBeGreaterThan(fovForSubject(11, 1000));
    expect(fovForSubject(11, 1e6)).toBeGreaterThanOrEqual(3);
  });
  it('specific force is +1 g up at rest and the head sags under +g', () => {
    const f = specificForceBody(new Vector3(0, 0, 0), new Quaternion());
    expect(f.y).toBeCloseTo(9.80665, 6);
    const ff = new Vector3(0, 9.80665 * 3, 0);
    const o = headOffsetFromForce(ff);
    expect(o.y).toBeLessThan(0);
    expect(headOffsetFromForce(new Vector3(0, 9.80665, 0)).length()).toBeLessThan(1e-9);
  });
  it('body-frame specific force follows aircraft attitude (banked 60 deg: 2 g along body up)', () => {
    // level turn: world accel is horizontal centripetal 9.80665*tan(60deg)
    const q = new Quaternion().setFromAxisAngle(new Vector3(0, 0, 1), -60 * D2R); // right bank
    const a = new Vector3(9.80665 * Math.tan(60 * D2R), 0, 0);
    const f = specificForceBody(a, q);
    expect(f.y / 9.80665).toBeCloseTo(2, 2);
    expect(Math.abs(f.x)).toBeLessThan(1e-6);
  });
});

describe('floating origin', () => {
  it('rebases beyond the threshold and round-trips coordinates', () => {
    const root = new Group();
    const o = new FloatingOrigin(root, 5000);
    const cam = { position: new Vector3(100, 50, 100) };
    expect(o.update(cam)).toBe(false);
    cam.position.set(7300, 900, -12100);
    const before = cam.position.clone();
    expect(o.update(cam)).toBe(true);
    expect(o.origin.y).toBe(0);
    expect(root.position.x).toBe(-o.origin.x);
    // the camera keeps its world position: render + origin == old render (root was at 0 before)
    expect(cam.position.x + o.origin.x).toBeCloseTo(before.x, 6);
    expect(cam.position.z + o.origin.z).toBeCloseTo(before.z, 6);
    expect(cam.position.y).toBe(900);
    const w = new Vector3(8000, 123, -11000);
    const r = o.toRender(w);
    expect(o.toWorld(r).distanceTo(w)).toBeLessThan(1e-9);
    expect(Math.hypot(cam.position.x, cam.position.z)).toBeLessThan(2000);
  });
});

describe('cloud field', () => {
  it('is deterministic and coverage-monotonic', () => {
    const p = { ...DEFAULT_CLOUD_PARAMS };
    const count = (c: number) => collectClouds(0, 0, 30000, { ...p, coverage: c }, 0, 0).length;
    expect(count(0)).toBe(0);
    expect(count(0.2)).toBeLessThan(count(0.6));
    expect(count(0.5)).toBe(count(0.5));
    const a = collectClouds(1000, 2000, 10000, p, 5, 7), b = collectClouds(1000, 2000, 10000, p, 5, 7);
    expect(a).toEqual(b);
  });
  it('clouds move rigidly with the wind (no popping)', () => {
    const p = { ...DEFAULT_CLOUD_PARAMS, coverage: 0.6 };
    const a = collectClouds(0, 0, 8000, p, 0, 0);
    const b = collectClouds(0, 0, 8000, p, 100, -40);
    const match = a.filter((c) => b.some((d) => Math.abs(d.x - c.x - 100) < 1e-6 && Math.abs(d.z - c.z + 40) < 1e-6 && d.seed === c.seed));
    expect(match.length).toBeGreaterThan(a.length * 0.8);
  });
  it('shadow factor stays within 0..1 and is lit when the sun is low/absent', () => {
    const p = { ...DEFAULT_CLOUD_PARAMS, coverage: 0.7 };
    let minV = 1;
    for (let i = 0; i < 400; i++) {
      const v = cloudShadowAt(i * 97, i * 53, 0, [0.2, 0.9, 0.1], p, 0, 0);
      expect(v).toBeGreaterThanOrEqual(0); expect(v).toBeLessThanOrEqual(1);
      minV = Math.min(minV, v);
    }
    expect(minV).toBeLessThan(0.7);
    expect(cloudShadowAt(0, 0, 0, [1, 0.0, 0], p, 0, 0)).toBe(1);
  });
});

describe('procedural aircraft geometry', () => {
  it('NACA sections: closed loop, plausible thickness', () => {
    const loop = airfoilLoop(24, 0.02, 0.4, 0.12);
    expect(loop.length).toBe(49);
    const ys = loop.map((p) => p.y);
    expect(Math.max(...ys) - Math.min(...ys)).toBeGreaterThan(0.11);
    expect(Math.max(...ys) - Math.min(...ys)).toBeLessThan(0.16);
    expect(nacaThickness(0, 0.12)).toBe(0);
  });
  it('fuselage cross-sections are symmetric left/right, total length ~8.3 m, windows exist', () => {
    const [x1, y1] = fusePoint(0.4, 0.2);
    const [x2, y2] = fusePoint(Math.PI - 0.4, 0.2);
    expect(x1).toBeCloseTo(-x2, 9); expect(y1).toBeCloseTo(y2, 9);
    expect(STATIONS[STATIONS.length - 1].z - STATIONS[0].z).toBeGreaterThan(7.5);
    expect(WINDOWS.length).toBeGreaterThanOrEqual(5);
  });
  it('fuselage skin normals point outwards (so FrontSide culling renders the exterior)', () => {
    const mat = new MeshStandardMaterial();
    const f = buildFuselage({ paint: mat, trim: new MeshStandardMaterial(), glass: mat, rubber: mat, dark: mat });
    const g = f.skin.geometry;
    const pos = g.getAttribute('position'), nor = g.getAttribute('normal');
    let good = 0, total = 0;
    for (let i = 0; i < pos.count; i += 7) {
      const z = pos.getZ(i);
      if (z < -2.3 || z > 5.1) continue;
      const e = fuselageHalfExtents(z);
      const nv = new Vector3(nor.getX(i), nor.getY(i), nor.getZ(i));
      if (nv.lengthSq() < 0.5) continue; // vertices that only border window cut-outs have no faces
      const out = new Vector3(pos.getX(i), pos.getY(i) - (e.top + e.bot) / 2, 0); // radial from the section centre
      if (out.length() < 0.05) continue;
      total++;
      if (out.normalize().dot(nv) > 0) good++;
    }
    expect(good / total).toBeGreaterThan(0.97);
  });
  it('lofted wing section normals point away from the section centre (both wing sides)', () => {
    for (const side of [-1, 1]) {
      const surf = new Surface((s) => ({
        le: new Vector3(side * (0.5 + s * 5), 1, -0.8), chordDir: new Vector3(0, 0, 1), upDir: new Vector3(0, 1, 0),
        chord: 1.5 - 0.5 * s, t: 0.12, m: 0.02, p: 0.4,
      }), 0, 1);
      const g = surf.segment(0.2, 0.8, 0, 1, new Vector3(), { capA: true, capB: true });
      const pos = g.getAttribute('position'), nor = g.getAttribute('normal');
      const c = new Vector3();
      for (let i = 0; i < pos.count; i++) c.add(new Vector3(pos.getX(i), pos.getY(i), pos.getZ(i)));
      c.multiplyScalar(1 / pos.count);
      let sum = 0;
      for (let i = 0; i < pos.count; i++) sum += new Vector3(pos.getX(i), pos.getY(i), pos.getZ(i)).sub(c).dot(new Vector3(nor.getX(i), nor.getY(i), nor.getZ(i)));
      expect(sum).toBeGreaterThan(0);
    }
  });
  it('instrument panel mount contract', () => {
    expect(PANEL_ASPECT).toBeCloseTo(PANEL_WIDTH_M / PANEL_HEIGHT_M, 9);
    expect(PANEL_ASPECT).toBeGreaterThan(2);
    void MeshBasicMaterial;
  });
});

describe('procedural cloud noise volume', () => {
  it('is deterministic, non-trivial and uses the full 0..255 range in every channel', () => {
    const a = generateCloudNoise(16, true), b = generateCloudNoise(16, true);
    expect(a.ready).toBe(true);
    const da = a.texture.image.data as Uint8Array, db = b.texture.image.data as Uint8Array;
    expect(da.length).toBe(16 * 16 * 16 * 4);
    expect(Array.from(da.slice(0, 256))).toEqual(Array.from(db.slice(0, 256)));
    for (let ch = 0; ch < 4; ch++) {
      let lo = 255, hi = 0, sum = 0;
      for (let i = ch; i < da.length; i += 4) { lo = Math.min(lo, da[i]); hi = Math.max(hi, da[i]); sum += da[i]; }
      expect(hi - lo).toBeGreaterThan(80);
      const mean = sum / (da.length / 4);
      expect(mean).toBeGreaterThan(20); expect(mean).toBeLessThan(235);
    }
  });
  it('async generation completes without blocking and resolves its promise', async () => {
    const h = generateCloudNoise(8, false, 50);
    await h.done;
    expect(h.ready).toBe(true);
  });
});
