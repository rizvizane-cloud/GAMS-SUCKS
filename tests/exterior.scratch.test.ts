import { it } from 'vitest';
import { Box3, Mesh, Vector3 } from 'three';
import { buildAirlinerExterior } from '../src/render/airliners/exterior';
import { AIRCRAFT_CATALOG } from '../src/aircraft/catalog';
import { DEFAULT_CONTROLS } from '../src/contract';
it('scratch', () => {
  for (const id of ['corvid-n200', 'albatross-w300', 'kestrel-t70'] as const) {
    const m = buildAirlinerExterior(id);
    m.update(DEFAULT_CONTROLS, { position: { x: 0, y: 100, z: 0 }, velocity: { x: 0, y: 0, z: 0 }, quaternion: { x: 0, y: 0, z: 0, w: 1 }, angularVelocity: { x: 0, y: 0, z: 0 }, engineRPM: 0, fuelKg: 1, flapsActual: 0, onGround: true, stalled: false, crashed: false, engineRunning: false, time: 1 }, 0.016);
    m.group.updateMatrixWorld(true);
    const lows: string[] = [];
    m.group.traverse((o) => {
      const mm = o as Mesh; if (!mm.isMesh || (mm as any).isInstancedMesh || mm.userData.noBounds) return;
      const b = new Box3(); const v = new Vector3(); const p = mm.geometry.getAttribute('position');
      for (let i = 0; i < p.count; i++) { v.fromBufferAttribute(p, i).applyMatrix4(mm.matrixWorld); b.expandByPoint(v); }
      lows.push(`${mm.name}:${b.min.y.toFixed(3)}`);
    });
    const gc = Math.min(...AIRCRAFT_CATALOG[id].gear.map((g) => g.contact.y));
    console.log(id, 'contact', gc, lows.sort((a, b) => parseFloat(a.split(':')[1]) - parseFloat(b.split(':')[1])).slice(0, 6).join(' | '));
  }
});
