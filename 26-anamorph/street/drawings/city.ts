import * as THREE from "three/webgpu";
import { abs, cameraPosition, clamp, dot, exp, float, floor, fract, instancedBufferAttribute, length, max, min, mix, mod, modelWorldMatrixInverse, mx_fractal_noise_float, mx_noise_float, normalGeometry, positionGeometry, positionLocal, positionWorld, pow, sin, smoothstep, step, texture, uniform, uv, vec2, vec3, vec4 } from "three/tsl";
import { EYE, footprint, glide, holeInView, inward, mergeBoxes, wings, nearDepth, shadeFor, wakeAt, wokenFor, type Drawing, type Scans } from "../drawings";
import { slabEdge } from "./sky";

// A hole broken through the sidewalk, and far below it a city: streets and avenues, rooftops with their water towers,
// trees, traffic, seen from the height of a tall tower. Its ground is turned up toward the artist (as their drawing
// shows it, looking straight down onto it) and it lies a long way off, at half size, so it reads as five hundred
// metres down. Once real the traffic moves along the streets, clouds drift over and their shadows cross the roofs,
// sunlight glints now and then off a window, and crumbs of the broken edge fall away into the air.
// Nothing down there is lit by the street's sun (the slab shades it): the city carries its own sun, shadows and air.

// Textures this drawing loads for itself, by name: given to `build` once loaded. `colour` for colour maps.
export const textures: Record<string, { url: string; colour?: boolean }> = {};

const reach = (a: number) => 1 + 0.055 * Math.sin(3 * a + 0.4) + 0.04 * Math.sin(5 * a + 2.2) + 0.022 * Math.sin(11 * a + 1.1) + 0.012 * Math.sin(23 * a + 0.3) + 0.006 * Math.sin(47 * a);
const reachNode = (a: any) => sin(a.mul(3).add(0.4)).mul(0.055).add(sin(a.mul(5).add(2.2)).mul(0.04)).add(sin(a.mul(11).add(1.1)).mul(0.022)).add(sin(a.mul(23).add(0.3)).mul(0.012)).add(sin(a.mul(47)).mul(0.006)).add(1);

// The city's own frame. It is built in metres on its own ground (x east, y up, z south) and set down far along the
// artist's line of sight, scaled, its ground turned toward them.
const FAR = 230;
const SCALE = 0.5;
const TILT = THREE.MathUtils.degToRad(20);
// Blocks: avenues every 90 m (20 m of road), streets every 60 m (14 m), 4 m of sidewalk; each block's buildable
// middle cut into four lots along and two deep.
const BLOCK = { x: 90, z: 60, avenue: 10, street: 7, walk: 4, nx: 10, nz: 14 };
const EDGE = { x: BLOCK.avenue + BLOCK.walk, z: BLOCK.street + BLOCK.walk };
const LOT = { x: (BLOCK.x - 2 * EDGE.x) / 4, z: (BLOCK.z - 2 * EDGE.z) / 2 };
const SPAN = { x: BLOCK.x * BLOCK.nx, z: BLOCK.z * BLOCK.nz };
const ORIGIN = { x: -SPAN.x / 2 + 23, z: -SPAN.z / 2 + 17 };
// Heights are kept to what a byte holds, the same for the buildings and for the shadows worked out from them.
const TOP = 160;
// The city's sun (in its own frame), its clouds' height, and the air's colour.
const SUN = new THREE.Vector3(-0.62, 0.66, 0.42).normalize();
const CLOUD = 250;
const HAZE = new THREE.Color(0.6, 0.69, 0.8);

const rand = (i: number, n: number) => {
  const v = Math.sin(i * 127.1 + n * 311.7) * 43758.5453;
  return v - Math.floor(v);
};

export function build(scans: Scans, extra: Record<string, THREE.Texture>): Drawing {
  void extra;
  const { edge, inside } = holeInView(0.45, 0.203, reach, reachNode, 240);
  const time = uniform(0);
  const wake = uniform(0);
  const real = new THREE.Group();
  const geometries: THREE.BufferGeometry[] = [];
  const materials: THREE.Material[] = [];

  const cut = slabEdge(edge, scans, time, wake, vec3(0.32, 0.38, 0.46));
  real.add(...cut.meshes);
  geometries.push(...cut.geometries);
  materials.push(...cut.materials);

  // The air below: a bowl of haze round everything under the slab, the colour the city fades into far off.
  const bowlGeometry = inward(new THREE.SphereGeometry(385, 48, 20, 0, Math.PI * 2, Math.PI / 2, Math.PI / 2));
  bowlGeometry.translate(0, -1, 0);
  const bowlMaterial = new THREE.MeshBasicNodeMaterial();
  const way = positionWorld.sub(cameraPosition).normalize();
  const hazeColour = vec3(HAZE.r, HAZE.g, HAZE.b);
  bowlMaterial.colorNode = mix(hazeColour.mul(1.08), hazeColour.mul(vec3(0.86, 0.92, 1.02)), smoothstep(0.1, 0.9, way.y.negate()));
  real.add(new THREE.Mesh(bowlGeometry, bowlMaterial));
  geometries.push(bowlGeometry);
  materials.push(bowlMaterial);

  // The city's frame: far along the line of sight through the hole, its ground turned up toward the artist.
  const ahead = new THREE.Vector3(0, 0, -2.3).sub(EYE).normalize();
  const up = ahead.clone().negate().applyAxisAngle(new THREE.Vector3(1, 0, 0), -TILT);
  const east = new THREE.Vector3(1, 0, 0);
  const south = east.clone().cross(up);
  const city = new THREE.Group();
  city.quaternion.setFromRotationMatrix(new THREE.Matrix4().makeBasis(east, up, south));
  city.position.copy(EYE).addScaledVector(ahead, FAR);
  city.scale.setScalar(SCALE);
  real.add(city);

  // ---- The lots: a height for each (0 for a park), kept in a small map the shaders read the shadows from.
  const LX = BLOCK.nx * 4;
  const LZ = BLOCK.nz * 2;
  const heights = new Uint8Array(LX * LZ * 4);
  type Lot = { x: number; z: number; h: number; i: number };
  const lots: Lot[] = [];
  for (let bz = 0; bz < BLOCK.nz; bz++)
    for (let bx = 0; bx < BLOCK.nx; bx++) {
      const park = rand(bx * 31 + bz, 7) < 0.05;
      for (let lz = 0; lz < 2; lz++)
        for (let lx = 0; lx < 4; lx++) {
          const i = (bz * 2 + lz) * LX + bx * 4 + lx;
          const x = ORIGIN.x + bx * BLOCK.x + EDGE.x + (lx + 0.5) * LOT.x;
          const z = ORIGIN.z + bz * BLOCK.z + EDGE.z + (lz + 0.5) * LOT.z;
          // Taller toward downtown, off up the view.
          const downtown = Math.exp(-Math.hypot(x + 120, z + 160) / 320);
          const r = rand(i, 1);
          let h = (12 + 46 * downtown) * (0.55 + 0.9 * Math.pow(rand(i, 2), 1.5));
          if (r > 0.93 - downtown * 0.1) h = 70 + 80 * rand(i, 3) * (0.5 + downtown);
          if (park || r < 0.04) h = 0;
          // Kept to whole storeys, and to what the map holds.
          h = Math.min(TOP, Math.round(h / 3.6) * 3.6);
          const byte = Math.round((h / TOP) * 255);
          heights[i * 4] = byte;
          lots.push({ x, z, h: (byte / 255) * TOP, i });
        }
    }
  const heightMap = new THREE.DataTexture(heights, LX, LZ, THREE.RGBAFormat, THREE.UnsignedByteType);
  heightMap.magFilter = heightMap.minFilter = THREE.NearestFilter;
  heightMap.needsUpdate = true;

  // The height standing at a point of the city's ground: whatever building's lot it is in, else nothing.
  const heightAt = (at: any) => {
    const g = at.sub(vec2(ORIGIN.x, ORIGIN.z));
    const cell = floor(g.div(vec2(BLOCK.x, BLOCK.z)));
    const f = g.sub(cell.mul(vec2(BLOCK.x, BLOCK.z)));
    const within = step(EDGE.x, f.x).mul(step(f.x, BLOCK.x - EDGE.x)).mul(step(EDGE.z, f.y)).mul(step(f.y, BLOCK.z - EDGE.z));
    const inCity = step(0, g.x).mul(step(g.x, SPAN.x)).mul(step(0, g.y)).mul(step(g.y, SPAN.z));
    const lot = clamp(floor(f.sub(vec2(EDGE.x, EDGE.z)).div(vec2(LOT.x, LOT.z))), vec2(0), vec2(3, 1));
    const texel = cell.mul(vec2(4, 2)).add(lot).add(0.5).div(vec2(LX, LZ));
    return texture(heightMap, texel).r.mul(TOP).mul(within).mul(inCity);
  };

  // ---- Light, shared by everything in the city: its sun (with the buildings' shadows marched through the height
  // map and the clouds' shadows over them), the sky's light, and the air between here and there.
  const sunWay = vec3(SUN.x, SUN.y, SUN.z);
  const drift = vec2(9, 4);
  const cloudAt = (at: any) => {
    const q = at.add(drift.mul(time)).div(170);
    return smoothstep(0.12, 0.42, mx_fractal_noise_float(vec3(q, 1.3), 4, 2.1, 0.5, 1).mul(0.6).add(mx_noise_float(vec3(q.mul(0.35), 5.2)).mul(0.5)));
  };
  const steps = [3, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15];
  const sunlit = (p: any) => {
    let lit: any = float(1);
    let along = 0;
    steps.forEach((s) => {
      along += s;
      const q = p.add(sunWay.mul(along));
      lit = lit.mul(step(heightAt(q.xz), q.y.add(0.05)));
    });
    return lit;
  };
  const local = modelWorldMatrixInverse.mul(vec4(positionWorld, 1)).xyz;
  const light = (albedo: any, n: any, p: any) => {
    const facing = max(dot(n, sunWay), 0);
    const clouds = cloudAt(p.xz.add(sunWay.xz.div(sunWay.y).mul(float(CLOUD).sub(p.y))));
    const sun = facing.mul(sunlit(p.add(n.mul(0.4)))).mul(float(1).sub(clouds.mul(0.7)));
    const sky = n.y.mul(0.18).add(0.38);
    const lit = albedo.mul(vec3(1.0, 0.93, 0.8).mul(sun.mul(1.45)).add(vec3(0.5, 0.62, 0.85).mul(sky.mul(0.62))));
    // The air: more of it the further off.
    const air = float(1).sub(exp(length(positionWorld.sub(cameraPosition)).mul(-0.0013)));
    return mix(lit, hazeColour, air);
  };
  const grain = (p: any, scale: number) => mx_noise_float(p.mul(scale)).mul(0.5).add(0.5);
  const hash = (p: any) => fract(sin(dot(p, vec2(12.9898, 78.233))).mul(43758.5453));

  // ---- The ground: roads with their markings and crossings, sidewalks, parks.
  const groundGeometry = new THREE.PlaneGeometry(SPAN.x + 200, SPAN.z + 200);
  groundGeometry.rotateX(-Math.PI / 2);
  const groundMaterial = new THREE.MeshBasicNodeMaterial();
  {
    const g = local.xz.sub(vec2(ORIGIN.x, ORIGIN.z));
    const f = mod(g, vec2(BLOCK.x, BLOCK.z));
    const dx = min(f.x, float(BLOCK.x).sub(f.x));
    const dz = min(f.y, float(BLOCK.z).sub(f.y));
    const avenue = step(dx, BLOCK.avenue);
    const street = step(dz, BLOCK.street);
    const road = max(avenue, street);
    const walk = max(step(dx, EDGE.x), step(dz, EDGE.z)).mul(float(1).sub(road));
    const both = avenue.mul(street);
    // Markings: a double yellow line and white lane lines down the avenues, a dashed line down the streets, and
    // zebra crossings at every corner.
    const yellow = step(0.15, dx).mul(step(dx, 0.45)).mul(avenue).mul(float(1).sub(street));
    const lanes = step(abs(dx.sub(5)), 0.12).mul(step(0.5, fract(local.z.div(9)))).mul(avenue).mul(float(1).sub(street));
    const dashed = step(dz, 0.12).mul(step(0.55, fract(local.x.div(8)))).mul(street).mul(float(1).sub(avenue));
    const zebraA = avenue.mul(step(BLOCK.street + 0.6, dz)).mul(step(dz, BLOCK.street + 3.6)).mul(step(0.5, fract(local.x.div(1.2))));
    const zebraS = street.mul(step(BLOCK.avenue + 0.6, dx)).mul(step(dx, BLOCK.avenue + 3.6)).mul(step(0.5, fract(local.z.div(1.2))));
    const zebra = max(zebraA, zebraS).mul(float(1).sub(both));
    const asphalt = vec3(0.16, 0.16, 0.17).mul(grain(local.xz, 0.35).mul(0.3).add(0.85)).mul(mix(float(1), float(0.82), smoothstep(1.5, 4, abs(dx.sub(3.5)).min(abs(dz.sub(2))))));
    const paving = vec3(0.5, 0.49, 0.47).mul(grain(local.xz, 0.8).mul(0.15).add(0.9));
    const grass = mix(vec3(0.16, 0.26, 0.09), vec3(0.24, 0.3, 0.12), grain(local.xz, 0.12));
    const yard = mix(grass, vec3(0.3, 0.27, 0.22), step(0.5, grain(local.xz, 0.05)));
    let colour = mix(yard, paving, walk);
    colour = mix(colour, asphalt, road);
    colour = mix(colour, vec3(0.75, 0.6, 0.18), yellow);
    colour = mix(colour, vec3(0.72, 0.72, 0.7), max(max(lanes, dashed), zebra).mul(0.85));
    // Darker down in the canyons between tall buildings, where less of the sky reaches.
    let closed: any = float(0);
    [[7, 0], [-7, 0], [0, 7], [0, -7]].forEach(([ox, oz]) => (closed = closed.add(smoothstep(0, 40, heightAt(local.xz.add(vec2(ox, oz)))))));
    groundMaterial.colorNode = light(colour.mul(float(1).sub(closed.mul(0.14))), vec3(0, 1, 0), local);
  }
  const ground = new THREE.Mesh(groundGeometry, groundMaterial);
  city.add(ground);
  geometries.push(groundGeometry);
  materials.push(groundMaterial);

  // ---- The buildings: a box to each lot, a tower now and then with its top set back; facades of brick, limestone,
  // brownstone or glass, punched with windows storey by storey, and roofs of tar and gravel behind a parapet.
  const boxGeometry = new THREE.BoxGeometry(1, 1, 1);
  boxGeometry.translate(0, 0.5, 0);
  const built = lots.filter((l) => l.h > 0);
  const towers = built.filter((l) => l.h > 60);
  const buildingCount = built.length + towers.length;
  const facades = new Float32Array(buildingCount * 4);
  const palette = [
    [0.46, 0.25, 0.18],
    [0.55, 0.32, 0.22],
    [0.38, 0.24, 0.2],
    [0.72, 0.66, 0.56],
    [0.62, 0.58, 0.52],
    [0.5, 0.48, 0.46],
    [0.66, 0.6, 0.5],
    [0.32, 0.22, 0.18]
  ];
  const buildings = new THREE.InstancedMesh(boxGeometry, undefined as any, buildingCount);
  const m = new THREE.Matrix4();
  let k = 0;
  const place = (lot: Lot, from: number, to: number, inset: number, glass: boolean) => {
    m.makeScale(LOT.x - inset * 2, to - from, LOT.z - inset * 2).setPosition(lot.x, from, lot.z);
    buildings.setMatrixAt(k, m);
    const c = glass ? [0.3, 0.4, 0.46] : palette[Math.floor(rand(lot.i, 4) * palette.length)];
    const tone = 0.85 + rand(lot.i, 5) * 0.3;
    facades.set([c[0] * tone, c[1] * tone, c[2] * tone, glass ? 1 : 0], k * 4);
    k++;
  };
  built.forEach((lot) => {
    const tall = lot.h > 60;
    const glass = tall && rand(lot.i, 6) < 0.6;
    place(lot, 0, tall ? lot.h * 0.45 : lot.h, 0.25, false);
    if (tall) place(lot, lot.h * 0.45, lot.h, 2.2, glass);
  });
  const facade = instancedBufferAttribute(new THREE.InstancedBufferAttribute(facades, 4)) as any;
  const buildingMaterial = new THREE.MeshBasicNodeMaterial();
  {
    const n = normalGeometry;
    const p = local;
    const roof = step(0.5, n.y);
    const along = mix(p.x, p.z, step(0.5, abs(n.x)));
    // Windows storey by storey: punched into masonry, or a whole grid of glass with thin mullions.
    const storey = fract(p.y.div(3.6));
    const bay = fract(along.div(2.9));
    const punched = step(0.3, storey).mul(step(storey, 0.82)).mul(step(0.2, bay)).mul(step(bay, 0.8));
    const curtain = float(1).sub(step(storey, 0.06).add(step(bay, 0.05)).min(1).mul(0.8));
    const glass = facade.w;
    const window = mix(punched, curtain, glass).mul(step(4.5, p.y));
    const shop = float(1).sub(step(4.5, p.y)).mul(step(0.15, bay)).mul(step(0.2, storey));
    // Glass: dark, with the sky in it, and now and then a window catching the sun and flashing.
    const pane = hash(vec2(floor(along.div(2.9)).add(n.x.mul(37)), floor(p.y.div(3.6)).add(n.z.mul(91))));
    const looking = modelWorldMatrixInverse.mul(vec4(cameraPosition, 1)).xyz.sub(p).normalize();
    const sheen = pow(float(1).sub(max(dot(n, looking), 0)), 3);
    const glassColour = mix(vec3(0.06, 0.08, 0.1), vec3(0.42, 0.52, 0.64), sheen.mul(0.7).add(pane.mul(0.25)));
    const flash = pow(max(sin(time.mul(pane.mul(1.7).add(0.4)).add(pane.mul(60))), 0), 40).mul(step(0.82, pane)).mul(window).mul(float(1).sub(roof));
    const wall = facade.xyz.mul(grain(p, 0.7).mul(0.18).add(0.86));
    let colour = mix(wall, glassColour, window.mul(float(1).sub(roof))).mul(mix(float(0.7), float(1), smoothstep(0, 14, p.y)));
    colour = mix(colour, vec3(0.08, 0.08, 0.09), shop.mul(float(1).sub(roof)).mul(0.8));
    // Roofs: tar and gravel, grey to near black, with a lighter parapet round the edge.
    const rim = max(abs(uv().x.sub(0.5)), abs(uv().y.sub(0.5)));
    // Roofs of tar, gravel, pale membrane or now and then planted, a lighter parapet round the edge, skylights.
    const kind = hash(floor(p.xz.div(LOT.x)).add(vec2(0.37, 0.71)));
    const tar = mix(vec3(0.13, 0.13, 0.14), vec3(0.3, 0.29, 0.28), grain(p, 0.25));
    const gravel = mix(vec3(0.36, 0.34, 0.31), vec3(0.5, 0.48, 0.44), grain(p, 1.3));
    const membrane = vec3(0.62, 0.63, 0.62).mul(grain(p, 0.4).mul(0.12).add(0.88));
    const planted = mix(vec3(0.15, 0.22, 0.09), vec3(0.28, 0.3, 0.14), grain(p, 0.5));
    let deck = mix(tar, gravel, step(0.45, kind));
    deck = mix(deck, membrane, step(0.78, kind));
    deck = mix(deck, planted, step(0.94, kind));
    const skylight = step(0.82, hash(floor(p.xz.div(3.5)))).mul(step(0.25, fract(p.x.div(3.5)))).mul(step(fract(p.x.div(3.5)), 0.75)).mul(step(0.3, fract(p.z.div(3.5)))).mul(step(fract(p.z.div(3.5)), 0.7));
    deck = mix(deck, vec3(0.1, 0.13, 0.16), skylight.mul(step(rim, 0.4)));
    const roofColour = mix(deck, wall.mul(1.1), step(0.47, rim));
    colour = mix(colour, roofColour, roof);
    buildingMaterial.colorNode = light(colour, n, p).add(vec3(1.6, 1.45, 1.2).mul(flash));
  }
  buildings.material = buildingMaterial;
  // The height map goes with the buildings.
  buildingMaterial.addEventListener("dispose", () => heightMap.dispose());
  city.add(buildings);
  geometries.push(boxGeometry);
  materials.push(buildingMaterial);

  // ---- On the roofs: water towers on their stands, stair and lift bulkheads and plant, and the towers' shadows.
  const tankParts: THREE.BufferGeometry[] = [];
  const tank = new THREE.CylinderGeometry(2.8, 2.8, 5, 12, 1, true);
  tank.translate(0, 6.5, 0);
  const cap = new THREE.ConeGeometry(3, 1.6, 12);
  cap.translate(0, 9.8, 0);
  const bottom = new THREE.CylinderGeometry(2.8, 2.8, 0.3, 8, 1, true);
  bottom.translate(0, 4, 0);
  tankParts.push(tank, cap, bottom);
  [[-1.7, -1.7], [1.7, -1.7], [-1.7, 1.7], [1.7, 1.7]].forEach(([x, z]) => {
    const leg = new THREE.BoxGeometry(0.35, 4, 0.35);
    leg.translate(x, 2, z);
    tankParts.push(leg);
  });
  const tankGeometry = mergeBoxes(tankParts);
  const towered = built.filter((l) => l.h > 14 && l.h < 70 && rand(l.i, 8) < 0.42);
  const tanks = new THREE.InstancedMesh(tankGeometry, undefined as any, towered.length);
  const shadowGeometry = new THREE.PlaneGeometry(1, 1);
  shadowGeometry.rotateX(-Math.PI / 2);
  const shadows = new THREE.InstancedMesh(shadowGeometry, undefined as any, towered.length);
  const fall = new THREE.Vector2(-SUN.x, -SUN.z).normalize();
  const reachOf = 10.5 / Math.tan(Math.asin(SUN.y));
  const q = new THREE.Quaternion();
  towered.forEach((lot, i) => {
    const x = lot.x + (rand(lot.i, 9) - 0.5) * 6;
    const z = lot.z + (rand(lot.i, 10) - 0.5) * 6;
    const s = 0.8 + rand(lot.i, 11) * 0.35;
    tanks.setMatrixAt(i, m.compose(new THREE.Vector3(x, lot.h, z), q.identity(), new THREE.Vector3(s, s, s)));
    // A soft dark stretch across the roof from the tower away from the sun.
    q.setFromAxisAngle(new THREE.Vector3(0, 1, 0), -Math.atan2(fall.y, fall.x));
    shadows.setMatrixAt(i, m.compose(new THREE.Vector3(x + fall.x * reachOf * s * 0.5, lot.h + 0.35, z + fall.y * reachOf * s * 0.5), q, new THREE.Vector3(reachOf * s, 1, 5.4 * s)));
  });
  const tankMaterial = new THREE.MeshBasicNodeMaterial();
  tankMaterial.colorNode = light(mix(vec3(0.3, 0.22, 0.15), vec3(0.2, 0.15, 0.11), step(0.5, fract(local.y.mul(1.2)))).mul(grain(local, 2).mul(0.3).add(0.8)), normalGeometry, local);
  const shadowMaterial = new THREE.MeshBasicNodeMaterial({ transparent: true, depthWrite: false });
  shadowMaterial.colorNode = vec3(0.02, 0.025, 0.035);
  shadowMaterial.opacityNode = smoothstep(0.5, 0.3, abs(uv().y.sub(0.5))).mul(smoothstep(0, 0.15, uv().x)).mul(smoothstep(1, 0.7, uv().x)).mul(0.55);
  tanks.material = tankMaterial;
  shadows.material = shadowMaterial;
  city.add(tanks, shadows);
  geometries.push(tankGeometry, shadowGeometry);
  materials.push(tankMaterial, shadowMaterial);

  const plant: [number, number, number, number, number, number][] = [];
  built.forEach((lot) => {
    const top = lot.h;
    const count = 1 + Math.floor(rand(lot.i, 12) * 3);
    for (let j = 0; j < count; j++) {
      const w = 2 + rand(lot.i, 13 + j) * 4;
      const d = 2 + rand(lot.i, 16 + j) * 4;
      const h = 1.5 + rand(lot.i, 19 + j) * 2.5;
      plant.push([lot.x + (rand(lot.i, 22 + j) - 0.5) * (LOT.x - w - 3), top, lot.z + (rand(lot.i, 25 + j) - 0.5) * (LOT.z - d - 3), w, h, d]);
    }
  });
  const bulkheads = new THREE.InstancedMesh(boxGeometry, undefined as any, plant.length);
  plant.forEach(([x, y, z, w, h, d], i) => bulkheads.setMatrixAt(i, m.makeScale(w, h, d).setPosition(x, y, z)));
  const bulkheadMaterial = new THREE.MeshBasicNodeMaterial();
  bulkheadMaterial.colorNode = light(mix(vec3(0.5, 0.49, 0.47), vec3(0.7, 0.7, 0.68), step(0.6, grain(local, 0.4))), normalGeometry, local);
  bulkheads.material = bulkheadMaterial;
  city.add(bulkheads);
  materials.push(bulkheadMaterial);

  // ---- Trees: along the sidewalks, and filling the parks.
  const treeGeometry = new THREE.IcosahedronGeometry(1, 0);
  const trees: [number, number, number, number][] = [];
  for (let bz = 0; bz < BLOCK.nz; bz++)
    for (let bx = 0; bx < BLOCK.nx; bx++) {
      const x0 = ORIGIN.x + bx * BLOCK.x;
      const z0 = ORIGIN.z + bz * BLOCK.z;
      for (let t = EDGE.x + 3; t < BLOCK.x - EDGE.x; t += 7) {
        [z0 + BLOCK.street + 2.2, z0 + BLOCK.z - BLOCK.street - 2.2].forEach((z, side) => {
          if (rand(bx * 97 + bz * 13 + t, side + 30) < 0.55) trees.push([x0 + t, 0, z, 2.2 + rand(bx + t, bz + side) * 1.4]);
        });
      }
    }
  lots.filter((l) => l.h === 0).forEach((lot) => {
    for (let j = 0; j < 9; j++) trees.push([lot.x + (rand(lot.i, 40 + j) - 0.5) * (LOT.x - 3), 0, lot.z + (rand(lot.i, 50 + j) - 0.5) * (LOT.z - 3), 2.6 + rand(lot.i, 60 + j) * 2]);
  });
  const treeMesh = new THREE.InstancedMesh(treeGeometry, undefined as any, trees.length);
  trees.forEach(([x, , z, r], i) => treeMesh.setMatrixAt(i, m.makeScale(r, r * 0.9, r).setPosition(x, r * 1.6, z)));
  const treeMaterial = new THREE.MeshBasicNodeMaterial();
  treeMaterial.colorNode = light(mix(vec3(0.12, 0.2, 0.07), vec3(0.24, 0.32, 0.12), grain(local, 0.9)), normalGeometry, local);
  treeMesh.material = treeMaterial;
  city.add(treeMesh);
  geometries.push(treeGeometry);
  materials.push(treeMaterial);

  // ---- Traffic: one-way avenues four lanes wide, one-way streets with a lane each way and cars parked along both
  // curbs. Each car is set on its lane once; the shader drives it along, wrapping round the city far out of view.
  const carParts: THREE.BufferGeometry[] = [];
  const body = new THREE.BoxGeometry(1.9, 1.1, 4.6);
  body.translate(0, 0.65, 0);
  const cabin = new THREE.BoxGeometry(1.7, 0.7, 2.4);
  cabin.translate(0, 1.5, -0.2);
  carParts.push(body, cabin);
  const carGeometry = mergeBoxes(carParts);
  type Car = { x: number; z: number; along: "x" | "z"; dir: number; speed: number; phase: number; paint: number[] };
  const cars: Car[] = [];
  const paints = [[0.86, 0.66, 0.12], [0.86, 0.66, 0.12], [0.85, 0.85, 0.84], [0.08, 0.08, 0.09], [0.55, 0.57, 0.6], [0.45, 0.07, 0.06], [0.12, 0.2, 0.36], [0.85, 0.85, 0.84]];
  const paintOf = (i: number) => paints[Math.floor(rand(i, 70) * paints.length)];
  for (let ax = 0; ax <= BLOCK.nx; ax++) {
    const x = ORIGIN.x + ax * BLOCK.x;
    const dir = ax % 2 ? 1 : -1;
    [-6.5, -2.2, 2.2, 6.5].forEach((lane, li) => {
      for (let j = 0; j < 9; j++) {
        const i = ax * 100 + li * 10 + j;
        cars.push({ x: x + lane, z: 0, along: "z", dir, speed: 9 + rand(i, 71) * 5, phase: rand(i, 72) * SPAN.z, paint: paintOf(i) });
      }
    });
  }
  for (let sz = 0; sz <= BLOCK.nz; sz++) {
    const z = ORIGIN.z + sz * BLOCK.z;
    const dir = sz % 2 ? 1 : -1;
    for (let j = 0; j < 7; j++) {
      const i = 5000 + sz * 10 + j;
      cars.push({ x: 0, z: z + 1.8 * dir, along: "x", dir, speed: 7 + rand(i, 73) * 4, phase: rand(i, 74) * SPAN.x, paint: paintOf(i) });
    }
    // Parked along both curbs.
    for (let j = 0; j < 46; j++) {
      const i = 9000 + sz * 100 + j;
      const side = j % 2 ? 1 : -1;
      const x = ORIGIN.x + rand(i, 75) * SPAN.x;
      const f = (((x - ORIGIN.x) % BLOCK.x) + BLOCK.x) % BLOCK.x;
      if (f < EDGE.x + 2 || f > BLOCK.x - EDGE.x - 2) continue;
      cars.push({ x, z: z + side * 5.6, along: "x", dir: side, speed: 0, phase: 0, paint: paintOf(i) });
    }
  }
  const carMesh = new THREE.InstancedMesh(carGeometry, undefined as any, cars.length);
  const drive = new Float32Array(cars.length * 4);
  const paintData = new Float32Array(cars.length * 3);
  cars.forEach((car, i) => {
    const yaw = car.along === "z" ? (car.dir > 0 ? 0 : Math.PI) : car.dir > 0 ? Math.PI / 2 : -Math.PI / 2;
    q.setFromAxisAngle(new THREE.Vector3(0, 1, 0), yaw);
    carMesh.setMatrixAt(i, m.compose(new THREE.Vector3(car.along === "z" ? car.x : ORIGIN.x, 0, car.along === "z" ? ORIGIN.z : car.z), q, new THREE.Vector3(1, 1, 1)));
    // Parked cars sit where they are; the moving ones start along their lane at their phase.
    const start = car.speed === 0 ? car.x - ORIGIN.x : car.phase;
    drive.set([car.along === "z" ? 0 : 1, car.along === "z" ? 1 : 0, car.speed * car.dir, start], i * 4);
    paintData.set(car.paint, i * 3);
  });
  const driving = instancedBufferAttribute(new THREE.InstancedBufferAttribute(drive, 4)) as any;
  const paint = instancedBufferAttribute(new THREE.InstancedBufferAttribute(paintData, 3)) as any;
  const carMaterial = new THREE.MeshBasicNodeMaterial();
  {
    const span = mix(float(SPAN.z), float(SPAN.x), driving.x);
    const travelled = mod(driving.w.add(driving.z.mul(time)), span);
    carMaterial.positionNode = positionLocal.add(vec3(driving.x, 0, driving.y).mul(travelled));
    // Roofs catch the sun; windscreens dark.
    const top = step(0.5, normalGeometry.y);
    const glassBand = step(1.15, positionLocal.y).mul(step(positionLocal.y, 1.75)).mul(float(1).sub(top));
    const colour = mix(paint, vec3(0.05, 0.06, 0.08), glassBand);
    carMaterial.colorNode = light(colour, vec3(0, top.mul(0.7).add(0.3), 0).normalize(), local);
  }
  carMesh.material = carMaterial;
  city.add(carMesh);
  geometries.push(carGeometry);
  materials.push(carMaterial);

  // ---- Clouds drifting over, between here and the city, their shadows (worked out in `light`) crossing it.
  const cloudGeometry = new THREE.PlaneGeometry(SPAN.x + 400, SPAN.z + 400);
  cloudGeometry.rotateX(-Math.PI / 2);
  cloudGeometry.translate(0, CLOUD, 0);
  const cloudMaterial = new THREE.MeshBasicNodeMaterial({ transparent: true, depthWrite: false });
  {
    const d = cloudAt(local.xz);
    const lit = cloudAt(local.xz.add(sunWay.xz.mul(14)));
    const shading = clamp(d.sub(lit).mul(3).add(0.75), 0, 1);
    const cloud = mix(vec3(0.62, 0.67, 0.76), vec3(1.12, 1.1, 1.05), shading);
    const air = float(1).sub(exp(length(positionWorld.sub(cameraPosition)).mul(-0.0013)));
    cloudMaterial.colorNode = mix(cloud, hazeColour, air.mul(0.7));
    cloudMaterial.opacityNode = d.mul(0.82);
  }
  city.add(new THREE.Mesh(cloudGeometry, cloudMaterial));
  geometries.push(cloudGeometry);
  materials.push(cloudMaterial);

  // ---- Crumbs of the broken edge falling away into the air once it is real, one now and then.
  const CRUMBS = 14;
  const crumbGeometry = new THREE.IcosahedronGeometry(0.02, 0);
  const crumbMaterial = new THREE.MeshStandardNodeMaterial({ color: "#5a4a3a", roughness: 1 });
  const crumbs = new THREE.InstancedMesh(crumbGeometry, crumbMaterial, CRUMBS);
  const middle = edge.reduce((sum, p) => sum.add(p), new THREE.Vector3()).divideScalar(edge.length);
  const crumbSeeds = Array.from({ length: CRUMBS }, (_, i) => {
    // Mostly from the far side of the hole, where they show.
    const p = edge[Math.floor((0.12 + rand(i, 80) * 0.76) * (edge.length / 2)) % edge.length];
    const out = middle.clone().sub(p).setY(0).normalize();
    return { at: p.clone().addScaledVector(out, 0.03).setY(-0.3 - rand(i, 81) * 0.12), every: 5 + rand(i, 82) * 9, phase: rand(i, 83), size: 0.5 + rand(i, 84) * 1.2, spin: new THREE.Vector3(rand(i, 85), rand(i, 86), rand(i, 87)).normalize() };
  });
  const placeCrumbs = (t: number, w: number) => {
    crumbSeeds.forEach((c, i) => {
      // Each falls for a couple of seconds, then waits its turn; none before the drawing is real.
      const cycle = (t / c.every + c.phase) % 1;
      const falling = cycle * c.every;
      const shown = t > c.phase * c.every * 0.5 && falling < 2.6 ? w : 0;
      q.setFromAxisAngle(c.spin, falling * 7);
      crumbs.setMatrixAt(i, m.compose(new THREE.Vector3(c.at.x, c.at.y - 4.9 * falling * falling, c.at.z), q, new THREE.Vector3(c.size, c.size, c.size).multiplyScalar(shown)));
    });
    crumbs.instanceMatrix.needsUpdate = true;
  };
  placeCrumbs(0, 0);
  real.add(crumbs);
  geometries.push(crumbGeometry);
  materials.push(crumbMaterial);

  // ---- Pigeons: once it is real, a flock of them rises up out of the city, out through the hole, wheels once over
  // the sidewalk and settles round the edge to walk and peck. Each is wherever its own clock puts it (nothing carried
  // from frame to frame), so it all runs as well backwards: they lift off and drop back down into the city.
  const wing = (sx: number) =>
    [
      [0.05, 0.05, 0.18, 0.06, 0.05, -0.05],
      [0.18, 0.06, 0.31, 0.0, 0.16, -0.06],
      [0.05, -0.05, 0.18, 0.06, 0.16, -0.06]
    ].map((tri) => tri.map((v, k) => (k % 2 ? v : v * sx)));
  const pigeonOutline = [
    [0, 0.16, 0.05, 0.02, -0.05, 0.02],
    [0.05, 0.02, 0.03, -0.12, -0.05, 0.02],
    [-0.05, 0.02, 0.03, -0.12, -0.03, -0.12],
    [0.03, -0.12, 0.06, -0.22, -0.06, -0.22],
    [0.03, -0.12, -0.06, -0.22, -0.03, -0.12],
    ...wing(1),
    ...wing(-1)
  ];
  const PIGEONS = 8;
  const flying = wings(pigeonOutline, PIGEONS, "#7d8189", time, 16);
  real.add(flying.mesh);
  // On the ground: a plump body, a darker head, a tail.
  const sitting = new THREE.SphereGeometry(1, 12, 8);
  sitting.scale(0.085, 0.075, 0.15);
  sitting.translate(0, 0.1, 0);
  const head = new THREE.SphereGeometry(0.042, 10, 8);
  head.translate(0, 0.19, 0.12);
  const tail = new THREE.BoxGeometry(0.07, 0.012, 0.11);
  tail.translate(0, 0.09, -0.17);
  const sittingGeometry = mergeBoxes([sitting, head, tail]);
  const sittingMaterial = new THREE.MeshStandardNodeMaterial({ roughness: 0.75 });
  sittingMaterial.colorNode = mix(mix(vec3(0.45, 0.47, 0.52), vec3(0.18, 0.2, 0.22), step(0.155, positionGeometry.y)), vec3(0.2, 0.21, 0.24), step(abs(positionGeometry.z.add(0.04)), 0.02).mul(step(0.13, positionGeometry.y)));
  const settled = new THREE.InstancedMesh(sittingGeometry, sittingMaterial, PIGEONS);
  settled.castShadow = true;
  real.add(settled);
  // Where each comes down: round the hole on the sidewalk, clear of the road, the stoops and the tree pits.
  const perches = [[-2.35, -0.9], [-2.2, -2.8], [-2.0, -4.7], [2.3, -0.4], [2.45, -2.3], [2.2, -4.3], [0.9, 1.35], [-0.8, -5.7]].map(([x, z]) => new THREE.Vector3(x, 0, z));
  const pFrom = new THREE.Vector3();
  const pUnder = new THREE.Vector3();
  const pOver = new THREE.Vector3();
  const pBend = new THREE.Vector3();
  const pAt = new THREE.Vector3();
  const pNext = new THREE.Vector3();
  const LAND = 5.2;
  const pigeonPath = (into: THREE.Vector3, i: number, u: number) => {
    pFrom.set(middle.x + (i - 3.5) * 0.9, -9, middle.z - 22 - (i % 3) * 3);
    pUnder.set(middle.x + (i - 3.5) * 0.18, -0.8, middle.z + 0.2 * Math.sin(i * 1.9));
    pOver.set(pUnder.x * 1.4, 1.7 + 0.2 * (i % 3), pUnder.z);
    if (u < 1.8) return glide(into, pFrom, pUnder, u / 1.8);
    if (u < 2.3) return into.lerpVectors(pUnder, pOver, (u - 1.8) / 0.5);
    // Swinging round wide and gliding down to its perch.
    const f = Math.min(1, (u - 2.3) / (LAND - 2.3));
    const perch = perches[i];
    pBend.set(perch.x * 1.6 - pOver.x * 0.3, 2.6, (perch.z + pOver.z) / 2 + (i % 2 ? 1.6 : -1.6));
    return into.copy(pOver).multiplyScalar((1 - f) * (1 - f)).addScaledVector(pBend, 2 * f * (1 - f)).addScaledVector(perch, f * f);
  };
  const sitM = new THREE.Matrix4();
  const sitQ = new THREE.Quaternion();
  const sitE = new THREE.Euler(0, 0, 0, "YXZ");
  const sitS = new THREE.Vector3();
  const hidden = new THREE.Matrix4().makeScale(0, 0, 0);
  const placePigeons = (t: number) => {
    for (let i = 0; i < PIGEONS; i++) {
      const u = t - (2.6 + i * 0.3);
      if (u <= 0 || u >= LAND) {
        flying.place(i, pAt, pNext, 0);
      } else {
        pigeonPath(pAt, i, u);
        pigeonPath(pNext, i, u + 0.03).sub(pAt);
        flying.place(i, pAt, pNext, THREE.MathUtils.smoothstep(u, 0, 0.6));
      }
      if (u < LAND) {
        settled.setMatrixAt(i, hidden);
        continue;
      }
      // Down: pottering about its perch, turning, bobbing its head to peck.
      const w = u - LAND;
      const perch = perches[i];
      pAt.set(perch.x + 0.18 * Math.sin(w * 0.35 + i), 0, perch.z + 0.14 * (Math.cos(w * 0.28 + i * 2) - Math.cos(i * 2)));
      pAt.x -= 0.18 * Math.sin(i);
      const peck = Math.pow(Math.max(0, Math.sin(w * 2.3 + i * 1.7)), 8) * 0.55;
      sitE.set(peck, i * 0.8 + 0.9 * Math.sin(w * 0.3 + i) + w * 0.05, 0);
      settled.setMatrixAt(i, sitM.compose(pAt, sitQ.setFromEuler(sitE), sitS.setScalar(1)));
    }
    flying.done();
    settled.instanceMatrix.needsUpdate = true;
  };
  placePigeons(0);
  geometries.push(flying.geometry, sittingGeometry);
  materials.push(flying.material, sittingMaterial);

  const capped = nearDepth(edge);
  real.add(capped.mesh);
  const shade = shadeFor(edge);
  geometries.push(shade.geometry, capped.geometry);
  materials.push(shade.material, capped.material);
  const extent = [...edge];
  return {
    real,
    shade: shade.mesh,
    edge,
    extent,
    covers: footprint(extent),
    inside,
    animate: (t) => {
      // Once real: the traffic moves off along the streets, the clouds and their shadows drift over, windows flash,
      // the roots stir and crumbs fall away from the edge, and a flock of pigeons rises out into the street and settles.
      const w = wakeAt(t);
      time.value = wokenFor(t);
      wake.value = w;
      placeCrumbs(t, w);
      placePigeons(t);
    },
    geometries,
    materials
  };
}
