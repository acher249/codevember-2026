/* eslint-disable @typescript-eslint/no-explicit-any -- TSL's node types do not model every operator. */
import * as THREE from "three/webgpu";
import { abs, dot, exp, float, max, mix, mx_noise_float, normalGeometry, normalize, positionLocal, positionWorld, pow, select, smoothstep, texture, transformNormalToView, vec2, vec3 } from "three/tsl";
import { COMB } from "./comb";
import type { Lighting } from "./light";

// Where the frame stands: on a bench in an apiary late in the afternoon, its ears resting on two wooden uprights over
// a steel tray, the sun low behind it. Behind, out of focus, the hives, a meadow and trees against the glow.
// Centimetres; the comb's middle at the origin.

export const BENCH = -26;
export const TRAY = { x: 27, z: 9, depth: 3.2, floor: BENCH + 0.4 };
export const BOTTOM_BAR = -COMB.height / 2 - 1.0;
const TOP_BAR = COMB.height / 2;

export type Scans = { pine: THREE.Texture; pineNormal: THREE.Texture; pineRough: THREE.Texture; bench: THREE.Texture; benchNormal: THREE.Texture; benchRough: THREE.Texture };

// Wood mapped by its world position across whichever face it is (the grain along the piece's length), so bars of any
// size share one material and the grain never stretches.
function wood(colour: THREE.Texture, normal: THREE.Texture, rough: THREE.Texture, scale: number, tint: THREE.Color, stain = 0, turn = false) {
  const m = new THREE.MeshStandardNodeMaterial();
  const n = normalGeometry as any;
  const ax = abs(n.x) as any;
  const ay = abs(n.y) as any;
  const p = positionLocal as any;
  // Grain along local x: faces across x read (x, y or z); end faces (normal along x) read (z, y).
  const along = select(ax.greaterThan(0.5), vec2(p.z, p.y), select(ay.greaterThan(0.5), vec2(p.x, p.z), vec2(p.x, p.y))).mul(scale) as any;
  // (`turn`: the scan's grain runs the other way, so it is read a quarter turn round to lie along the piece.)
  const uvw = (turn ? vec2(along.y, along.x) : along) as any;
  const base = texture(colour, uvw).rgb.mul(vec3(tint.r, tint.g, tint.b)) as any;
  // Propolis: dark amber blotches. (The honey on the wood is the real honey, running down off the comb.)
  const blot = smoothstep(0.25, 0.7, mx_noise_float(positionWorld.mul(0.35)).mul(0.5).add(0.5)).mul(stain) as any;
  m.colorNode = mix(base, vec3(0.28, 0.12, 0.03), blot.mul(0.75));
  m.roughnessNode = texture(rough, uvw).r.mul(0.9).sub(blot.mul(0.25));
  // The scan's relief, turned onto whichever face this is.
  const raw = texture(normal, uvw).xyz.mul(2).sub(1).mul(0.7) as any;
  const tn = (turn ? vec3(raw.y, raw.x, raw.z) : raw) as any;
  const bent = select(ax.greaterThan(0.5), vec3(n.x, tn.y, tn.x.mul(n.x.sign())), select(ay.greaterThan(0.5), vec3(tn.x, n.y, tn.y.mul(n.y.sign())), vec3(tn.x.mul(n.z.sign()), tn.y, n.z))) as any;
  m.normalNode = transformNormalToView(normalize(bent)) as any;
  return m;
}

export function buildSetting(l: Lighting, scans: Scans, low: boolean) {
  const group = new THREE.Group();
  const geometries: THREE.BufferGeometry[] = [];
  const materials: THREE.Material[] = [];
  const box = (w: number, h: number, d: number) => {
    const g = new THREE.BoxGeometry(w, h, d, 1, 1, 1);
    geometries.push(g);
    return g;
  };
  const pine = wood(scans.pine, scans.pineNormal, scans.pineRough, 1 / 30, new THREE.Color(1.05, 0.95, 0.82), 1, true);
  // (The uprights and side bars use it turned on end: it is mapped along each piece's own length.)
  const pineUp = pine;
  const benchWood = wood(scans.bench, scans.benchNormal, scans.benchRough, 1 / 90, new THREE.Color(0.9, 0.85, 0.8));
  materials.push(pine, benchWood);
  const piece = (g: THREE.BufferGeometry, m: THREE.Material, x: number, y: number, z: number, upright = false) => {
    const mesh = new THREE.Mesh(g, m);
    mesh.position.set(x, y, z);
    if (upright) mesh.rotation.z = Math.PI / 2;
    mesh.castShadow = mesh.receiveShadow = true;
    group.add(mesh);
    return mesh;
  };

  // The frame: a top bar with its ears, two side bars, a bottom bar. The comb is built into it.
  const W = COMB.width;
  piece(box(W + 8.6, 2.2, 2.5), pine, 0, TOP_BAR + 1.1, -1.25);
  piece(box(W + 2.4, 1.0, 2.5), pine, 0, BOTTOM_BAR + 0.5, -1.25);
  piece(box(COMB.height + 4.2, 1.1, 3.2), pineUp, -W / 2 - 0.55, -0.05, -1.25, true);
  piece(box(COMB.height + 4.2, 1.1, 3.2), pineUp, W / 2 + 0.55, -0.05, -1.25, true);
  // A ridge of wax where the comb meets each bar, so no daylight shows at the joins.
  const waxJoin = new THREE.MeshStandardNodeMaterial({ roughness: 0.55, color: "#b47a28" });
  waxJoin.emissiveNode = (l.sun as any).mul(vec3(1, 0.45, 0.08)).mul(0.05);
  materials.push(waxJoin);
  for (const [w, h, x, y] of [
    [W + 0.6, 0.5, 0, TOP_BAR + 0.1],
    [W + 0.6, 0.5, 0, -COMB.height / 2 - 0.1],
    [0.5, COMB.height + 0.6, -W / 2 - 0.1, 0],
    [0.5, COMB.height + 0.6, W / 2 + 0.1, 0]
  ])
    piece(box(w, h, 2.4), waxJoin, x, y, -1.3);

  // Two uprights the ears rest on, and their feet.
  for (const side of [-1, 1]) {
    const x = side * (W / 2 + 3.2);
    piece(box(TOP_BAR - BENCH + 0.0, 2.4, 2.4), pineUp, x, (TOP_BAR + BENCH) / 2, -1.25, true);
    piece(box(3, 1.4, 14), pine, x, BENCH + 0.7, -1.25);
  }

  // The bench: a long worn plank top and its front edge, running out of the light either way.
  const benchTop = piece(box(240, 4, 70), benchWood, 0, BENCH - 2, -6);
  benchTop.castShadow = false;

  // The tray under the comb: brushed steel, with a rolled lip.
  const steel = new THREE.MeshStandardNodeMaterial({ color: "#9e9b94", metalness: 1, roughness: 0.4 });
  steel.roughnessNode = float(0.38).add(mx_noise_float(positionWorld.mul(vec3(0.2, 8, 0.2))).mul(0.06));
  materials.push(steel);
  const { x: tx, z: tz, depth } = TRAY;
  const floorY = BENCH + 0.2;
  piece(box(tx * 2, 0.15, tz * 2), steel, 0, floorY, -1.25);
  for (const side of [-1, 1]) {
    const wall = piece(box(tx * 2 + 0.3, depth, 0.15), steel, 0, floorY + depth / 2, -1.25 + side * tz);
    wall.receiveShadow = true;
    piece(box(0.15, depth, tz * 2), steel, side * tx, floorY + depth / 2, -1.25);
  }

  // The apiary behind, all of it far out of focus (and inside the camera's far plane, 4 m): a meadow, rows of painted hive boxes, trees against the sky.
  const far = new THREE.Group();
  const meadow = new THREE.MeshStandardNodeMaterial({ roughness: 1 });
  const g = mx_noise_float(positionWorld.xz.mul(0.004)) as any;
  meadow.colorNode = mix(vec3(0.05, 0.07, 0.02), vec3(0.16, 0.14, 0.05), g.mul(0.5).add(0.5));
  materials.push(meadow);
  const ground = new THREE.Mesh(new THREE.CircleGeometry(360, 64).rotateX(-Math.PI / 2), meadow);
  // Kept under the camera (its pattern is by world position, so it does not slide), so its rim never reaches the far plane.
  ground.onBeforeRender = (_r, _s, camera) => {
    ground.position.x = camera.position.x;
    ground.position.z = camera.position.z;
    ground.updateMatrixWorld();
  };
  geometries.push(ground.geometry);
  ground.position.y = BENCH - 80;
  ground.receiveShadow = false;
  far.add(ground);
  const paint = ["#b8b2a4", "#a89a70", "#8fa49a", "#b4a280", "#8894a0"];
  const hiveBox = box(46, 24, 50);
  const lid = box(52, 5, 56);
  const painted = paint.map((c) => {
    const m = new THREE.MeshStandardNodeMaterial({ color: c, roughness: 0.85 });
    materials.push(m);
    return m;
  });
  let seed = 77;
  const random = () => ((seed = (seed * 16807) % 2147483647) - 1) / 2147483646;
  const hives = low ? 8 : 14;
  // Gathered by paint into one instanced draw each for the boxes and the lids, not a draw for every one.
  const boxesOf = painted.map(() => [] as THREE.Matrix4[]);
  const lidsOf = painted.map(() => [] as THREE.Matrix4[]);
  const place = new THREE.Object3D();
  const placed = () => (place.updateMatrix(), place.matrix.clone());
  for (let k = 0; k < hives; k++) {
    const x = (k - hives / 2) * 70 + (random() - 0.5) * 30;
    const z = -290 - random() * 70;
    const stack = 2 + Math.floor(random() * 3);
    const stand = BENCH - 80 + 30;
    for (let s = 0; s < stack; s++) {
      place.position.set(x, stand + 12 + s * 24.5, z);
      place.rotation.y = (random() - 0.5) * 0.3;
      boxesOf[k % painted.length].push(placed());
    }
    place.position.set(x, stand + stack * 24.5 + 2.5, z);
    place.rotation.y = 0;
    lidsOf[k % painted.length].push(placed());
  }
  const instanced = (geometry: THREE.BufferGeometry, material: THREE.Material, matrices: THREE.Matrix4[]) => {
    const mesh = new THREE.InstancedMesh(geometry, material, matrices.length);
    matrices.forEach((matrix, i) => mesh.setMatrixAt(i, matrix));
    mesh.computeBoundingSphere();
    far.add(mesh);
  };
  painted.forEach((m, i) => {
    if (boxesOf[i].length) instanced(hiveBox, m, boxesOf[i]);
    if (lidsOf[i].length) instanced(lid, m, lidsOf[i]);
  });
  // Trees: clusters of dark rounded crowns on a ridge, the sun's glow behind them.
  const crown = new THREE.IcosahedronGeometry(1, 3);
  geometries.push(crown);
  const leafy = new THREE.MeshStandardNodeMaterial({ roughness: 1 });
  leafy.colorNode = mix(vec3(0.05, 0.08, 0.02), vec3(0.16, 0.18, 0.05), mx_noise_float(positionWorld.mul(0.01)).mul(0.5).add(0.5));
  // Their edges lit through by the sun.
  leafy.emissiveNode = (l.sun as any).mul(vec3(0.6, 0.45, 0.1)).mul(pow(max(dot(normalize(positionWorld.sub(vec3(0, 0, 0))), l.toSun), 0), 6).mul(0.25));
  materials.push(leafy);
  // A wall of dark foliage behind the hives, the low sun breaking through between the crowns.
  const crowns: THREE.Matrix4[] = [];
  for (let k = 0; k < (low ? 50 : 110); k++) {
    const s = 25 + random() * 45;
    place.scale.set(s, s * (0.8 + random() * 0.6), s);
    place.position.set((random() - 0.5) * 620, BENCH - 60 + random() * 230, -250 - random() * 100);
    crowns.push(placed());
  }
  instanced(crown, leafy, crowns);
  group.add(far);

  // The sky: an evening gradient, brightest round the sun, low behind the comb.
  const skyMaterial = new THREE.MeshBasicNodeMaterial({ side: THREE.BackSide, depthWrite: false });
  const dir = normalize(positionLocal) as any;
  const sunward = max(dot(dir, l.toSun), 0) as any;
  const horizon = smoothstep(-0.05, 0.5, dir.y) as any;
  const base = mix(vec3(1.0, 0.62, 0.3), vec3(0.42, 0.55, 0.72), horizon) as any;
  skyMaterial.colorNode = base.mul(0.45).add(vec3(1.0, 0.7, 0.35).mul(pow(sunward, 24).mul(3).add(pow(sunward, 4).mul(0.6)))).add(vec3(1, 0.9, 0.7).mul(exp(sunward.oneMinus().mul(-900)).mul(8)));
  materials.push(skyMaterial);
  const skyGeometry = new THREE.SphereGeometry(385, 48, 24);
  geometries.push(skyGeometry);
  const sky = new THREE.Mesh(skyGeometry, skyMaterial);
  sky.renderOrder = -1;
  sky.frustumCulled = false;
  // Centred on the camera wherever it goes: fixed, its far side passed out through the far plane as the camera moved.
  sky.onBeforeRender = (_r, _s, camera) => {
    sky.position.copy(camera.position);
    sky.updateMatrixWorld();
  };
  group.add(sky);

  return { group, geometries, materials };
}
