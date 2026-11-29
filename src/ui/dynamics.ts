/** Small numeric helpers + damped-spring needle dynamics shared by the instruments. */

export const clamp = (v: number, lo: number, hi: number): number => (v < lo ? lo : v > hi ? hi : v);
export const lerp = (a: number, b: number, t: number): number => a + (b - a) * t;
export const TWO_PI = Math.PI * 2;
export const DEG = Math.PI / 180;

/** Wrap an angle in radians to [-PI, PI). */
export function wrapPi(a: number): number {
  return a - TWO_PI * Math.floor((a + Math.PI) / TWO_PI);
}
/** Wrap an angle in degrees to [0, 360). */
export function wrap360(a: number): number {
  return ((a % 360) + 360) % 360;
}
/** Smallest signed difference (b - a) in degrees, in [-180, 180). */
export function angleDiffDeg(a: number, b: number): number {
  return wrap360(b - a + 180) - 180;
}

/**
 * Second-order (mass-spring-damper) follower. omega = natural frequency (rad/s), zeta = damping ratio.
 * zeta >= 1 gives a lagged, non-overshooting needle; zeta < 1 a slightly bouncy one.
 * Integrated with sub-steps, so it stays stable for any frame time.
 */
export class Spring {
  x: number;
  v = 0;
  constructor(x0 = 0, public omega = 8, public zeta = 0.9) {
    this.x = x0;
  }
  snap(x: number): void {
    this.x = x;
    this.v = 0;
  }
  step(target: number, dt: number): number {
    if (!(dt > 0)) return this.x;
    const n = Math.max(1, Math.ceil((dt * this.omega) / 0.25));
    const h = dt / n;
    const w2 = this.omega * this.omega;
    const c = 2 * this.zeta * this.omega;
    for (let i = 0; i < n; i++) {
      this.v += (w2 * (target - this.x) - c * this.v) * h;
      this.x += this.v * h;
    }
    return this.x;
  }
}

/** Spring that follows a circular quantity in degrees, always taking the short way round. */
export class AngleSpring extends Spring {
  stepAngle(targetDeg: number, dt: number): number {
    const t = this.x + angleDiffDeg(this.x, targetDeg);
    this.step(t, dt);
    if (this.x > 720 || this.x < -720) this.x = wrap360(this.x);
    return this.x;
  }
}

/** First-order lag (thermal inertia etc.). tau in seconds. */
export function lag(current: number, target: number, dt: number, tau: number): number {
  if (tau <= 0) return target;
  return target + (current - target) * Math.exp(-Math.max(0, dt) / tau);
}
