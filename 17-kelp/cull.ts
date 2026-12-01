import * as THREE from "three/webgpu";

// What the eye sees this frame, for instanced things to pack the ones in view to the front of their buffers and draw only
// those: hidden instances still cost their whole vertex work. Taken at frame priority CULL, after the orbit, the hover
// and Head Tracking have placed the eye and just before the frame is drawn (priority 1), from the same matrices the
// renderer culls whole meshes with. Every test is padded (PAD), so nothing that could reach a pixel is ever left out:
// the picture is the same, only what lies wholly outside it is skipped.

export const CULL = 0.95;
const PAD = 0.3;

const frustum = new THREE.Frustum();
const matrix = new THREE.Matrix4();
const planes = new Float32Array(24);

export function look(camera: THREE.Camera) {
  // Whatever moved the eye this frame may not have brought its matrices up to date; the renderer will before it draws.
  camera.updateMatrixWorld();
  matrix.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
  frustum.setFromProjectionMatrix(matrix, camera.coordinateSystem, (camera as { reversedDepth?: boolean }).reversedDepth ?? false);
  frustum.planes.forEach((p, i) => planes.set([p.normal.x, p.normal.y, p.normal.z, p.constant], i * 4));
}

// Whether a ball at x, y, z of radius r may show.
export function seen(x: number, y: number, z: number, r: number) {
  const k = -(r + PAD);
  for (let i = 0; i < 24; i += 4) if (planes[i] * x + planes[i + 1] * y + planes[i + 2] * z + planes[i + 3] < k) return false;
  return true;
}

// The parts of an instanced attribute that changed this frame go up alone, not the whole buffer.
export function sendFirst(attribute: THREE.InstancedBufferAttribute, instances: number) {
  attribute.clearUpdateRanges();
  attribute.addUpdateRange(0, Math.max(1, instances) * attribute.itemSize);
  attribute.needsUpdate = true;
}
