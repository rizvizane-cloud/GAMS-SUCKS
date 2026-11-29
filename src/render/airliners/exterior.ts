// STUB — replaced by the exterior-model agent. Keeps the repo compiling until then.
import * as THREE from 'three';
import type { AircraftId } from '../../aircraft/catalog';
import type { ExteriorModel } from './types';

export function buildAirlinerExterior(_id: AircraftId): ExteriorModel {
  return {
    group: new THREE.Group(), update() {}, views: [], setInteriorView() {},
    lights: { nav: [], strobe: [], beacon: [], landing: [] }, dispose() {},
  };
}
