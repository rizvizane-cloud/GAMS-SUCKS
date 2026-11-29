// Harness-only shim: three r187 does not export DirectionalLightShadow, which src/render/shadows.ts (fx module) imports.
// The interior harness aliases 'three' to this file so it can run regardless of that module's state. Not used by the game.
export * from 'three-real';
import { DirectionalLight } from 'three-real';
export const DirectionalLightShadow = new DirectionalLight().shadow.constructor;
