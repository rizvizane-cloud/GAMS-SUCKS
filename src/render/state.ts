/**
 * Tiny module-level bridge between the sky/renderer (writers) and self-lit objects such as the instrument panel,
 * navigation lights and the landing light (readers). Plain data, no Three.js objects with GPU state.
 */
export const renderState = {
  /** Tone-mapping exposure currently in effect (auto-exposure by sun elevation). */
  exposure: 0.5,
  /** 0 = full day .. 1 = deep night. */
  night: 0,
  /** 1 when the renderer uses reversed-Z (informational). */
  reversedDepth: false,
};
