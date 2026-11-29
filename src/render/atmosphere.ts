/**
 * Atmospheric scattering model shared by the GPU sky shader (src/render/shaders.ts injects these constants)
 * and the CPU side (light colours, fog colour, hemisphere ambient, exposure).
 *
 * Model: single scattering, Rayleigh + Mie (Henyey-Greenstein) + ozone absorption, spherical planet,
 * exponential density profiles, as in the published formulation of Nishita et al. (1993) with the
 * coefficient values commonly quoted for Earth (see e.g. Bruneton & Neyret 2008, Hillaire 2020).
 * Implemented from the equations; all code here is original.
 *
 * Units: metres. Radiometric output is in the scene's "light units": a DirectionalLight of colour C
 * lights a white Lambertian surface (albedo 1, facing the light) to radiance C/pi, which is the same
 * scale the sky shader outputs (see sunE below).
 */
import { Location, DEFAULT_LOCATION, V3, sunDirection, moonDirection, nightFactor, smoothstep } from './solar';

export const ATMO = {
  RE: 6371e3,           // planet radius
  TOP: 80e3,            // atmosphere thickness (above this density is negligible)
  betaR: [5.802e-6, 13.558e-6, 33.1e-6] as V3,   // Rayleigh scattering [1/m] at sea level (R,G,B)
  HR: 8000,             // Rayleigh scale height
  betaM: 6.5e-6,        // Mie scattering at sea level
  betaMext: 6.5e-6 / 0.9, // Mie extinction (scattering + absorption)
  HM: 1200,             // Mie scale height
  g: 0.78,              // Mie asymmetry (Henyey-Greenstein)
  betaO: [0.650e-6, 1.881e-6, 0.085e-6] as V3,   // ozone absorption
  ozoneCenter: 25e3,
  ozoneHalfWidth: 15e3,
  sunE: 22.0,           // sun irradiance in light units (white, above the atmosphere)
  groundAlbedo: [0.14, 0.15, 0.12] as V3,
  sunAngularRadius: 0.00465,
};

const RA = ATMO.RE + ATMO.TOP;
const DEG = Math.PI / 180;

export function rayleighPhase(mu: number): number {
  return (3 / (16 * Math.PI)) * (1 + mu * mu);
}
export function miePhase(mu: number, g = ATMO.g): number {
  const g2 = g * g;
  return (1 / (4 * Math.PI)) * ((1 - g2) / Math.pow(1 + g2 - 2 * g * mu, 1.5));
}
/** Blend used by both CPU and GPU: Rayleigh phase mixed with isotropic as a cheap multiple-scattering stand-in. */
export function rayleighPhaseMS(mu: number): number {
  return rayleighPhase(mu) * 0.65 + (1 / (4 * Math.PI)) * 0.35;
}

function ozoneDensity(h: number): number {
  return Math.max(0, 1 - Math.abs(h - ATMO.ozoneCenter) / ATMO.ozoneHalfWidth);
}

/** Distance along a ray starting at radius r with cosine mu (vs local up) to a sphere of radius R. Returns [t0,t1] or null. */
function raySphere(r: number, mu: number, R: number): [number, number] | null {
  const b = r * mu;
  const c = (r - R) * (r + R);
  const d = b * b - c;
  if (d < 0) return null;
  const s = Math.sqrt(d);
  return [-b - s, -b + s];
}

export interface ScatterResult { L: V3; T: V3; hitGround: boolean }

const tmpOD: V3 = [0, 0, 0];

/** Optical depth (R,G,B extinction) from radius r along cos-zenith mu for `len` metres, midpoint sampling. */
function opticalDepth(r: number, mu: number, len: number, n: number, out: V3 = tmpOD): V3 {
  let odR = 0, odM = 0, odO = 0;
  const dt = len / n;
  for (let i = 0; i < n; i++) {
    const t = (i + 0.5) * dt;
    const rp = Math.sqrt(r * r + t * t + 2 * r * t * mu);
    const h = rp - ATMO.RE;
    odR += Math.exp(-h / ATMO.HR) * dt;
    odM += Math.exp(-h / ATMO.HM) * dt;
    odO += ozoneDensity(h) * dt;
  }
  for (let k = 0; k < 3; k++) out[k] = ATMO.betaR[k] * odR + ATMO.betaMext * odM + ATMO.betaO[k] * odO;
  return out;
}

/**
 * Transmittance of sunlight from altitude h (m above sea level) toward direction `dir` (unit; y = up).
 * Zero when the planet blocks the ray (soft-edged over ~0.7 deg to avoid a pop at sunset).
 */
export function transmittanceToward(h: number, dir: V3): V3 {
  const r = ATMO.RE + Math.max(h, 0);
  const mu = dir[1];
  // Soft horizon: dip angle of the geometric horizon from this height.
  const dip = Math.acos(Math.min(1, ATMO.RE / r));
  const elev = Math.asin(Math.max(-1, Math.min(1, mu)));
  const vis = smoothstep(-dip - 0.0035, -dip + 0.0035, elev);
  if (vis <= 0) return [0, 0, 0];
  const hit = raySphere(r, Math.max(mu, -dip + 0.0035), RA);
  const len = hit ? hit[1] : 0;
  const od = opticalDepth(r, Math.max(mu, -dip + 0.0035), len, 32);
  return [Math.exp(-od[0]) * vis, Math.exp(-od[1]) * vis, Math.exp(-od[2]) * vis];
}

/** Multiple-scattering stand-in (see SKY_FRAG): isotropic re-integration with a less attenuated light path. Must match the GLSL constants. */
export const MS_GAIN = 0.26;
export const MS_PATH = 0.30;

/** Fraction of the sun disc visible from radius rp when the sun's cosine there is muL (soft planet-shadow edge). Twin of sunVisibility() in GLSL. */
export function sunVisibility(rp: number, muL: number): number {
  if (muL >= 0) return 1;
  const tca = -rp * muL;
  const dmin = rp * Math.sqrt(Math.max(1 - muL * muL, 0));
  const w = 0.0046 * tca + 40;
  return smoothstep(ATMO.RE - w, ATMO.RE + w, dmin);
}

/** CPU twin of the GPU sky shader's atmosphere integral (without sun disc / stars / clouds). */
export function scatterCPU(h: number, dir: V3, sun: V3, nView = 20, nLight = 8): ScatterResult {
  const r0 = ATMO.RE + Math.max(h, 1);
  const mu = dir[1];
  const top = raySphere(r0, mu, RA);
  let tmax = top ? top[1] : 0;
  const gnd = raySphere(r0, mu, ATMO.RE);
  let hitGround = false;
  if (gnd && gnd[0] > 0) { tmax = gnd[0]; hitGround = true; }
  const muS = dir[0] * sun[0] + dir[1] * sun[1] + dir[2] * sun[2];
  const pR = rayleighPhaseMS(muS), pM = miePhase(muS);
  let odR = 0, odM = 0, odO = 0;
  const sR: V3 = [0, 0, 0], sM: V3 = [0, 0, 0], msR: V3 = [0, 0, 0], msM: V3 = [0, 0, 0];
  let prevT = 0;
  for (let i = 0; i < nView; i++) {
    const s = (i + 0.5) / nView;
    const t = tmax * s * s;
    const dt = tmax * 2 * s / nView;
    void prevT;
    const rp = Math.sqrt(r0 * r0 + t * t + 2 * r0 * t * mu);
    const hp = rp - ATMO.RE;
    const dR = Math.exp(-hp / ATMO.HR) * dt;
    const dM = Math.exp(-hp / ATMO.HM) * dt;
    const dO = ozoneDensity(hp) * dt;
    odR += dR; odM += dM; odO += dO;
    // light ray from the sample towards the sun
    // position components: p = ro + rd*t ; mu_sun at p = dot(p, sun)/rp ; ro = (0, r0, 0)
    const pdotS = r0 * sun[1] + t * muS;
    const muL = pdotS / rp;
    const vis = sunVisibility(rp, muL);
    if (vis <= 0) continue; // in planet shadow
    const la = raySphere(rp, muL, RA);
    if (!la) continue;
    const lod = opticalDepth(rp, muL, la[1], nLight);
    for (let k = 0; k < 3; k++) {
      const tauV = ATMO.betaR[k] * odR + ATMO.betaMext * odM + ATMO.betaO[k] * odO;
      const a = Math.exp(-(tauV + lod[k]));
      sR[k] += dR * vis * a;
      sM[k] += dM * vis * a;
      const aMS = Math.exp(-(tauV + lod[k] * MS_PATH));
      msR[k] += dR * vis * aMS;
      msM[k] += dM * vis * aMS;
    }
  }
  const L: V3 = [0, 0, 0], T: V3 = [0, 0, 0];
  for (let k = 0; k < 3; k++) {
    L[k] = ATMO.sunE * (sR[k] * ATMO.betaR[k] * pR + sM[k] * ATMO.betaM * pM)
      + ATMO.sunE * MS_GAIN * (msR[k] * ATMO.betaR[k] + msM[k] * ATMO.betaM * 0.5) / (4 * Math.PI);
    T[k] = Math.exp(-(ATMO.betaR[k] * odR + ATMO.betaMext * odM + ATMO.betaO[k] * odO));
  }
  return { L, T, hitGround };
}

// ---------------------------------------------------------------------------------------------------------------------
// Frame-level atmosphere state: everything the CPU needs to light the scene consistently with the sky.
// ---------------------------------------------------------------------------------------------------------------------

export interface AtmosphereState {
  sunDir: V3;
  moonDir: V3;
  sunElevation: number;      // rad
  night: number;             // 0 day .. 1 deep night
  /** Irradiance colour for the main DirectionalLight (sun by day, moon at night, already blended). */
  keyDir: V3;
  keyColor: V3;
  /** HemisphereLight irradiances (light units): sky colour for up-facing normals, ground bounce for down-facing. */
  skyIrradiance: V3;
  groundIrradiance: V3;
  /** Linear HDR fog colour: sky radiance just above the horizon in the camera's heading. */
  fogColor: V3;
  /** Sun colour/irradiance as received at cloud-layer altitude and at cirrus altitude. */
  cloudSunColor: V3;
  cirrusSunColor: V3;
  /** Mean sky radiance for cloud ambient. */
  cloudAmbient: V3;
  /** Scene exposure (auto-adaptation). */
  exposure: number;
  /** Sun transmittance colour at ground level (white = overhead). */
  sunTransmittance: V3;
}

export interface AtmosphereInputs {
  hours: number;
  camHeight: number;       // metres MSL
  camHeadingRad: number;   // rad, direction camera is looking (0 = north (-Z), clockwise)
  location?: Location;
  moonPhase?: number;
  cloudBase?: number;
  baseExposure?: number;
}

export const MOON_E = 0.06; // moonlight irradiance in light units (artistic: real would be ~1e-5 of sunE)

export function computeAtmosphere(inp: AtmosphereInputs): AtmosphereState {
  const loc = inp.location ?? DEFAULT_LOCATION;
  const sun = sunDirection(inp.hours, loc);
  const moon = moonDirection(inp.hours, inp.moonPhase ?? 0.42, loc);
  const elev = Math.asin(sun[1]);
  const night = nightFactor(elev);
  const hObs = Math.max(inp.camHeight, 1);

  // Sun/moon light colours as received near the ground (surfaces being lit are near ground level).
  const tSun = transmittanceToward(0, sun);
  const E = ATMO.sunE;
  const sunCol: V3 = [E * tSun[0], E * tSun[1], E * tSun[2]];
  const tMoon = transmittanceToward(0, moon);
  const moonCol: V3 = [MOON_E * 0.75 * tMoon[0] * 0.9, MOON_E * 0.85 * tMoon[1], MOON_E * 1.0 * tMoon[2]];
  // Moon only lights the scene once the sun is down; its brightness scales with phase illumination.
  const moonSunCos = moon[0] * sun[0] + moon[1] * sun[1] + moon[2] * sun[2];
  const illum = 0.5 - 0.5 * moonSunCos; // 0 new .. 1 full
  const moonWeight = smoothstep(0.35, 0.85, night) * illum;
  const sunLum = sunCol[0] + sunCol[1] + sunCol[2];
  const moonLum = (moonCol[0] + moonCol[1] + moonCol[2]) * moonWeight;
  const useMoon = moonLum > sunLum && moon[1] > 0;
  const keyDir: V3 = useMoon ? moon : sun;
  const keyColor: V3 = useMoon
    ? [moonCol[0] * moonWeight, moonCol[1] * moonWeight, moonCol[2] * moonWeight]
    : sunCol;

  // Hemisphere irradiance: cosine-weighted integral of sky radiance over the upper hemisphere (coarse quadrature).
  const elevs = [11.25, 33.75, 56.25, 78.75];
  const heading = inp.camHeadingRad;
  let Eup: V3 = [0, 0, 0];
  const sunAz = Math.atan2(sun[0], -sun[2]);
  for (const eDeg of elevs) {
    const e = eDeg * DEG;
    const bandSolid = 2 * Math.PI * (Math.sin(e + 11.25 * DEG) - Math.sin(e - 11.25 * DEG));
    const naz = 4;
    for (let a = 0; a < naz; a++) {
      const az = sunAz + (a / naz) * Math.PI * 2 + Math.PI / 4;
      const dir: V3 = [Math.sin(az) * Math.cos(e), Math.sin(e), -Math.cos(az) * Math.cos(e)];
      const sc = scatterCPU(hObs, dir, sun, 10, 4);
      const w = Math.sin(e) * bandSolid / naz;
      for (let k = 0; k < 3; k++) Eup[k] += sc.L[k] * w;
    }
  }
  // Night-sky ambient floor (airglow + starlight), expressed as irradiance.
  const glow: V3 = [0.0008, 0.0012, 0.0025];
  const skyIrr: V3 = [
    Eup[0] + glow[0] * night * 3.14, Eup[1] + glow[1] * night * 3.14, Eup[2] + glow[2] * night * 3.14,
  ];
  // Moonlit sky adds a little ambient too.
  const moonAmb = moonWeight * MOON_E * 0.12;
  skyIrr[0] += moonAmb * 0.8; skyIrr[1] += moonAmb * 0.9; skyIrr[2] += moonAmb;

  const sunCos = Math.max(sun[1], 0);
  const gA = ATMO.groundAlbedo;
  const groundIrr: V3 = [
    gA[0] * (sunCol[0] * sunCos + skyIrr[0]) * 1.0,
    gA[1] * (sunCol[1] * sunCos + skyIrr[1]) * 1.0,
    gA[2] * (sunCol[2] * sunCos + skyIrr[2]) * 1.0,
  ];

  // Fog colour: sky radiance 2 degrees above the horizon in the heading direction (blend with a wider average).
  const fe = 2.5 * DEG;
  const fdir: V3 = [Math.sin(heading) * Math.cos(fe), Math.sin(fe), -Math.cos(heading) * Math.cos(fe)];
  const f1 = scatterCPU(hObs, fdir, sun, 24, 8).L;
  const fe2 = 12 * DEG;
  const fdir2: V3 = [Math.sin(heading) * Math.cos(fe2), Math.sin(fe2), -Math.cos(heading) * Math.cos(fe2)];
  const f2 = scatterCPU(hObs, fdir2, sun, 16, 6).L;
  const fog: V3 = [0, 0, 0];
  for (let k = 0; k < 3; k++) fog[k] = f1[k] * 0.8 + f2[k] * 0.2 + glow[k] * night * 0.6 * 1.0;
  // At night the fog should follow the moon-lit/starlit sky floor.
  const nightFogBoost = moonWeight * MOON_E * 0.04;
  fog[0] += nightFogBoost * 0.8; fog[1] += nightFogBoost * 0.9; fog[2] += nightFogBoost;

  const cloudBase = inp.cloudBase ?? 2000;
  const tCloud = transmittanceToward(cloudBase, sun);
  const tCirrus = transmittanceToward(8500, sun);
  const cloudSun: V3 = [E * tCloud[0], E * tCloud[1], E * tCloud[2]];
  const cirrusSun: V3 = [E * tCirrus[0], E * tCirrus[1], E * tCirrus[2]];
  // Cloud ambient: radiance of the upper sky (irradiance / pi), plus moon/starlight at night.
  const cloudAmb: V3 = [skyIrr[0] / Math.PI, skyIrr[1] / Math.PI, skyIrr[2] / Math.PI];
  // Moonlit clouds: use the key light colour when it is the moon.
  if (useMoon) {
    for (let k = 0; k < 3; k++) { cloudSun[k] = keyColor[k]; cirrusSun[k] = keyColor[k]; }
  }

  // Auto exposure: eye adapts as the sun drops below ~5 deg; max boost at deep night.
  const base = inp.baseExposure ?? 0.5;
  const ev = Math.pow(smoothstep(6 * DEG, -12 * DEG, elev), 1.0);
  const exposure = base * Math.exp(ev * Math.log(38)) * (1 + 0.0 * moonWeight);

  return {
    sunDir: sun, moonDir: moon, sunElevation: elev, night,
    keyDir, keyColor,
    skyIrradiance: skyIrr, groundIrradiance: groundIrr,
    fogColor: fog,
    cloudSunColor: cloudSun, cirrusSunColor: cirrusSun, cloudAmbient: cloudAmb,
    exposure, sunTransmittance: tSun,
  };
}
