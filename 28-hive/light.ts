import * as THREE from "three/webgpu";
import { uniform } from "three/tsl";

// The light the whole day shares: a low late-afternoon sun behind the comb (so it glows through), and the warm bounce
// in front of it. Uniforms, so every shader reads the same values.
export function lighting() {
  // Low and round to the left, only just in front of the comb's plane: grazing across its face, so every cap catches
  // the light on one side and shades the cells beside it, and from the side the eye looks into, so the wax glows.
  const toSun = new THREE.Vector3(-0.78, 0.5, 0.28).normalize();
  return {
    toSun: uniform(toSun),
    sun: uniform(new THREE.Color("#ffb35c").multiplyScalar(2.4)),
    clock: uniform(0)
  };
}

export type Lighting = ReturnType<typeof lighting>;
