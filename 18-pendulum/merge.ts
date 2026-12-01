import * as THREE from "three/webgpu";
import { mergeGeometries } from "three/addons/utils/BufferGeometryUtils.js";

// Static pieces that share a material, drawn as one: the same triangles carried into the root's space once at load, so
// a room of wall blocks, glazing bars, table legs and brushes costs a handful of draws a frame instead of a hundred, in
// the scene pass and again in each shadow map. Only for materials that shade from the world position, the uv or
// constants: one that reads positionLocal would see the merged (moved) coordinates, so `skip` leaves those alone.
// Returns the merged geometries, to be freed with the rest.
export function mergeStatic(root: THREE.Object3D, skip: (material: THREE.Material) => boolean = () => false) {
  root.updateMatrixWorld(true);
  const inverse = root.matrixWorld.clone().invert();
  const relative = new THREE.Matrix4();
  const runs = new Map<string, THREE.Mesh[]>();
  root.traverse((o) => {
    const mesh = o as THREE.Mesh;
    if (!mesh.isMesh || (mesh as THREE.InstancedMesh).isInstancedMesh || Array.isArray(mesh.material) || skip(mesh.material)) return;
    if (!mesh.visible || mesh.renderOrder !== 0 || mesh.layers.mask !== 1) return;
    const g = mesh.geometry;
    const key = [mesh.material.uuid, mesh.castShadow, mesh.receiveShadow, mesh.frustumCulled, g.index ? 1 : 0, Object.keys(g.attributes).sort().join()].join("|");
    const run = runs.get(key);
    if (run) run.push(mesh);
    else runs.set(key, [mesh]);
  });
  const made: THREE.BufferGeometry[] = [];
  for (const meshes of runs.values()) {
    if (meshes.length < 2) continue;
    const parts = meshes.map((m) => m.geometry.clone().applyMatrix4(relative.multiplyMatrices(inverse, m.matrixWorld)));
    const merged = mergeGeometries(parts);
    parts.forEach((p) => p.dispose());
    if (!merged) continue;
    meshes.forEach((m) => m.removeFromParent());
    const first = meshes[0];
    const mesh = new THREE.Mesh(merged, first.material);
    mesh.castShadow = first.castShadow;
    mesh.receiveShadow = first.receiveShadow;
    // Spread over the room, its bounds reach into the save's overhead view, where none of its pieces ever did: the save
    // leaves it out (save.ts), so it draws and builds just what it did before.
    mesh.userData.merged = true;
    root.add(mesh);
    made.push(merged);
  }
  return made;
}
