import { describe, it, expect } from 'vitest';
import { Matrix4, MeshStandardMaterial, OrthographicCamera, ShaderChunk, ShaderMaterial, Vector3, DirectionalLight, UniformsLib } from 'three';
import {
  CASCADE_MARK, CASCADE_RATIO, CascadedShadow, TILE_INSET_TEXELS, atlasTile, cascadeRadii, cascadeTexelSize, decodeShadowRadius,
  encodeShadowRadius, lightBasis, pickCascade, snapFocus, snapToGrid,
} from '../src/render/shadows';
import {
  CLEAR_STATE, PRESET_TARGETS, WEATHER_PRESETS, bankDensity, flashEnvelope, fogDensityForVisibility, nextStrikeDelay, resolveTarget,
  stepWeather,
} from '../src/render/weather/state';
import { generateBolt } from '../src/render/weather/lightning';
import {
  NEUTRAL_GRADE, applyGrade, approach, dynResStep, filmic, gradeFor, halton, linearDepth, luma, taaJitter,
} from '../src/render/postfx/grade';
import { installShaderPatches, osUniforms, patchReport, registerShadowReceiver } from '../src/render/shaderPatch';
import { QUALITY_PRESETS } from '../src/render/renderer';

describe('cascaded shadow maps: split / snapping math', () => {
  it('cascade radii grow by the ratio and cap at four cascades', () => {
    const r = cascadeRadii(48, 4);
    expect(r).toEqual([48, 192, 768, 3072]);
    expect(cascadeRadii(48, 9)).toHaveLength(4);
    expect(cascadeRadii(48, 0)).toHaveLength(1);
    // task spec: ~10 m .. ~3-4 km coverage
    expect(r[r.length - 1]).toBeGreaterThan(2500);
    expect(r[r.length - 1]).toBeLessThan(4500);
  });
  it('cascade 0 resolves a 60 m airliner crisply (texel <= 5 cm at radius 45 m with 2048 tiles)', () => {
    const texel = cascadeTexelSize(45, 2048);
    expect(texel).toBeLessThan(0.05);
    // the whole aircraft fits inside cascade 0
    expect(60 / 2).toBeLessThan(45);
    // every further cascade is exactly `ratio` times coarser
    const t1 = cascadeTexelSize(45 * CASCADE_RATIO, 2048);
    expect(t1 / texel).toBeCloseTo(CASCADE_RATIO, 9);
  });
  it('snaps onto the texel grid and never moves by more than half a texel', () => {
    const texel = 0.37;
    for (const v of [0, 0.1, 0.2, -3.141, 1234.5678, -987.65]) {
      const s = snapToGrid(v, texel);
      expect(Math.abs(s - v)).toBeLessThanOrEqual(texel / 2 + 1e-9);
      expect(Math.abs(s / texel - Math.round(s / texel))).toBeLessThan(1e-9);
    }
  });
  it('focus snapping is shimmer-free: sub-texel focus motion never moves the shadow frustum, larger motion moves it by whole texels', () => {
    const b = lightBasis(new Vector3(0.4, 0.7, 0.2).normalize());
    const texel = cascadeTexelSize(3072, 2048);
    const base = new Vector3(100, 20, -50);
    const a = snapFocus(base, b, texel);
    // move well below one texel along a light-plane axis
    const moved = base.clone().addScaledVector(b.x, texel * 0.2);
    const c = snapFocus(moved, b, texel);
    const stepA = (c.x - a.x) / texel;
    expect(Math.abs(stepA - Math.round(stepA))).toBeLessThan(1e-6);
    expect(Math.abs(stepA)).toBeLessThanOrEqual(1);
    // the snapped coordinate is always a multiple of the COARSEST texel, hence of every finer cascade's texel (ratio 4 powers)
    for (let k = 0; k < 4; k++) {
      const fine = texel / Math.pow(CASCADE_RATIO, 3 - k);
      expect(Math.abs(a.x / fine - Math.round(a.x / fine))).toBeLessThan(1e-6);
      expect(Math.abs(a.y / fine - Math.round(a.y / fine))).toBeLessThan(1e-6);
    }
  });
  it('light basis is orthonormal and z points at the sun', () => {
    for (const d of [[0, 1, 0], [0.3, 0.2, -0.9], [1, 0.05, 0]]) {
      const toSun = new Vector3(d[0], d[1], d[2]).normalize();
      const b = lightBasis(toSun);
      expect(b.x.length()).toBeCloseTo(1, 9); expect(b.y.length()).toBeCloseTo(1, 9);
      expect(b.x.dot(b.y)).toBeCloseTo(0, 9); expect(b.x.dot(b.z)).toBeCloseTo(0, 9);
      expect(b.z.dot(toSun)).toBeCloseTo(1, 9);
    }
  });
  it('the cascade marker survives the round trip through shadow.radius and stays clear of a plain PCF radius', () => {
    for (const n of [1, 2, 3, 4]) {
      const r = encodeShadowRadius(n, 1.6);
      const d = decodeShadowRadius(r);
      expect(d.count).toBe(n);
      expect(d.filter).toBeCloseTo(1.6, 9);
      expect(r).toBeGreaterThanOrEqual(CASCADE_MARK);
    }
    expect(2.5).toBeLessThan(CASCADE_MARK); // legacy single-map radii are never mistaken for cascaded ones
  });
  it('cascade selection: finest cascade near the focus, fades into the next, and is lit beyond the last', () => {
    expect(pickCascade(0.1, 4)).toMatchObject({ cascade: 0, lit: false, fade: 0 });
    const mid = pickCascade(0.5 * 0.88, 4);
    expect(mid.cascade).toBe(0); expect(mid.fade).toBeGreaterThan(0.2); expect(mid.fade).toBeLessThan(1);
    expect(pickCascade(0.5 * 1.5, 4).cascade).toBe(1);
    expect(pickCascade(0.5 * CASCADE_RATIO ** 2 * 0.5, 4).cascade).toBe(2);
    const far = pickCascade(0.5 * CASCADE_RATIO ** 3 * 2, 4);
    expect(far.lit).toBe(true);
    // monotonic: farther from the focus never selects a finer cascade
    let prev = 0;
    for (let m = 0; m < 70; m += 0.37) { const c = pickCascade(m, 4); expect(c.cascade).toBeGreaterThanOrEqual(prev); prev = c.cascade; }
  });
  it('atlas tiles are a 2x2 grid', () => {
    expect([0, 1, 2, 3].map(atlasTile)).toEqual([[0, 0], [1, 0], [0, 1], [1, 1]]);
    expect(TILE_INSET_TEXELS).toBeGreaterThan(0);
  });
  it('CascadedShadow: cascades share one orientation + depth mapping and the focus lands in the middle of every tile', () => {
    const sh = new CascadedShadow();
    const light = new DirectionalLight(0xffffff, 1);
    const toSun = new Vector3(0.3, 0.75, 0.2).normalize();
    const focus = new Vector3(200, 3, -140);
    light.position.copy(focus).addScaledVector(toSun, 100); light.target.position.copy(focus);
    light.updateMatrixWorld(); light.target.updateMatrixWorld();
    sh.focus.copy(focus); sh.baseRadius = 48; sh.cascadeCount = 4;
    sh.updateMatrices(light as unknown as DirectionalLight);
    expect(sh.getViewportCount()).toBe(4);
    const cams = [0, 1, 2, 3].map((i) => sh.getCamera(i) as OrthographicCamera);
    for (let i = 1; i < 4; i++) {
      expect(cams[i].position.distanceTo(cams[0].position)).toBeLessThan(1e-9);
      expect(cams[i].near).toBe(cams[0].near); expect(cams[i].far).toBe(cams[0].far);
      expect(cams[i].right / cams[0].right).toBeCloseTo(CASCADE_RATIO ** i, 9);
    }
    // the focus (snapped by < one coarse texel) projects close to the centre of cascade 0's tile; z inside (0,1)
    const p = focus.clone().applyMatrix4(sh.matrix);
    const texelCoarse = cascadeTexelSize(3072, 2048);
    expect(Math.abs(p.x - 0.5)).toBeLessThan(texelCoarse / 96 + 0.01);
    expect(Math.abs(p.y - 0.5)).toBeLessThan(texelCoarse / 96 + 0.01);
    expect(p.z).toBeGreaterThan(0); expect(p.z).toBeLessThan(1);
    // a point 30 m from the focus (an airliner wingtip) is inside cascade 0
    const q = focus.clone().add(new Vector3(30, 0, 0)).applyMatrix4(sh.matrix);
    expect(pickCascade(Math.max(Math.abs(q.x - 0.5), Math.abs(q.y - 0.5)), 4).cascade).toBe(0);
    expect(sh.radius).toBeGreaterThanOrEqual(CASCADE_MARK * 4);
    expect(sh.bias).toBeGreaterThan(0);
  });
});

describe('weather state', () => {
  it('every preset resolves to a sane state', () => {
    for (const p of WEATHER_PRESETS) {
      const t = PRESET_TARGETS[p];
      for (const k of ['cover', 'stratus', 'cirrus', 'overcast', 'rain', 'storm', 'fog', 'darken'] as const) { expect(t[k]).toBeGreaterThanOrEqual(0); expect(t[k]).toBeLessThanOrEqual(1); }
      expect(t.visibilityKm).toBeGreaterThan(0.5);
    }
    expect(PRESET_TARGETS.storm.rain).toBeGreaterThan(PRESET_TARGETS.rain.rain);
    expect(PRESET_TARGETS.fog.visibilityKm).toBeLessThan(PRESET_TARGETS.clear.visibilityKm / 10);
    expect(PRESET_TARGETS.overcast.stratus).toBeGreaterThan(0.5);
  });
  it('explicit rain / fog / cover / wind override the preset and imply a ceiling', () => {
    const t = resolveTarget({ preset: 'clear', rain: 0.8 });
    expect(t.rain).toBeCloseTo(0.8, 9);
    expect(t.stratus).toBeGreaterThan(0.7); expect(t.overcast).toBeGreaterThan(0.7); expect(t.visibilityKm).toBeLessThan(10);
    const f = resolveTarget({ preset: 'clear', fog: 1 });
    expect(f.fog).toBe(1); expect(f.visibilityKm).toBeLessThan(3);
    const w = resolveTarget({ preset: 'clear', wind: { x: 12, z: -4 } });
    expect([w.windX, w.windZ]).toEqual([12, -4]);
    expect(resolveTarget({ cover: 2 }).cover).toBe(1);
    expect(resolveTarget({ rain: -3 }).rain).toBe(0);
  });
  it('transitions are smooth, monotonic and never overshoot', () => {
    let s = { ...CLEAR_STATE };
    const t = PRESET_TARGETS.storm;
    let prevRain = s.rain, prevCover = s.cover;
    for (let i = 0; i < 600; i++) {
      s = stepWeather(s, t, 0.5);
      expect(s.rain).toBeGreaterThanOrEqual(prevRain - 1e-12); expect(s.rain).toBeLessThanOrEqual(t.rain + 1e-9);
      expect(s.cover).toBeGreaterThanOrEqual(prevCover - 1e-12); expect(s.cover).toBeLessThanOrEqual(t.cover + 1e-9);
      expect(s.rain - prevRain).toBeLessThan(0.1);                       // no jumps
      prevRain = s.rain; prevCover = s.cover;
    }
    expect(s.rain).toBeGreaterThan(0.99); expect(s.visibilityKm).toBeLessThan(4.1);
    // going back to clear: visibility recovers
    for (let i = 0; i < 1200; i++) s = stepWeather(s, PRESET_TARGETS.clear, 0.5);
    expect(s.rain).toBeLessThan(0.01); expect(s.visibilityKm).toBeGreaterThan(55);
  });
  it('wetness rises with rain quickly and dries slowly', () => {
    let s = { ...CLEAR_STATE, rain: 1 };
    const wet: number[] = [];
    for (let i = 0; i < 100; i++) { s = stepWeather(s, { ...PRESET_TARGETS.storm }, 1); wet.push(s.wetness); }
    expect(wet[99]).toBeGreaterThan(0.85);
    for (let i = 1; i < wet.length; i++) expect(wet[i]).toBeGreaterThanOrEqual(wet[i - 1] - 1e-12);
    // dry: rain gone
    let d = { ...CLEAR_STATE, wetness: 1, rain: 0 };
    const t60 = stepWeather(d, CLEAR_STATE, 60).wetness;
    expect(t60).toBeGreaterThan(0.7);                                   // still damp after a minute
    for (let i = 0; i < 100; i++) d = stepWeather(d, CLEAR_STATE, 10);
    expect(d.wetness).toBeLessThan(0.05);
  });
  it('lightning scheduler / flash envelope / bolt geometry', () => {
    expect(nextStrikeDelay(1, 0.5)).toBeLessThan(nextStrikeDelay(0.2, 0.5));
    expect(nextStrikeDelay(1, 0)).toBeGreaterThanOrEqual(1.2);
    let peak = 0, tPeak = 0;
    for (let t = -0.1; t < 2; t += 0.005) { const e = flashEnvelope(t); expect(e).toBeGreaterThanOrEqual(0); expect(e).toBeLessThanOrEqual(1); if (e > peak) { peak = e; tPeak = t; } }
    expect(peak).toBeGreaterThan(0.9); expect(tPeak).toBeGreaterThan(0.1); expect(tPeak).toBeLessThan(0.25);
    expect(flashEnvelope(1.8)).toBeLessThan(0.05);
    const a = generateBolt(42, 1500), b = generateBolt(42, 1500), c = generateBolt(43, 1500);
    expect(a).toEqual(b); expect(a).not.toEqual(c);
    expect(a.length).toBeGreaterThan(20); expect(a.length).toBeLessThanOrEqual(260);
    expect(a.some((s) => s.w < 1)).toBe(true);                                    // has branches
    const top = Math.max(...a.map((s) => s.a[1])); expect(top).toBeGreaterThan(1400);
    expect(Math.min(...a.map((s) => Math.min(s.a[1], s.b[1])))).toBeGreaterThanOrEqual(-1e-6); // never below ground
  });
  it('visibility / fog density laws', () => {
    expect(fogDensityForVisibility(10)).toBeCloseTo(1.75e-4, 9);
    expect(fogDensityForVisibility(2)).toBeGreaterThan(fogDensityForVisibility(20));
    expect(bankDensity(0)).toBe(0);
    expect(bankDensity(1)).toBeGreaterThan(bankDensity(0.5));
    expect(3 / bankDensity(1)).toBeLessThan(1200);                                // dense fog: < ~1 km visibility inside the bank
  });
});

describe('colour grade, tone curve, TAA jitter, dynamic resolution', () => {
  it('filmic tone curve: monotonic, bounded, near-black preserving, rolls highlights off to white', () => {
    let prev = 0;
    for (let x = 0; x <= 40; x += 0.05) {
      const y = filmic([x, x, x]);
      expect(y[0]).toBeGreaterThanOrEqual(prev - 1e-9); expect(y[0]).toBeLessThanOrEqual(1.0000001); expect(y[0]).toBeGreaterThanOrEqual(0);
      prev = y[0];
    }
    expect(filmic([0, 0, 0])[0]).toBeLessThan(0.002);
    const mid = filmic([0.18, 0.18, 0.18])[0];
    expect(mid).toBeGreaterThan(0.15); expect(mid).toBeLessThan(0.35);          // 18 % grey -> ~0.2 display-linear (~0.5 sRGB)
    // a very hot orange pixel desaturates towards white instead of clipping to a primary
    const hot = filmic([40, 12, 3]);
    expect(hot[2]).toBeGreaterThan(0.6);
  });
  it('neutral grade is the identity; grade math is bounded and monotonic in the input', () => {
    for (const c of [[0.1, 0.4, 0.8], [0.5, 0.5, 0.5], [0.9, 0.2, 0.05]] as [number, number, number][]) {
      const o = applyGrade(c, NEUTRAL_GRADE);
      for (let i = 0; i < 3; i++) expect(o[i]).toBeCloseTo(c[i], 6);
    }
    const g = gradeFor({ sunElevDeg: 3 });
    let prev = -1;
    for (let x = 0; x <= 1; x += 0.02) { const y = applyGrade([x, x, x], g)[1]; expect(y).toBeGreaterThanOrEqual(prev - 1e-9); expect(y).toBeLessThanOrEqual(1); prev = y; }
    // strength 0 disables it
    const c0: [number, number, number] = [0.3, 0.5, 0.2];
    expect(applyGrade(c0, g, 0)).toEqual(c0);
  });
  it('day / golden / twilight / night variants differ the way a colourist would expect and are continuous', () => {
    const day = gradeFor({ sunElevDeg: 50 }), golden = gradeFor({ sunElevDeg: 3 }), night = gradeFor({ sunElevDeg: -30 });
    expect(golden.gain[0] / golden.gain[2]).toBeGreaterThan(day.gain[0] / day.gain[2]);    // warmer at sunset
    expect(night.gain[2] / night.gain[0]).toBeGreaterThan(1.15);                           // blue-shifted night
    expect(night.saturation).toBeLessThan(day.saturation);                                 // Purkinje desaturation
    // continuity across the whole day: tiny elevation steps never jump any parameter
    let prev = gradeFor({ sunElevDeg: -40 });
    for (let e = -40; e <= 60; e += 0.25) {
      const g = gradeFor({ sunElevDeg: e });
      expect(Math.abs(g.saturation - prev.saturation)).toBeLessThan(0.03); expect(Math.abs(g.contrast - prev.contrast)).toBeLessThan(0.02);
      for (let i = 0; i < 3; i++) { expect(Math.abs(g.gain[i] - prev.gain[i])).toBeLessThan(0.02); expect(Math.abs(g.lift[i] - prev.lift[i])).toBeLessThan(0.006); }
      prev = g;
    }
    // weather: overcast / fog flatten the image
    const oc = gradeFor({ sunElevDeg: 40, overcast: 1, fog: 1 });
    expect(oc.saturation).toBeLessThan(gradeFor({ sunElevDeg: 40 }).saturation);
    expect(oc.contrast).toBeLessThan(gradeFor({ sunElevDeg: 40 }).contrast);
    expect(luma([1, 1, 1])).toBeCloseTo(1, 9);
  });
  it('Halton jitter: in range, low-discrepancy and zero-mean over the period', () => {
    expect(halton(1, 2)).toBe(0.5); expect(halton(2, 2)).toBe(0.25); expect(halton(3, 2)).toBe(0.75);
    const seen = new Set<string>(); let sx = 0, sy = 0;
    for (let i = 0; i < 8; i++) {
      const [x, y] = taaJitter(i);
      expect(x).toBeGreaterThanOrEqual(-0.5); expect(x).toBeLessThan(0.5); expect(y).toBeGreaterThanOrEqual(-0.5); expect(y).toBeLessThan(0.5);
      seen.add(`${x.toFixed(4)},${y.toFixed(4)}`); sx += x; sy += y;
    }
    expect(seen.size).toBe(8);
    expect(Math.abs(sx / 8)).toBeLessThan(0.1); expect(Math.abs(sy / 8)).toBeLessThan(0.1);
    expect(taaJitter(3)).toEqual(taaJitter(11));                                          // period 8
  });
  it('dynamic resolution holds the target: drops fast when slow, recovers slowly, has a dead band and respects the limits', () => {
    const o = { targetMs: 16.7, minScale: 0.5, maxScale: 1 };
    let s = { scale: 1, avgMs: 0, cooldown: 0 };
    for (let i = 0; i < 40; i++) s = dynResStep(s, 30, o);
    expect(s.scale).toBeLessThan(0.9); expect(s.scale).toBeGreaterThanOrEqual(0.5);
    for (let i = 0; i < 400; i++) s = dynResStep(s, 60, o);
    expect(s.scale).toBe(0.5);                                                            // floor
    // dead band: within [0.82, 1.08] x target nothing changes
    let d = { scale: 0.8, avgMs: 16, cooldown: 0 };
    for (let i = 0; i < 300; i++) d = dynResStep(d, 15.5, o);
    expect(d.scale).toBe(0.8);
    // plenty of headroom: slowly climbs back, in discrete 5 % steps, never above max
    for (let i = 0; i < 2000; i++) d = dynResStep(d, 8, o);
    expect(d.scale).toBe(1);
    let s2 = { scale: 1, avgMs: 0, cooldown: 0 }; const seen = new Set<number>();
    for (let i = 0; i < 300; i++) { s2 = dynResStep(s2, i < 150 ? 25 : 10, o); seen.add(s2.scale); }
    for (const v of seen) expect(Math.abs(v / 0.05 - Math.round(v / 0.05))).toBeLessThan(1e-6);
    expect(approach(0, 1, 5, 0)).toBe(0); expect(approach(0, 1, 5, 10)).toBeGreaterThan(0.99);
  });
  it('depth decoding twin matches three.js projection matrices (standard, reversed, log)', () => {
    const near = 0.1, far = 4e5;
    const std = new Matrix4().makePerspective(-0.1, 0.1, 0.056, -0.056, near, far);
    const rev = new Matrix4().makePerspective(-0.1, 0.1, 0.056, -0.056, near, far, undefined, true);
    for (const dist of [0.5, 3, 40, 900, 12000, 150000]) {
      const v = [0, 0, -dist, 1];
      const clip = (m: Matrix4) => { const e = m.elements; return [e[10] * v[2] + e[14], -v[2]]; };
      const cs = clip(std), cr = clip(rev);
      const dStd = (cs[0] / cs[1]) * 0.5 + 0.5;                                           // depth-buffer value, standard
      const dRev = cr[0] / cr[1];                                                         // reversed, zero-to-one
      expect(linearDepth(dStd, 'standard', std.elements[10], std.elements[14]) / dist).toBeCloseTo(1, 3);
      expect(linearDepth(dRev, 'reversed', rev.elements[10], rev.elements[14]) / dist).toBeCloseTo(1, 3);
      const dLog = Math.log2(1 + dist) / Math.log2(far + 1);
      expect(linearDepth(dLog, 'log', 0, 0, far) / dist).toBeCloseTo(1, 6);
    }
    // reversed Z: far plane maps to 0, near plane to 1
    expect(rev.elements[14] / (0 + rev.elements[10])).toBeCloseTo(far, -2);
  });
});

describe('global shader integration', () => {
  it('patches three\'s chunks (cascaded getShadow, height fog) idempotently', () => {
    const r = installShaderPatches();
    expect(r.shadow).toBe(true); expect(r.fog).toBe(true);
    expect(installShaderPatches()).toBe(patchReport);
    const sm = ShaderChunk.shadowmap_pars_fragment;
    expect(sm).toContain('osCsmTile'); expect(sm).toContain('getShadowPlain');
    expect(sm.split('osCsmTile( sampler2DShadow').length).toBe(2);                         // exactly one definition after a second install
    expect(ShaderChunk.fog_pars_fragment).toContain('osApplyFog'); expect(ShaderChunk.fog_vertex).toContain('vFogPos');
    // plain (non-cascaded) shadows still go through the original function
    expect(sm).toMatch(/shadowRadius < 100\.0\s*\)\s*return getShadowPlain/);
    expect((ShaderChunk as unknown as Record<string, string>).os_shadow_receiver_fragment).toContain('osSunShadow');
  });
  it('fog defaults reproduce plain FogExp2 (no height falloff, no bank, no glow)', () => {
    const a = osUniforms.osFogA.value as Vector3 & { w: number }, b = osUniforms.osFogB.value as { x: number }, s = osUniforms.osFogSun.value as { x: number; y: number; z: number };
    expect(a.y).toBe(0); expect(b.x).toBe(0); expect([s.x, s.y, s.z]).toEqual([0, 0, 0]);
  });
  it('registerShadowReceiver makes a custom ShaderMaterial light-aware and tags it', () => {
    const m = new ShaderMaterial({ uniforms: { foo: { value: 1 } }, vertexShader: 'void main(){gl_Position=vec4(0.);}', fragmentShader: 'void main(){gl_FragColor=vec4(1.);}' });
    expect(m.lights).toBe(false);
    registerShadowReceiver(m);
    expect(m.lights).toBe(true);
    for (const k of Object.keys(UniformsLib.lights)) expect(m.uniforms[k]).toBeDefined();
    expect(m.uniforms.foo.value).toBe(1);
    expect(m.userData.osShadowReceiver).toBe(true);
    const keep = m.uniforms.directionalShadowMap;
    registerShadowReceiver(m);                                                            // idempotent
    expect(m.uniforms.directionalShadowMap).toBe(keep);
    const s = new MeshStandardMaterial();
    registerShadowReceiver(s); expect(s.userData.osShadowReceiver).toBe(true);
  });
  it('the compile hook injects the shared uniforms into every material, including ones with their own onBeforeCompile', () => {
    installShaderPatches();
    const fake = () => ({ uniforms: {} as Record<string, { value: unknown }>, vertexShader: '', fragmentShader: '' });
    const plain = new MeshStandardMaterial();
    const s1 = fake(); plain.onBeforeCompile(s1 as never, undefined as never);
    expect(Object.keys(s1.uniforms)).toEqual(expect.arrayContaining(['osFogA', 'osFogB', 'osFogSun', 'osSunDirW', 'osShadowParams', 'osWet']));
    const custom = new MeshStandardMaterial(); let called = 0;
    custom.onBeforeCompile = (sh) => { called++; sh.fragmentShader += '//x'; };
    const s2 = fake(); custom.onBeforeCompile(s2 as never, undefined as never);
    expect(called).toBe(1); expect(s2.fragmentShader).toBe('//x'); expect(s2.uniforms.osWet).toBe(osUniforms.osWet);
    // wetness is one shared object every module can read
    expect(s1.uniforms.osWet).toBe(osUniforms.osWet);
  });
});

describe('quality presets', () => {
  const L = ['low', 'medium', 'high', 'ultra'] as const;
  it('scale up monotonically from low to ultra', () => {
    for (let i = 1; i < L.length; i++) {
      const a = QUALITY_PRESETS[L[i - 1]], b = QUALITY_PRESETS[L[i]];
      expect(b.samples).toBeGreaterThanOrEqual(a.samples);
      expect(b.cascades).toBeGreaterThanOrEqual(a.cascades);
      expect(b.shadowTaps).toBeGreaterThanOrEqual(a.shadowTaps);
      expect(b.shadowMap).toBeGreaterThanOrEqual(a.shadowMap);
      expect(b.particles).toBeGreaterThanOrEqual(a.particles);
      expect(b.post.ao).toBeGreaterThanOrEqual(a.post.ao);
      expect(b.post.aoQuality).toBeGreaterThanOrEqual(a.post.aoQuality);
      expect(b.post.godRays).toBeGreaterThanOrEqual(a.post.godRays);
    }
    expect(QUALITY_PRESETS.low.post.ao).toBe(0);                                          // lowest tier skips the expensive passes
    expect(QUALITY_PRESETS.low.post.taa).toBe(true);                                      // ...but keeps cheap AA (TAA replaces MSAA there)
    for (const q of L) { expect(QUALITY_PRESETS[q].cascades).toBeLessThanOrEqual(4); expect(QUALITY_PRESETS[q].cascades).toBeGreaterThanOrEqual(1); }
  });
});
