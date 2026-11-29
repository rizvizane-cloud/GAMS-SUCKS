/**
 * AIRCRAFT CATALOG — authoritative, shared by sim, render and UI. All designs are ORIGINAL and FICTIONAL
 * ("Open Skies Aerospace"); numbers are typical ranges for each class taken from public textbook knowledge,
 * not from any manufacturer's proprietary data. Do not use real manufacturer/type/airline names anywhere.
 *
 * GEOMETRY CONVENTION: all positions are in the BODY frame with the ORIGIN AT THE CG (see contract.ts):
 *   +X right wing, +Y up, -Z toward the nose. So the nose tip is at z = -cgFromNoseM and the tail at z = lengthM - cgFromNoseM.
 * `groundY` is the (negative) y of the wheel contact points with gear extended and uncompressed; the sim and the
 * renderer BOTH use `gear[*].contact` so wheels visibly touch the ground.
 */
export type AircraftId = 'sparrow-gs1' | 'corvid-n200' | 'albatross-w300' | 'kestrel-t70';
export type AircraftCategory = 'trainer' | 'regional-turboprop' | 'narrowbody' | 'widebody';
export type EngineKind = 'piston' | 'turboprop' | 'turbofan';
export type ScreenName = 'pfd1' | 'nd1' | 'eicas' | 'ecam' | 'nd2' | 'pfd2' | 'fcu' | 'standby';

export interface V3 { x: number; y: number; z: number }
export interface GearLeg { id: string; steer?: boolean; wheels: number; wheelDiameterM: number; contact: V3; /** attach point on airframe */ attach: V3; /** where the leg stows (for animation) */ bay: V3 }

export interface AircraftInfo {
  id: AircraftId;
  name: string;            // display name, e.g. "Corvid N200"
  maker: string;           // fictional manufacturer
  category: AircraftCategory;
  description: string;
  // --- mass & geometry (SI) ---
  mtowKg: number; oewKg: number; maxFuelKg: number; maxLandingKg: number;
  wingspanM: number; wingAreaM2: number; lengthM: number; heightM: number; fuselageDiameterM: number;
  cgFromNoseM: number;
  cgHeightAboveGroundM: number; // = -groundY
  // --- propulsion ---
  engines: number; engineKind: EngineKind;
  /** per-engine static thrust (N) for turbofans; shaft power (W) for turboprops/pistons */
  engineThrustN?: number; enginePowerW?: number;
  enginePos: V3[];         // engine centre positions (body frame), one per engine, left-to-right
  fanDiameterM?: number; propDiameterM?: number; propBlades?: number;
  // --- speeds (knots, KIAS unless noted) ---
  vs0: number; vs1: number; vr: number; v2: number; vref: number; vfe: number; vle: number; vmo: number; mmo?: number;
  cruiseMach?: number; cruiseAltFt: number; serviceCeilingFt: number;
  // --- configuration ---
  flapDetentsDeg: number[]; // lever detent i sits at lever position i/(n-1); first is always 0
  slats: boolean; spoilers: boolean; reversers: boolean;
  retractableGear: boolean;
  gear: GearLeg[];         // nose first, then mains left, right (a leg with wheels>2 is a bogie)
  // --- cockpit / cabin ---
  cockpit: 'analog' | 'glass';
  screens: ScreenName[];   // glass cockpit displays present (empty for analog)
  eyePoint: V3;            // captain (left seat) eye position
  firstOfficerEye?: V3;
  seats: number;           // passenger seats (0 for trainer's 3 passenger seats counted too)
  cabinStartZ?: number; cabinEndZ?: number; // z range of the passenger cabin (body frame)
  autopilot: boolean;
}

const sparrow: AircraftInfo = {
  id: 'sparrow-gs1', name: 'Sparrow GS-1', maker: 'Open Skies Aerospace', category: 'trainer',
  description: 'Original high-wing four-seat piston trainer. Fixed gear, analog instruments.',
  mtowKg: 1050, oewKg: 650, maxFuelKg: 110, maxLandingKg: 1050,
  wingspanM: 11, wingAreaM2: 16, lengthM: 8.2, heightM: 2.7, fuselageDiameterM: 1.3, cgFromNoseM: 3.3, cgHeightAboveGroundM: 1.04,
  engines: 1, engineKind: 'piston', enginePowerW: 120_000, enginePos: [{ x: 0, y: 0, z: -2.6 }], propDiameterM: 1.9, propBlades: 2,
  vs0: 40, vs1: 48, vr: 55, v2: 62, vref: 62, vfe: 85, vle: 163, vmo: 163, cruiseAltFt: 6500, serviceCeilingFt: 14000,
  flapDetentsDeg: [0, 10, 20, 30], slats: false, spoilers: false, reversers: false, retractableGear: false,
  gear: [], // legacy model: sim/render keep their existing built-in gear geometry
  cockpit: 'analog', screens: [], eyePoint: { x: -0.34, y: 0.53, z: -0.02 }, seats: 3, autopilot: false,
};

const corvid: AircraftInfo = {
  id: 'corvid-n200', name: 'Corvid N200', maker: 'Open Skies Aerospace', category: 'narrowbody',
  description: 'Original single-aisle twin-jet airliner (~150 seats). Glass cockpit, sidesticks, retractable gear.',
  mtowKg: 73_500, oewKg: 41_000, maxFuelKg: 19_000, maxLandingKg: 64_500,
  wingspanM: 34.1, wingAreaM2: 122, lengthM: 37.6, heightM: 11.8, fuselageDiameterM: 3.95, cgFromNoseM: 17.5, cgHeightAboveGroundM: 3.4,
  engines: 2, engineKind: 'turbofan', engineThrustN: 118_000, fanDiameterM: 1.95,
  enginePos: [{ x: -5.8, y: -1.7, z: -3.2 }, { x: 5.8, y: -1.7, z: -3.2 }],
  vs0: 109, vs1: 134, vr: 145, v2: 150, vref: 135, vfe: 177, vle: 280, vmo: 350, mmo: 0.82, cruiseMach: 0.78, cruiseAltFt: 35_000, serviceCeilingFt: 39_000,
  flapDetentsDeg: [0, 5, 10, 15, 20, 30, 40], slats: true, spoilers: true, reversers: true, retractableGear: true,
  gear: [
    { id: 'nose', steer: true, wheels: 2, wheelDiameterM: 1.0, contact: { x: 0, y: -3.4, z: -11.8 }, attach: { x: 0, y: -1.6, z: -11.8 }, bay: { x: 0, y: -1.6, z: -10.2 } },
    // Mains sit ~1.8 m aft of the CG (nose gear then carries ~10-12 % of the weight, as on real narrowbodies).
    { id: 'main-l', wheels: 2, wheelDiameterM: 1.25, contact: { x: -3.8, y: -3.4, z: 1.8 }, attach: { x: -3.8, y: -1.4, z: 1.8 }, bay: { x: -2.6, y: -1.5, z: 1.8 } },
    { id: 'main-r', wheels: 2, wheelDiameterM: 1.25, contact: { x: 3.8, y: -3.4, z: 1.8 }, attach: { x: 3.8, y: -1.4, z: 1.8 }, bay: { x: 2.6, y: -1.5, z: 1.8 } },
  ],
  cockpit: 'glass', screens: ['pfd1', 'nd1', 'eicas', 'ecam', 'nd2', 'pfd2', 'fcu'],
  eyePoint: { x: -0.55, y: 0.75, z: -13.3 }, firstOfficerEye: { x: 0.55, y: 0.75, z: -13.3 },
  seats: 150, cabinStartZ: -11.0, cabinEndZ: 14.5, autopilot: true,
};

const albatross: AircraftInfo = {
  id: 'albatross-w300', name: 'Albatross W300', maker: 'Open Skies Aerospace', category: 'widebody',
  description: 'Original twin-aisle long-range twin-jet (~300 seats). Glass cockpit, six-wheel main bogies.',
  mtowKg: 250_000, oewKg: 135_000, maxFuelKg: 85_000, maxLandingKg: 190_000,
  wingspanM: 60, wingAreaM2: 360, lengthM: 63.5, heightM: 18.5, fuselageDiameterM: 5.9, cgFromNoseM: 30.5, cgHeightAboveGroundM: 4.8,
  engines: 2, engineKind: 'turbofan', engineThrustN: 300_000, fanDiameterM: 3.1,
  enginePos: [{ x: -10.5, y: -2.4, z: -6.5 }, { x: 10.5, y: -2.4, z: -6.5 }], // ~0.5 m nacelle clearance with oleos compressed
  vs0: 112, vs1: 135, vr: 158, v2: 164, vref: 142, vfe: 185, vle: 270, vmo: 330, mmo: 0.89, cruiseMach: 0.84, cruiseAltFt: 37_000, serviceCeilingFt: 43_000,
  flapDetentsDeg: [0, 1, 5, 15, 20, 25, 30], slats: true, spoilers: true, reversers: true, retractableGear: true,
  gear: [
    { id: 'nose', steer: true, wheels: 2, wheelDiameterM: 1.15, contact: { x: 0, y: -4.8, z: -24.0 }, attach: { x: 0, y: -2.4, z: -24.0 }, bay: { x: 0, y: -2.4, z: -21.5 } },
    { id: 'main-l', wheels: 6, wheelDiameterM: 1.4, contact: { x: -5.5, y: -4.8, z: 3.2 }, attach: { x: -5.5, y: -2.2, z: 3.2 }, bay: { x: -3.2, y: -2.4, z: 3.2 } },
    { id: 'main-r', wheels: 6, wheelDiameterM: 1.4, contact: { x: 5.5, y: -4.8, z: 3.2 }, attach: { x: 5.5, y: -2.2, z: 3.2 }, bay: { x: 3.2, y: -2.4, z: 3.2 } },
  ],
  cockpit: 'glass', screens: ['pfd1', 'nd1', 'eicas', 'ecam', 'nd2', 'pfd2', 'fcu'],
  eyePoint: { x: -0.6, y: 1.0, z: -25.2 }, firstOfficerEye: { x: 0.6, y: 1.0, z: -25.2 },
  seats: 300, cabinStartZ: -21.0, cabinEndZ: 31.0, autopilot: true,
};

const kestrel: AircraftInfo = {
  id: 'kestrel-t70', name: 'Kestrel T70', maker: 'Open Skies Aerospace', category: 'regional-turboprop',
  description: 'Original high-wing twin-turboprop regional airliner (~70 seats). Six-blade props, glass cockpit.',
  mtowKg: 23_000, oewKg: 13_300, maxFuelKg: 5_000, maxLandingKg: 22_350,
  wingspanM: 27.1, wingAreaM2: 61, lengthM: 27.2, heightM: 7.6, fuselageDiameterM: 2.8, cgFromNoseM: 12.4, cgHeightAboveGroundM: 2.35,
  engines: 2, engineKind: 'turboprop', enginePowerW: 1_900_000, propDiameterM: 3.9, propBlades: 6,
  enginePos: [{ x: -4.9, y: 0.7, z: -3.4 }, { x: 4.9, y: 0.7, z: -3.4 }],
  vs0: 89, vs1: 109, vr: 108, v2: 114, vref: 110, vfe: 170, vle: 185, vmo: 250, cruiseAltFt: 22_000, serviceCeilingFt: 25_000,
  flapDetentsDeg: [0, 15, 30], slats: false, spoilers: true, reversers: false, retractableGear: true,
  gear: [
    { id: 'nose', steer: true, wheels: 2, wheelDiameterM: 0.75, contact: { x: 0, y: -2.35, z: -9.6 }, attach: { x: 0, y: -1.1, z: -9.6 }, bay: { x: 0, y: -1.1, z: -8.6 } },
    // Mains must be AFT of the CG or the aircraft sits on its tail; they stow forward into the engine nacelles.
    { id: 'main-l', wheels: 2, wheelDiameterM: 1.1, contact: { x: -4.0, y: -2.35, z: 1.0 }, attach: { x: -4.0, y: 0.4, z: 1.0 }, bay: { x: -4.0, y: 0.5, z: 0.2 } },
    { id: 'main-r', wheels: 2, wheelDiameterM: 1.1, contact: { x: 4.0, y: -2.35, z: 1.0 }, attach: { x: 4.0, y: 0.4, z: 1.0 }, bay: { x: 4.0, y: 0.5, z: 0.2 } },
  ],
  cockpit: 'glass', screens: ['pfd1', 'nd1', 'eicas', 'pfd2', 'fcu'],
  eyePoint: { x: -0.5, y: 0.55, z: -10.4 }, firstOfficerEye: { x: 0.5, y: 0.55, z: -10.4 },
  seats: 70, cabinStartZ: -8.0, cabinEndZ: 10.5, autopilot: true,
};

export const AIRCRAFT_CATALOG: Record<AircraftId, AircraftInfo> = {
  'sparrow-gs1': sparrow, 'corvid-n200': corvid, 'albatross-w300': albatross, 'kestrel-t70': kestrel,
};
export const AIRCRAFT_IDS: AircraftId[] = ['sparrow-gs1', 'corvid-n200', 'albatross-w300', 'kestrel-t70'];
export const DEFAULT_AIRCRAFT: AircraftId = 'sparrow-gs1';
export function aircraftInfo(id: AircraftId): AircraftInfo { return AIRCRAFT_CATALOG[id]; }
export const isAirliner = (id: AircraftId) => AIRCRAFT_CATALOG[id].category !== 'trainer';

/** Aspect ratio (width/height) of each glass-cockpit display texture. Shared by UI (draws) and render (maps onto meshes). */
export const SCREEN_ASPECT: Record<ScreenName, number> = { pfd1: 1, pfd2: 1, nd1: 1, nd2: 1, eicas: 0.9, ecam: 0.9, fcu: 4, standby: 1 };
export const SCREEN_PIXELS: Record<ScreenName, [number, number]> = {
  pfd1: [768, 768], pfd2: [768, 768], nd1: [768, 768], nd2: [768, 768], eicas: [691, 768], ecam: [691, 768], fcu: [1536, 384], standby: [512, 512],
};
