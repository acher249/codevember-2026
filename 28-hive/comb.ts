/* eslint-disable @typescript-eslint/no-explicit-any -- TSL's node types do not model every operator. */
import * as THREE from "three/webgpu";
import { attribute, cameraPosition, clamp, cos, dot, float, max, mix, mx_noise_float, normalGeometry, normalize, positionGeometry, positionWorld, pow, select, sin, smoothstep, texture, transformNormalToView, uniform, vec3 } from "three/tsl";
import type { Lighting } from "./light";
import { honeyShade } from "./look";

// The comb: one face of a frame of capped honey, centimetres, its rims on z = 0 and the cells running back into it.
// Every cell is one instance of a single shape (its six walls, the rim, the wax cap and the honey under it), placed and
// coloured from per-cell data, and a small texture holds what has been done to each: the cap still on or cut away,
// how full of honey it is. Cutting only ever writes that texture.

export const COMB = { width: 42, height: 20 };
// Worker cells: 5.4 mm across the flats, a centimetre deep.
export const CELL = 0.54;
const DEPTH = 1.0;
// Half the wall, and the rim's bead on top of it.
const WALL = 0.03;
export const NX = Math.floor(COMB.width / CELL) - 1;
export const NY = Math.floor(COMB.height / (CELL * 0.866)) - 1;
const ROW = CELL * 0.866;

// The centre of cell (i, j): rows run across, every other one shifted half a cell.
export function cellCentre(i: number, j: number, out: THREE.Vector2) {
  const x0 = -((NX - 0.5) * CELL) / 2;
  const y0 = -((NY - 1) * ROW) / 2;
  return out.set(x0 + i * CELL + (j % 2) * CELL * 0.5, y0 + j * ROW);
}

// Which cell a point on the face is in (the nearest centre), or -1.
export function cellAt(x: number, y: number) {
  const y0 = -((NY - 1) * ROW) / 2;
  const x0 = -((NX - 0.5) * CELL) / 2;
  const jf = (y - y0) / ROW;
  let best = -1;
  let bestD = Infinity;
  for (let j = Math.floor(jf); j <= Math.floor(jf) + 1; j++) {
    if (j < 0 || j >= NY) continue;
    const i = Math.round((x - x0 - (j % 2) * CELL * 0.5) / CELL);
    for (let k = i - 1; k <= i + 1; k++) {
      if (k < 0 || k >= NX) continue;
      const cx = x0 + k * CELL + (j % 2) * CELL * 0.5;
      const cy = y0 + j * ROW;
      const d = (x - cx) ** 2 + (y - cy) ** 2;
      if (d < bestD) {
        bestD = d;
        best = j * NX + k;
      }
    }
  }
  return best;
}

// One cell, around its own axis: parts 0 walls, 1 rim, 2 cap, 3 honey. `aRing` is how far out from the axis a vertex
// is (0 at the middle, 1 at the wall), for the cap's dome and the honey's meniscus.
function cellShape() {
  const apothem = CELL / 2;
  const inner = apothem - WALL;
  const corner = (k: number, a: number) => {
    const angle = Math.PI / 2 + (k * Math.PI) / 3;
    const r = a / Math.cos(Math.PI / 6);
    return [Math.cos(angle) * r, Math.sin(angle) * r];
  };
  const pos: number[] = [];
  const nor: number[] = [];
  const part: number[] = [];
  const ring: number[] = [];
  const index: number[] = [];
  const vert = (x: number, y: number, z: number, nx: number, ny: number, nz: number, p: number, r: number) => {
    pos.push(x, y, z);
    const l = Math.hypot(nx, ny, nz) || 1;
    nor.push(nx / l, ny / l, nz / l);
    part.push(p);
    ring.push(r);
    return pos.length / 3 - 1;
  };
  // Walls: each face of the hexagon from the rim down, facing in. Split part way down so the light can fall off.
  const levels = [0, -0.06, -0.35, -DEPTH];
  for (let k = 0; k < 6; k++) {
    const [ax, ay] = corner(k, inner);
    const [bx, by] = corner(k + 1, inner);
    const mx = (ax + bx) / 2;
    const my = (ay + by) / 2;
    const base = pos.length / 3;
    for (const z of levels) {
      vert(ax, ay, z, -mx, -my, 0, 0, 1);
      vert(bx, by, z, -mx, -my, 0, 0, 1);
    }
    for (let l = 0; l < levels.length - 1; l++) {
      const a = base + l * 2;
      index.push(a, a + 2, a + 1, a + 1, a + 2, a + 3);
    }
  }
  // The rim: a rounded bead from the inside edge of the wall over to the cell's boundary, where its neighbour's begins.
  for (let k = 0; k < 6; k++) {
    const [ax, ay] = corner(k, inner);
    const [bx, by] = corner(k + 1, inner);
    const [cx, cy] = corner(k, apothem);
    const [dx, dy] = corner(k + 1, apothem);
    const mx = (ax + bx) / 2;
    const my = (ay + by) / 2;
    const out = Math.hypot(mx, my);
    // Inner edge leans in, the top faces out of the comb, the outer edge is where two cells' rims meet.
    const base = pos.length / 3;
    vert(ax, ay, -0.012, -mx / out, -my / out, 0.6, 1, 1);
    vert(bx, by, -0.012, -mx / out, -my / out, 0.6, 1, 1);
    vert(cx, cy, 0, mx / out, my / out, 0.9, 1, 1);
    vert(dx, dy, 0, mx / out, my / out, 0.9, 1, 1);
    index.push(base, base + 2, base + 1, base + 1, base + 2, base + 3);
  }
  // The cap and the honey: a fan in two rings, its height worked out in the shader from `aRing`.
  const fan = (p: number, z: number, facing: number) => {
    const centre = vert(0, 0, z, 0, 0, facing, p, 0);
    const rings = [0.55, 1];
    const first = pos.length / 3;
    // The cap domes out of the cell (its normals lean outward toward its rim); the honey's meniscus dips in the middle.
    const lean = p === 2 ? 2.2 : -1.2;
    for (const r of rings)
      for (let k = 0; k < 6; k++) {
        const [x, y] = corner(k, inner * r + (p === 2 && r === 1 ? 0.004 : 0));
        vert(x, y, z, x * lean, y * lean, facing, p, r);
      }
    for (let k = 0; k < 6; k++) {
      const a = first + k;
      const b = first + ((k + 1) % 6);
      index.push(centre, a, b);
      const c = a + 6;
      const d = b + 6;
      index.push(a, c, b, b, c, d);
    }
  };
  fan(2, -0.05, 1);
  fan(3, -0.22, 1);
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute("normal", new THREE.Float32BufferAttribute(nor, 3));
  g.setAttribute("aPart", new THREE.Float32BufferAttribute(part, 1));
  g.setAttribute("aRing", new THREE.Float32BufferAttribute(ring, 1));
  g.setIndex(index);
  return g;
}

export type Comb = ReturnType<typeof buildComb>;

export function buildComb(l: Lighting) {
  const count = NX * NY;
  const geometry = new THREE.InstancedBufferGeometry().copy(cellShape() as any) as THREE.InstancedBufferGeometry;
  geometry.instanceCount = count;
  // Per cell: its centre and where it reads its state; and its own randoms (cap height, colour, how full).
  const cells = new Float32Array(count * 4);
  const seeds = new Float32Array(count * 4);
  const c = new THREE.Vector2();
  let seed = 9187;
  const random = () => ((seed = (seed * 16807) % 2147483647) - 1) / 2147483646;
  for (let j = 0; j < NY; j++)
    for (let i = 0; i < NX; i++) {
      const n = j * NX + i;
      cellCentre(i, j, c);
      cells.set([c.x, c.y, (i + 0.5) / NX, (j + 0.5) / NY], n * 4);
      seeds.set([random(), random(), random(), random()], n * 4);
    }
  geometry.setAttribute("aCell", new THREE.InstancedBufferAttribute(cells, 4));
  geometry.setAttribute("aSeed", new THREE.InstancedBufferAttribute(seeds, 4));
  geometry.boundingSphere = new THREE.Sphere(new THREE.Vector3(), 30);

  // The state of every cell: r the cap (1 on, falling to 0 as it is cut away), g the honey (1 full), b a smear of honey
  // over the rim where the knife has been.
  const data = new Float32Array(count * 4);
  for (let n = 0; n < count; n++) {
    // A few cells round the edges were never capped, and hold a little glistening nectar.
    const [x, y] = [cells[n * 4], cells[n * 4 + 1]];
    const edge = Math.max(Math.abs(x) / (COMB.width / 2), Math.abs(y) / (COMB.height / 2));
    const open = edge > 0.93 && seeds[n * 4 + 3] < 0.45;
    // And here and there inside, a cell left empty, or never filled.
    const empty = !open && seeds[n * 4 + 3] > 0.982;
    data.set([open || empty ? 0 : 1, open ? 0.35 + seeds[n * 4 + 2] * 0.4 : empty ? 0 : 1, 0, 0], n * 4);
  }
  const state = new THREE.DataTexture(data, NX, NY, THREE.RGBAFormat, THREE.FloatType);
  state.magFilter = state.minFilter = THREE.NearestFilter;
  state.needsUpdate = true;

  const at = attribute("aCell", "vec4") as any;
  const s = attribute("aSeed", "vec4") as any;
  const part = attribute("aPart", "float") as any;
  const ringA = attribute("aRing", "float") as any;
  const cell = texture(state, at.zw).level(float(0) as any) as any;
  const capOn = cell.r as any;
  const full = cell.g as any;
  const isCap = part.equal(2) as any;
  const isHoney = part.equal(3) as any;
  // Caps sit at slightly different heights, domed out of the comb; a cut cap lifts and shrinks away.
  const dome = float(1).sub(ringA.mul(ringA)).mul(s.x.mul(0.05).add(0.045)) as any;
  const lift = float(1).sub(capOn) as any;
  // A cap the knife tore rather than took cleanly stays, hinged at one side and leaning up off its cell.
  const hinge = vec3(cos(s.w.mul(6.283)), sin(s.w.mul(6.283)), 0) as any;
  const capZ = dome.add(s.y.mul(0.03)).add(lift.mul(0.12)).add(positionGeometry.x.mul(hinge.x).add(positionGeometry.y.mul(hinge.y)).add(0.27).mul(lift.mul(1.4))) as any;
  const capScale = smoothstep(0, 0.6, capOn).mul(0.98).add(0.02) as any;
  // Honey: down in the cell as far as it has drained, its meniscus curving up to the walls.
  const honeyZ = float(0.2).sub(float(1).sub(full).mul(0.65)).add(ringA.mul(ringA).mul(0.06)) as any;
  // A torn cap is crumpled as well as lifted: shrunk and buckled.
  const crumple = mx_noise_float(positionGeometry.mul(14).add(s.xyz.mul(30))).mul(lift).mul(0.12) as any;
  const xy = select(isCap, positionGeometry.xy.mul(capScale.mul(float(1).sub(lift.mul(0.35)))), positionGeometry.xy) as any;
  const z = positionGeometry.z.add(select(isCap, capZ.add(crumple), float(0))).add(select(isHoney, honeyZ, float(0))) as any;
  // Hidden parts go behind the comb's back wall, out of sight (a cap fully cut; honey under a cap).
  const hide = select(isCap, capOn.lessThan(0.02), isHoney.and(capOn.greaterThan(0.98).or(full.lessThan(0.03)))) as any;
  const material = new THREE.MeshPhysicalNodeMaterial();
  material.positionNode = vec3(xy.add(at.xy), select(hide, float(-3), z));

  // Wax: pale cream caps, warmer walls; old comb darker near the frame. Honey a deep amber, glassy.
  const n1 = mx_noise_float(positionWorld.mul(0.6)) as any;
  const n2 = mx_noise_float(positionWorld.mul(14)) as any;
  // Caps vary: fresh white wax, yellower, and in drifts, older caps stained darker by the bees walking over them.
  const stain = smoothstep(0.15, 0.75, mx_noise_float(at.xy.mul(0.09).add(3.1)).mul(0.5).add(0.5)) as any;
  const waxCap = mix(mix(vec3(0.86, 0.66, 0.3), vec3(0.96, 0.86, 0.6), s.z.mul(0.6).add(n1.mul(0.3)).add(0.2)), vec3(0.7, 0.5, 0.2), stain.mul(0.3).add(s.z.mul(0.08))) as any;
  const waxWall = mix(vec3(0.72, 0.46, 0.12), vec3(0.86, 0.62, 0.22), n1.mul(0.5).add(0.5)) as any;
  const honeyColour = vec3(0.42, 0.15, 0.01) as any;
  const wet = cell.b as any;
  const colour = select(isHoney, vec3(0), select(isCap, mix(waxCap.mul(n2.mul(0.08).add(0.96)), vec3(0.62, 0.36, 0.08), lift.mul(0.7)), mix(waxWall, honeyColour.mul(1.6), wet.mul(0.22)))) as any;
  material.colorNode = colour;
  material.roughnessNode = select(isHoney, float(1), select(isCap, float(0.5).add(n2.mul(0.12)), mix(float(0.42), float(0.12), wet))) as any;
  material.clearcoatNode = select(isHoney, float(0), wet) as any;
  material.clearcoatRoughnessNode = float(0.04);
  // Fine wrinkles in the wax caps.
  material.normalNode = transformNormalToView(select(isCap, normalize(normalGeometry.add(vec3(mx_noise_float(positionWorld.mul(9)), mx_noise_float(positionWorld.mul(9).add(13.1)), 0).mul(0.25))), normalGeometry)) as any;

  // Light through the comb from behind: wax and honey glow amber where the sun is behind them. Thin walls and the open
  // honey most; the caps, with honey behind them, less; the deep walls darken as the light goes into the cell.
  const toEye = normalize(cameraPosition.sub(positionWorld)) as any;
  const through = pow(max(dot(toEye, l.toSun.negate()), 0), 2.5) as any;
  const deep = smoothstep(-1.0, -0.1, positionGeometry.z) as any;
  const thickness = select(isHoney, float(0.75), select(isCap, float(0.42), deep.mul(0.6).add(0.15))) as any;
  const glowTint = select(isCap, vec3(1.0, 0.55, 0.12), vec3(1.0, 0.42, 0.05)) as any;
  const inCell = honeyShade(l, normalGeometry, normalize(positionWorld.sub(cameraPosition)), float(1), positionWorld, 0) as any;
  material.emissiveNode = select(isHoney, inCell, (l.sun as any).mul(glowTint).mul(through.mul(0.85).add(0.06)).mul(thickness).mul(0.16)) as any;
  const mesh = new THREE.Mesh(geometry, material);
  mesh.castShadow = true;
  mesh.receiveShadow = true;
  mesh.frustumCulled = false;

  // Behind the cells: the comb's midrib and its back face, wax, so the gaps at the edges show wax and not daylight.
  const backGeometry = new THREE.BoxGeometry(COMB.width + 0.6, COMB.height + 0.6, 1.6).translate(0, 0, -DEPTH - 0.8);
  const backMaterial = new THREE.MeshStandardNodeMaterial({ roughness: 0.6 });
  backMaterial.colorNode = mix(vec3(0.62, 0.38, 0.1), vec3(0.8, 0.55, 0.2), mx_noise_float(positionWorld.mul(0.8)).mul(0.5).add(0.5));
  backMaterial.emissiveNode = (l.sun as any).mul(vec3(1, 0.45, 0.08)).mul(clamp(pow(max(dot(normalize(cameraPosition.sub(positionWorld)), l.toSun.negate()), 0), 2.5), 0, 1).mul(0.1).add(0.02));
  const back = new THREE.Mesh(backGeometry, backMaterial);
  back.receiveShadow = true;

  const group = new THREE.Group();
  group.add(mesh, back);
  const u = { time: uniform(0) };
  return { group, mesh, state, data, cells, seeds, count, u, geometries: [geometry, backGeometry], materials: [material, backMaterial], textures: [state] };
}
