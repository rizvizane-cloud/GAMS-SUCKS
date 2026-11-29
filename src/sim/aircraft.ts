/**
 * "Sparrow GS-1" — an ORIGINAL, generic high-wing, single-engine, four-seat trainer.
 *
 * Every number below is derived from public textbook relations (lifting-line slope, Oswald
 * factor, tail-volume estimates, momentum theory, McCormick ground effect, ...) and from typical
 * light-aircraft ranges. None of it is any manufacturer's data.
 *
 * AXES used for all geometry and derivatives in this file: conventional AERO body axes
 *   x forward (nose), y right wing, z down, origin at the CG.
 * (The contract's Three.js body frame is x right, y up, z aft; flightModel.ts converts.)
 * Angles in radians, lengths in metres, masses in kg, forces in N.
 */

const DEG = Math.PI / 180;

export interface WingPanel {
  /** Spanwise station of the panel's centre of lift, m (+ right). */
  y: number;
  /** Fraction of the reference wing area carried by this panel. */
  areaFrac: number;
  /** Geometric twist relative to the root, rad (negative = washout). */
  twist: number;
  /** Rigging/manufacturing offset of the panel's stall angle, rad (source of wing-drop asymmetry). */
  stallOffset: number;
  /** Panel carries a flap segment. */
  flap: boolean;
  /** Aileron sign: +1 when a positive (roll-right) command raises this panel's effective AoA. 0 = none. */
  aileron: number;
  /** Fraction of the panel immersed in the propeller slipstream. */
  slipFrac: number;
  /** Dihedral sign: +1 right panel, -1 left panel. */
  side: number;
}

export interface ContactPoint {
  name: string;
  /** Aero-axes position relative to CG of the tyre bottom / structure point with the strut fully extended, m. */
  r: [number, number, number];
}

export interface GearLeg extends ContactPoint {
  k: number;          // N/m oleo/spring stiffness
  cComp: number;      // N s/m damping in compression
  cExt: number;       // N s/m damping in extension (rebound)
  stroke: number;     // m usable stroke before bottoming (then a very stiff stop)
  maxLoad: number;    // N normal load at which the leg fails => crash
  braked: boolean;
  steerable: boolean;
}

export const AIRCRAFT = {
  name: 'Sparrow GS-1',
  description: 'Original generic high-wing single-engine four-seat trainer',

  mass: {
    empty: 680,        // kg, incl. oil and unusable fuel
    payload: 200,      // kg, pilot + one passenger (default loading)
    fuelMax: 140,      // kg usable (~195 L avgas)
    fuelDefault: 110,  // kg on spawn
    mtow: 1000,        // kg certified maximum
  },

  /** Inertia about the CG in AERO axes, kg m^2 (typical for this class). Ixz is the product of inertia. */
  inertia: { Ixx: 1250, Iyy: 1800, Izz: 2650, Ixz: 60 },

  geometry: {
    S: 16.2,          // m^2 wing reference area
    b: 11.0,          // m span
    c: 1.49,          // m mean aerodynamic chord
    wingZ: -1.0,      // m wing (high-wing) height above the CG (aero z is down)
  },

  wing: {
    CLa: 4.8,          // 1/rad whole-aircraft lift-curve slope (lifting line, AR 7.5, incl. tail)
    CL0: 0.15,         // aircraft CL at zero body AoA (camber + incidence), after washout
    alphaStall: 17.5 * DEG,   // break angle of the separation model (positive), effective local AoA
    alphaStallNeg: -12 * DEG, // negative stall break angle
    sepWidthPre: 2.5 * DEG,   // Kirchhoff separation-point decay width before the break
    sepWidthPost: 5.0 * DEG,  // ... and after the break
    sepPreLoss: 0.10,         // 1-f at the break angle
    oswald: 0.76,             // span efficiency e
    flatPlateCN: 1.55,        // normal-force coefficient of a fully separated wing (sin(alpha) law)
    dihedralEff: 5.0 * DEG,   // effective dihedral (geometric + high-wing interference) => Clb ~ -0.09
    flapDCL: 1.10,            // CL increment on the flapped (inboard) panels at full flap
    flapStallShift: -2.5 * DEG, // break angle shift at full flap on flapped panels
    flapCD: 0.085,            // extra drag coefficient of the flapped panels at full flap (panel area)
    flapCm: -0.05,            // pitching moment increment at full flap (whole aircraft)
    aileronTau: 0.26,         // effective AoA change per rad of aileron (flap effectiveness)
    /** Ground effect: induced-drag factor phi = (16h/b)^2/(1+(16h/b)^2) (McCormick), lift gain coefficient. */
    groundEffectLift: 0.40,
    panels: [
      { y: -3.95, areaFrac: 0.22, twist: -3.5 * DEG, stallOffset: 0,           flap: false, aileron: +1, slipFrac: 0,    side: -1 },
      { y: -1.35, areaFrac: 0.28, twist: 0,          stallOffset: 0,           flap: true,  aileron: 0,  slipFrac: 0.32, side: -1 },
      { y: +1.35, areaFrac: 0.28, twist: 0,          stallOffset: 0,           flap: true,  aileron: 0,  slipFrac: 0.32, side: +1 },
      { y: +3.95, areaFrac: 0.22, twist: -3.5 * DEG, stallOffset: -0.3 * DEG,  flap: false, aileron: -1, slipFrac: 0,    side: +1 },
    ] as WingPanel[],
  },

  /** Whole-aircraft (fuselage + tail) coefficients. Rate derivatives use p b/2V, q c/2V, r b/2V. */
  aero: {
    CD0: 0.0320,       // parasite drag incl. fixed gear, struts, cooling
    CDa2: 0.10,        // fuselage cross-flow drag * sin^2(alpha)
    CDb2: 0.50,        // fuselage side drag * sin^2(beta)
    CYb: -0.40,        // side force per rad sideslip
    CYdr: -0.15,       // side force per rad rudder (+ = right pedal)
    Cm0: 0.035,        // pitching moment at zero AoA, zero elevator
    Cma: -0.75,        // static stability (static margin ~0.16 c)
    CmDip: 0.13,       // local loss of pitch stiffness past the stall (tail in the wing wake)
    CmDipCenter: 32 * DEG,
    CmDipWidth: 10 * DEG,
    elevStallAlpha: 40 * DEG, // AoA at which elevator effectiveness has halved
    Cmq: -12.0,        // pitch damping (incl. alpha-dot contribution)
    Cmde: 0.65,        // per rad elevator (+ = trailing edge up = nose up)
    CLde: 0.20,        // tail lift LOSS per rad nose-up elevator
    CmStall: -0.12,    // nose-down moment when the wing is fully separated (CP shift + downwash loss)
    Cnb: 0.070,        // weathercock stability
    Cnr: -0.085,       // yaw damping from the fin (wing panels add their own)
    Cnp: -0.02,        // extra (fin) yaw due to roll rate
    Cnda: -0.02,       // extra adverse yaw per rad aileron (wing panels add profile/induced part)
    Cndr: 0.075,       // per rad rudder (+ = right pedal = nose right)
    Clb: -0.01,        // extra roll due to sideslip (fin above the CG)
    Clp: -0.05,        // tail roll damping (wing panels supply the rest)
    Clr: 0.01,         // fin roll due to yaw rate
    Cldr: 0.008,       // roll due to rudder
    Cl0: 0.0009,       // rigging (aileron/wing rig) to offset prop-torque roll in cruise
    Cn0: 0.0005,       // rigging (fin offset) to offset slipstream swirl in cruise
    etaTail: 0.92,     // tail dynamic-pressure ratio (freestream)
    tailSlip: 0.25,    // fraction of slipstream dynamic-pressure rise felt by the tail
  },

  controls: {
    elevUp: 25 * DEG,     // max trailing-edge-up (nose-up) elevator
    elevDown: 17 * DEG,   // max trailing-edge-down
    trimUp: 14 * DEG,     // trim range: neutral elevator at trim +1
    trimDown: 6 * DEG,    // neutral elevator at trim -1 (nose down)
    aileron: 18 * DEG,    // max aileron (equivalent symmetric deflection)
    rudder: 22 * DEG,     // max rudder
    flapTravelTime: 6.5,  // s from 0 to full
    noseSteer: 10 * DEG,  // max nose-wheel deflection at taxi speeds (pedal-linked)
    noseSteerFadeSpeed: 15, // m/s at which steering authority has halved
  },

  propeller: {
    D: 1.90,              // m diameter, fixed pitch, 2 blades, turns clockwise seen from the cockpit
    inertia: 2.4,         // kg m^2 prop + crankshaft + flywheel effect
    // Ct(J) and Cp(J) quadratic fits typical of a cruise-biased fixed-pitch prop (P/D ~ 0.7)
    // (beyond the zero-thrust / zero-torque J the curves continue linearly: windmill-brake state)
    ct: [0.0950, -0.0142, -0.0808] as [number, number, number],
    cp: [0.0610, 0.0058, -0.0420] as [number, number, number],
    cpWindmillSlope: -0.25, // dCp/dJ beyond zero torque (windmilling prop drives the engine)
    Jmax: 2.0,            // clamp of advance ratio (stopped/windmilling prop)
    pFactor: 0.25,        // lateral thrust-centre shift / radius per rad of AoA (P-factor)
    swirl: 0.08,          // m: yaw moment (nose left) per N of thrust from slipstream swirl on the fin
    hub: [1.95, 0, -0.15] as [number, number, number], // aero axes, m
  },

  engine: {
    ratedPower: 120000,   // W at 2700 RPM, full throttle, sea level
    ratedRPM: 2700,
    redlineRPM: 2750,
    displacement: 0.0059, // m^3
    volEff: 0.85,         // volumetric efficiency
    mapIdleFrac: 0.24,    // manifold pressure / ambient at closed throttle
    mapFullFrac: 0.975,   // manifold pressure / ambient at full throttle
    mapOffset: 8000,      // Pa: indicated torque ~ (MAP - offset) (pumping work)
    torquePerPa: 0.005463, // Nm per Pa of (MAP - offset) at best-power mixture, ISA SL temperature
    fricA: 15,            // Nm friction torque constant part
    fricB: 0.020,         // Nm per RPM friction slope
    compression: 10,      // Nm extra drag torque when not firing (compression)
    phiFullRich: 1.27,    // equivalence ratio at full-rich lever, sea level density
    phiBest: 1.15,        // best-power equivalence ratio
    phiLeanLimit: 0.60,   // too lean to fire
    phiRichLimit: 2.3,    // too rich to fire
    stallRPM: 350,        // engine stops below this
    restartRPM: 600,      // windmilling restart threshold (fuel + mixture available)
  },

  gear: {
    legs: [
      { name: 'nose',  r: [1.30, 0, 1.12],     k: 26000, cComp: 2600, cExt: 4200, stroke: 0.20, maxLoad: 9500,  braked: false, steerable: true },
      { name: 'left',  r: [-0.30, -1.25, 1.12], k: 48000, cComp: 4800, cExt: 7500, stroke: 0.22, maxLoad: 17500, braked: true,  steerable: false },
      { name: 'right', r: [-0.30, 1.25, 1.12],  k: 48000, cComp: 4800, cExt: 7500, stroke: 0.22, maxLoad: 17500, braked: true,  steerable: false },
    ] as GearLeg[],
    /** Tail skid / tie-down: gentle contact allowed (tail strike), crash if driven in hard. */
    tail: { name: 'tail', r: [-4.6, 0, 0.10] as [number, number, number], k: 60000, c: 4000, crashDepth: 0.12, mu: 0.45 },
    /** Structure that must never touch the ground (any contact => crashed). */
    structure: [
      { name: 'cowling',    r: [1.60, 0, 0.55] },
      { name: 'belly',      r: [0.20, 0, 0.62] },
      { name: 'aftBelly',   r: [-2.2, 0, 0.48] },
      { name: 'leftTip',    r: [0, -5.5, -1.16] },
      { name: 'rightTip',   r: [0, 5.5, -1.16] },
      { name: 'leftStab',   r: [-4.9, -1.7, 0.05] },
      { name: 'rightStab',  r: [-4.9, 1.7, 0.05] },
    ] as ContactPoint[],
    brakeMu: 0.55,         // max braking friction coefficient (limited by surface)
    /** Height of the CG above level ground when resting on the gear at default loading (m); AGL datum. */
    cgHeightStatic: 1.04,
  },

  /** Surface friction: peak tyre friction, rolling resistance. */
  surfaces: {
    runway: { mu: 0.80, roll: 0.020 },
    grass:  { mu: 0.45, roll: 0.060 },
    dirt:   { mu: 0.55, roll: 0.045 },
    rock:   { mu: 0.65, roll: 0.050 },
    snow:   { mu: 0.25, roll: 0.050 },
    water:  { mu: 0.05, roll: 0.300 },
  },
};

export type AircraftParams = typeof AIRCRAFT;
