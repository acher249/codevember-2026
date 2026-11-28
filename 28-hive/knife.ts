import * as THREE from "three/webgpu";
import { float, mx_noise_float, positionLocal, positionWorld, smoothstep, vec3, mix } from "three/tsl";

// The uncapping knife: a long flat steel blade with a rounded tip and a fine serrated edge, a brass bolster and a turned
// wooden handle. Its own frame: the tip at the origin, the blade running back along +x, the edge along y = 0 and the
// spine at +y, its flat facing z.
export function buildKnife() {
  const blade = new THREE.Shape();
  const L = 19;
  const W = 3.1;
  blade.moveTo(0, 0.6);
  blade.quadraticCurveTo(0.1, 0, 1.2, 0);
  // The edge, serrated: tiny teeth along its length.
  for (let x = 1.2; x < L; x += 0.18) blade.lineTo(x + 0.09, 0.045), blade.lineTo(x + 0.18, 0);
  blade.lineTo(L, 0.2);
  blade.lineTo(L, W);
  blade.lineTo(2.5, W);
  blade.quadraticCurveTo(0.3, W - 0.1, 0, 0.6);
  const bladeGeometry = new THREE.ExtrudeGeometry(blade, { depth: 0.08, bevelEnabled: true, bevelThickness: 0.02, bevelSize: 0.04, bevelSegments: 2, curveSegments: 8 });
  bladeGeometry.translate(0, 0, -0.04);
  const steel = new THREE.MeshPhysicalNodeMaterial({ color: "#d8d6d0", metalness: 0.85, roughness: 0.3, clearcoat: 0.3 });
  // Brushed along its length, and smeared with honey near the edge where it has cut.
  steel.roughnessNode = float(0.26).add(mx_noise_float(positionLocal.mul(vec3(0.3, 18, 1))).mul(0.06));
  steel.colorNode = mix(vec3(0.78, 0.77, 0.74), vec3(0.55, 0.3, 0.05), smoothstep(0.9, 0.0, positionLocal.y).mul(smoothstep(0.3, 0.9, mx_noise_float(positionWorld.mul(0.8)).add(0.5))).mul(0.6));
  const bolsterGeometry = new THREE.CylinderGeometry(0.75, 0.75, 1.2, 16).rotateZ(Math.PI / 2).translate(L + 0.6, W * 0.55, 0);
  const brass = new THREE.MeshStandardNodeMaterial({ color: "#b08a4a", metalness: 1, roughness: 0.32 });
  const handlePoints = [
    [0, 0.8],
    [0.6, 0.95],
    [5, 1.05],
    [9, 1.15],
    [11.4, 1.0],
    [11.8, 0.5],
    [11.9, 0]
  ].map(([x, r]) => new THREE.Vector2(r, x));
  const handleGeometry = new THREE.LatheGeometry(handlePoints, 20).rotateZ(-Math.PI / 2).translate(L + 1.2, W * 0.55, 0);
  const wood = new THREE.MeshStandardNodeMaterial({ roughness: 0.55 });
  wood.colorNode = mix(vec3(0.24, 0.12, 0.05), vec3(0.42, 0.22, 0.1), mx_noise_float(positionLocal.mul(vec3(0.4, 6, 6))).mul(0.5).add(0.5));
  const group = new THREE.Group();
  for (const [g, m] of [
    [bladeGeometry, steel],
    [bolsterGeometry, brass],
    [handleGeometry, wood]
  ] as [THREE.BufferGeometry, THREE.Material][]) {
    const mesh = new THREE.Mesh(g, m);
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    group.add(mesh);
  }
  group.visible = false;
  return { group, geometries: [bladeGeometry, bolsterGeometry, handleGeometry], materials: [steel, brass, wood] };
}
