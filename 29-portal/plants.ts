import { mergeGeometries, mergeVertices } from "three/addons/utils/BufferGeometryUtils.js";
import * as THREE from "three/webgpu";
import {
  abs,
  attribute,
  cameraPosition,
  cross,
  dot,
  float,
  Fn,
  mix,
  normalGeometry,
  normalize,
  normalLocal,
  positionGeometry,
  positionWorld,
  pow,
  sin,
  smoothstep,
  texture,
  time,
  uniform,
  uv,
  vec2,
  vec3
} from "three/tsl";
import { mulberry32 } from "../shared/engine/random";
import type { QualityTier } from "../shared/engine/types";
import type { Ground } from "./grime";
import { flagJoint, type Room } from "./world";

/* eslint-disable @typescript-eslint/no-explicit-any -- TSL's node types do not model every operator. */

// What has grown over the rooms since anyone last swept them: ivy climbing the walls and piers and hanging in tails from
// every ledge, ferns and grass come up along the walls' feet and in the planters, a tree or two, pots on the plinths and
// hung from the beams, and broken stone gathered in the corners. All dressing: none of it is a box in world.ts, so you
// walk through it and portals land behind it.
//
// Every leaf, fern and tuft is one instance of a few shapes, placed by hand-written rules at load, drawn with materials
// shared by all four rooms. Each instance carries where it is, which way it faces, its colour, and how freely it hangs;
// the vertex stage turns and places it and stirs it in the air, more the further it hangs from where it is held.

// Fine detail (grass, ferns, small leaves and flowers) goes on its own layer: the main camera draws it, and the
// portals' view cameras (layers 0 and STUB_LAYER only) leave it out, since a view drawn at 0.6× resolution shows little
// of it. Anything whose absence a view would show (the trees beyond the walls, the birds against the sky) stays on 0.
export const DETAIL_LAYER = 14;

// Set for the room on show.
export const windAmount = uniform(0.3);
export const sunDirection = uniform(new THREE.Vector3(0, 1, 0));
export const sunColour = uniform(new THREE.Color());
// How much light comes through a leaf from behind (strong in an open court, faint by moonlight).
export const throughLeaf = uniform(0.5);

type V3 = THREE.Vector3;
const v3 = (x = 0, y = 0, z = 0) => new THREE.Vector3(x, y, z);
const UP = v3(0, 1, 0);

// ---- Shapes ---------------------------------------------------------------------------------------------------------

// An ivy leaf: three pointed lobes over a heart-shaped base, cupped a little and its tip drooping, held at the stalk
// (the origin) and pointing up its own y, facing +z.
function ivyLeaf() {
  const outline = [
    [0, 0.06],
    [0.3, 0.02],
    [0.52, 0.3],
    [0.34, 0.44],
    [0.2, 0.74],
    [0, 1.0],
    [-0.2, 0.74],
    [-0.34, 0.44],
    [-0.52, 0.3],
    [-0.3, 0.02]
  ];
  const lift = (x: number, y: number) => -0.16 * x * x + 0.06 * y - 0.1 * y * y * y;
  const position: number[] = [0, 0.42, lift(0, 0.42)];
  const uvs: number[] = [0.5, 0.42];
  for (const [x, y] of outline) {
    position.push(x, y, lift(x, y));
    uvs.push(x + 0.5, y);
  }
  const index: number[] = [];
  for (let i = 0; i < outline.length; i++) index.push(0, 1 + i, 1 + ((i + 1) % outline.length));
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.Float32BufferAttribute(position, 3));
  g.setAttribute("uv", new THREE.Float32BufferAttribute(uvs, 2));
  g.setIndex(index);
  g.computeVertexNormals();
  return g;
}

// A plain leaf (the trees', and the trailing plants'): a long oval folded a little along its midrib.
function ovalLeaf(N = 4, width = 0.26) {
  const position: number[] = [];
  const uvs: number[] = [];
  const index: number[] = [];
  for (let i = 0; i <= N; i++) {
    const s = i / N;
    const w = width * Math.pow(Math.sin(Math.PI * Math.min(0.999, s * 0.92 + 0.04)), 0.75);
    const fold = w * 0.35;
    const droop = -0.12 * s * s;
    position.push(-w, s, fold + droop, 0, s, droop, w, s, fold + droop);
    uvs.push(0.5 - w, s, 0.5, s, 0.5 + w, s);
  }
  for (let i = 0; i < N; i++) {
    const a = i * 3;
    const b = a + 3;
    index.push(a, a + 1, b + 1, a, b + 1, b, a + 1, a + 2, b + 2, a + 1, b + 2, b + 1);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.Float32BufferAttribute(position, 3));
  g.setAttribute("uv", new THREE.Float32BufferAttribute(uvs, 2));
  g.setIndex(index);
  g.computeVertexNormals();
  return g;
}

// A fern (after Burrow's, after Spore's): fronds arching up and out from one crown, each a stalk with leaflets down both
// sides, longest in the middle of the frond; the leaflets' toothed outline is cut in the shader.
function fernShape(seed: number, FRONDS = 9, PAIRS = 12) {
  const position: number[] = [];
  const uvs: number[] = [];
  const index: number[] = [];
  const rand = mulberry32(seed);
  for (let f = 0; f < FRONDS; f++) {
    const turn = (f / FRONDS) * Math.PI * 2 + rand() * 0.5;
    const out = v3(Math.cos(turn), 0, Math.sin(turn));
    const reach = 0.75 + rand() * 0.35;
    const lift = 0.55 + rand() * 0.3;
    const at = (s: number) =>
      out
        .clone()
        .multiplyScalar(s * reach)
        .add(v3(0, Math.sin(s * Math.PI * 0.75) * lift - s * s * 0.3, 0));
    for (let k = 0; k < PAIRS; k++) {
      const s = 0.14 + (k / (PAIRS - 1)) * 0.84;
      const p = at(s);
      const tangent = at(Math.min(1, s + 0.01))
        .sub(at(Math.max(0, s - 0.01)))
        .normalize();
      const sideways = v3().crossVectors(tangent, UP).normalize();
      const length = 0.21 * Math.pow(Math.sin((Math.PI * (s - 0.08)) / 0.94), 0.8) * reach;
      const width = length * 0.3;
      for (const side of [-1, 1]) {
        const dir = sideways.clone().multiplyScalar(side).addScaledVector(tangent, 0.4).addScaledVector(UP, -0.12).normalize();
        const across = v3()
          .crossVectors(dir, UP)
          .normalize()
          .multiplyScalar(width * 0.5);
        const tip = p.clone().addScaledVector(dir, length);
        const droop = UP.clone().multiplyScalar(-length * 0.08);
        const v = position.length / 3;
        for (const [q, u, w] of [
          [p.clone().sub(across), 0, 0],
          [p.clone().add(across), 0, 1],
          [tip.clone().add(across).add(droop), 1, 1],
          [tip.clone().sub(across).add(droop), 1, 0]
        ] as [V3, number, number][]) {
          position.push(q.x, q.y, q.z);
          uvs.push(u, w);
        }
        index.push(v, v + 1, v + 2, v, v + 2, v + 3);
      }
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.Float32BufferAttribute(position, 3));
  g.setAttribute("uv", new THREE.Float32BufferAttribute(uvs, 2));
  g.setIndex(index);
  g.computeVertexNormals();
  return g;
}

// A clump of grass: blades from a palm's width of ground, each tapering in two segments to a point and bowing out under
// its own weight, the outer ones leaning furthest; each blade carries its own shade (`aShade`: most green, some yellowing,
// a few dead and straw-brown). Every blade's root is on the ground (y = 0), so a clump stands on what it is put on.
// `oneSided`: every blade comes up from the back of the clump and leans out toward +z, as grass does at the foot of a
// wall, growing out from it to the light (turned so +z points away from the wall, it stays clear of it).
function tuftShape(seed: number, blades = 18, radius = 0.12, tall = 0.32, oneSided = false) {
  const rand = mulberry32(seed);
  const position: number[] = [];
  const uvs: number[] = [];
  const shade: number[] = [];
  for (let b = 0; b < blades; b++) {
    const out = Math.sqrt(rand());
    const d = out * radius;
    let x: number;
    let z: number;
    let way: number;
    if (oneSided) {
      const a = (rand() - 0.5) * Math.PI * 0.9;
      x = Math.sin(a) * d;
      z = Math.cos(a) * d * 0.7 - radius * 0.1;
      // As an angle from +x, like the round clump's.
      way = Math.PI / 2 - (a * 0.8 + (rand() - 0.5) * 0.7);
    } else {
      const a = rand() * Math.PI * 2;
      x = Math.cos(a) * d;
      z = Math.sin(a) * d;
      way = a + (rand() - 0.5) * 1.2;
    }
    const h = tall * (0.35 + rand() * 0.65);
    // Outer blades lean further, and the tallest bow over at the tip.
    const lean = (0.15 + out * 0.45 + rand() * 0.25) * h;
    const w = 0.007 + rand() * 0.008;
    const side = way + Math.PI / 2;
    const sx = Math.cos(side);
    const sz = Math.sin(side);
    const at = (s: number) => {
      const bow = lean * Math.pow(s, 1.7);
      return [x + Math.cos(way) * bow, h * (s - 0.18 * s * s * (lean / h)), z + Math.sin(way) * bow];
    };
    const p0 = at(0);
    const p1 = at(0.55);
    const p2 = at(1);
    const w1 = w * 0.8;
    const L0 = [p0[0] - sx * w, p0[1], p0[2] - sz * w];
    const R0 = [p0[0] + sx * w, p0[1], p0[2] + sz * w];
    const L1 = [p1[0] - sx * w1, p1[1], p1[2] - sz * w1];
    const R1 = [p1[0] + sx * w1, p1[1], p1[2] + sz * w1];
    position.push(...L0, ...R0, ...R1, ...L0, ...R1, ...L1, ...L1, ...R1, ...p2);
    uvs.push(0, 0, 1, 0, 1, 0.55, 0, 0, 1, 0.55, 0, 0.55, 0, 0.55, 1, 0.55, 0.5, 1);
    const r = rand();
    const tone = r < 0.72 ? r * 0.9 : r < 0.9 ? 0.72 + (r - 0.72) : 0.92 + (r - 0.9) * 0.8;
    for (let k = 0; k < 9; k++) shade.push(tone);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.Float32BufferAttribute(position, 3));
  g.setAttribute("uv", new THREE.Float32BufferAttribute(uvs, 2));
  g.setAttribute("aShade", new THREE.Float32BufferAttribute(shade, 1));
  g.computeVertexNormals();
  return g;
}

// A terracotta pot, as a lathe: foot, flared body, rolled rim, and a sunk disc of earth.
function potShape() {
  const profile = [
    [0.0, 0.0],
    [0.15, 0.0],
    [0.16, 0.02],
    [0.2, 0.3],
    [0.23, 0.32],
    [0.235, 0.37],
    [0.21, 0.375],
    [0.2, 0.33],
    [0.0, 0.33]
  ].map(([x, y]) => new THREE.Vector2(x, y));
  const g = new THREE.LatheGeometry(profile, 20);
  g.deleteAttribute("uv");
  return g;
}

// ---- Instances ------------------------------------------------------------------------------------------------------

// A list of instances of one shape: where each is held (and its size), which way it is turned, its colour, and how
// freely it moves.
class Batch {
  pos: number[] = [];
  quat: number[] = [];
  tint: number[] = [];
  get count() {
    return this.pos.length / 4;
  }
  add(at: V3, q: THREE.Quaternion, size: number, colour: THREE.Color, sway: number) {
    this.pos.push(at.x, at.y, at.z, size);
    this.quat.push(q.x, q.y, q.z, q.w);
    this.tint.push(colour.r, colour.g, colour.b, sway);
  }
}

const basis = new THREE.Matrix4();
const xAxis = v3();
const yAxis = v3();
// Turned so that the shape's +y points along `up` and its +z along `facing` (made square to it).
function facingQuat(facing: V3, up: V3, out = new THREE.Quaternion()) {
  const n = facing.clone().normalize();
  yAxis.copy(up).addScaledVector(n, -up.dot(n));
  if (yAxis.lengthSq() < 1e-6) yAxis.set(n.y, n.z, n.x).addScaledVector(n, -n.dot(v3(n.y, n.z, n.x)));
  yAxis.normalize();
  xAxis.crossVectors(yAxis, n);
  basis.makeBasis(xAxis, yAxis, n);
  return out.setFromRotationMatrix(basis);
}

function instanced(shape: THREE.BufferGeometry, batch: Batch) {
  const g = new THREE.InstancedBufferGeometry();
  if (shape.index) g.setIndex(shape.index.clone());
  for (const name of ["position", "normal", "uv", "aShade"]) {
    const a = shape.getAttribute(name);
    if (a) g.setAttribute(name, (a as THREE.BufferAttribute).clone());
  }
  g.setAttribute("iPos", new THREE.InstancedBufferAttribute(new Float32Array(batch.pos), 4));
  g.setAttribute("iQuat", new THREE.InstancedBufferAttribute(new Float32Array(batch.quat), 4));
  g.setAttribute("iTint", new THREE.InstancedBufferAttribute(new Float32Array(batch.tint), 4));
  g.instanceCount = batch.count;
  return g;
}

// ---- Stems ----------------------------------------------------------------------------------------------------------

// Every vine's stem as one mesh: a thin three-sided tube along each run of points, tapering, each vertex carrying how
// freely it hangs so it sways with its leaves.
class Stems {
  position: number[] = [];
  normal: number[] = [];
  sway: number[] = [];
  index: number[] = [];
  add(points: V3[], radius: [number, number], swayAt: (i: number) => number, sides = 3) {
    if (points.length < 2) return;
    const base = this.position.length / 3;
    const t = v3();
    const a = v3();
    const b = v3();
    for (let i = 0; i < points.length; i++) {
      t.copy(points[Math.min(points.length - 1, i + 1)]).sub(points[Math.max(0, i - 1)]);
      if (t.lengthSq() < 1e-10) t.set(0, 1, 0);
      t.normalize();
      a.set(t.y, t.z, t.x).cross(t);
      if (a.lengthSq() < 1e-6) a.set(1, 0, 0).cross(t);
      a.normalize();
      b.crossVectors(t, a);
      const r = radius[0] + (radius[1] - radius[0]) * (i / (points.length - 1));
      for (let k = 0; k < sides; k++) {
        const th = (k / sides) * Math.PI * 2;
        const nx = a.x * Math.cos(th) + b.x * Math.sin(th);
        const ny = a.y * Math.cos(th) + b.y * Math.sin(th);
        const nz = a.z * Math.cos(th) + b.z * Math.sin(th);
        this.position.push(points[i].x + nx * r, points[i].y + ny * r, points[i].z + nz * r);
        this.normal.push(nx, ny, nz);
        this.sway.push(swayAt(i));
      }
    }
    for (let i = 0; i < points.length - 1; i++)
      for (let k = 0; k < sides; k++) {
        const p = base + i * sides + k;
        const q = base + i * sides + ((k + 1) % sides);
        const p2 = p + sides;
        const q2 = q + sides;
        this.index.push(p, q, q2, p, q2, p2);
      }
  }
  build() {
    const g = new THREE.BufferGeometry();
    g.setAttribute("position", new THREE.Float32BufferAttribute(this.position, 3));
    g.setAttribute("normal", new THREE.Float32BufferAttribute(this.normal, 3));
    g.setAttribute("aSway", new THREE.Float32BufferAttribute(this.sway, 1));
    g.setIndex(this.index);
    return g;
  }
}

// A tube with more sides and its own uv round and along it, for bark.
class Wood {
  parts: THREE.BufferGeometry[] = [];
  add(points: V3[], radii: number[], sides = 7) {
    const position: number[] = [];
    const normal: number[] = [];
    const uvs: number[] = [];
    const index: number[] = [];
    const t = v3();
    const a = v3(1, 0, 0);
    const b = v3();
    let along = 0;
    for (let i = 0; i < points.length; i++) {
      if (i > 0) along += points[i].distanceTo(points[i - 1]);
      t.copy(points[Math.min(points.length - 1, i + 1)])
        .sub(points[Math.max(0, i - 1)])
        .normalize();
      // Carried along from ring to ring, so the tube never twists.
      a.addScaledVector(t, -a.dot(t));
      if (a.lengthSq() < 1e-6) a.set(t.y, t.z, t.x).cross(t);
      a.normalize();
      b.crossVectors(t, a);
      for (let k = 0; k <= sides; k++) {
        const th = (k / sides) * Math.PI * 2;
        const nx = a.x * Math.cos(th) + b.x * Math.sin(th);
        const ny = a.y * Math.cos(th) + b.y * Math.sin(th);
        const nz = a.z * Math.cos(th) + b.z * Math.sin(th);
        position.push(points[i].x + nx * radii[i], points[i].y + ny * radii[i], points[i].z + nz * radii[i]);
        normal.push(nx, ny, nz);
        uvs.push(k / sides, along * 1.2);
      }
    }
    const ring = sides + 1;
    for (let i = 0; i < points.length - 1; i++)
      for (let k = 0; k < sides; k++) {
        const p = i * ring + k;
        index.push(p, p + 1, p + ring + 1, p, p + ring + 1, p + ring);
      }
    const g = new THREE.BufferGeometry();
    g.setAttribute("position", new THREE.Float32BufferAttribute(position, 3));
    g.setAttribute("normal", new THREE.Float32BufferAttribute(normal, 3));
    g.setAttribute("uv", new THREE.Float32BufferAttribute(uvs, 2));
    g.setIndex(index);
    this.parts.push(g);
  }
}

// ---- Materials ------------------------------------------------------------------------------------------------------

// The air's stir at a point: a slow swing, its own phase by where it is, in gusts that roll across the room.
const stir = (at: any, amount: any) => {
  const phase = dot(at, vec3(1.7, 0.3, 1.3)) as any;
  const gust = sin(time.mul(0.55).add(at.x.mul(0.22)).add(at.z.mul(0.15)))
    .mul(0.5)
    .add(0.5) as any;
  const s = amount.mul(windAmount).mul(gust.mul(0.75).add(0.25)) as any;
  return vec3(sin(time.mul(1.25).add(phase)), sin(time.mul(1.05).add(phase.mul(1.7))).mul(0.2), sin(time.mul(0.95).add(phase.mul(0.8)).add(1.3))).mul(s) as any;
};

// Turned and placed from the instance's own attributes, and stirred: `flutter` shakes the blade about its stalk.
const placed = (flutter: number) =>
  Fn(() => {
    const at = attribute("iPos", "vec4") as any;
    const q = attribute("iQuat", "vec4") as any;
    const swayOf = attribute("iTint", "vec4").w as any;
    const turn = (v: any) => v.add(cross(q.xyz, cross(q.xyz, v).add(v.mul(q.w))).mul(2)) as any;
    normalLocal.assign(turn(normalGeometry));
    const local = turn(positionGeometry.mul(at.w)) as any;
    const tip = positionGeometry.y.max(0).mul(at.w) as any;
    const shake = sin(time.mul(6.5).add(dot(at.xyz, vec3(9.1, 7.3, 5.7))))
      .mul(windAmount)
      .mul(tip)
      .mul(flutter) as any;
    return at.xyz
      .add(local)
      .add(stir(at.xyz, swayOf.add(tip.mul(0.6))))
      .add(turn(vec3(0, 0, 1)).mul(shake)) as any;
  })();

// Light through a leaf from behind, when looking toward the sun with the leaf between.
const backlit = () => pow(dot(normalize(positionWorld.sub(cameraPosition)), sunDirection).max(0), float(4)).mul(throughLeaf) as any;

export type PlantMaterials = ReturnType<typeof plantMaterials>;
export function plantMaterials(bark: { colour: THREE.Texture; normal: THREE.Texture }) {
  const tint = () => attribute("iTint", "vec4").rgb as any;

  // Waxy ivy and tree leaves: the instance's green, paler along the midrib and veins, darker to the edges.
  const leaf = new THREE.MeshStandardNodeMaterial({ side: THREE.DoubleSide, roughness: 0.48 });
  {
    const u = uv() as any;
    const off = abs(u.x.sub(0.5)) as any;
    const rib = float(1).sub(smoothstep(0.0, 0.025, off)) as any;
    const veins = float(1)
      .sub(smoothstep(0.0, 0.05, abs(u.y.sub(off.mul(0.9)).mul(6).fract().sub(0.5))))
      .mul(smoothstep(0.05, 0.2, off)) as any;
    const edge = smoothstep(0.25, 0.5, off) as any;
    const colour = tint()
      .mul(float(1).add(rib.mul(0.7)).add(veins.mul(0.25)))
      .mul(float(1).sub(edge.mul(0.25))) as any;
    leaf.colorNode = colour;
    leaf.emissiveNode = colour
      .mul(sunColour)
      .mul(vec3(1.1, 1.3, 0.6))
      .mul(backlit()) as any;
    leaf.positionNode = placed(0.35);
  }

  const stem = new THREE.MeshStandardNodeMaterial({ roughness: 0.85 });
  {
    const sway = attribute("aSway", "float") as any;
    stem.colorNode = vec3(0.07, 0.05, 0.03);
    stem.positionNode = positionGeometry.add(stir(positionGeometry, sway)) as any;
  }

  const fern = new THREE.MeshStandardNodeMaterial({ side: THREE.DoubleSide, alphaTest: 0.5, roughness: 0.62 });
  {
    const u = uv() as any;
    const toothed = float(0.82).add(abs(u.x.mul(26).fract().sub(0.5)).mul(0.36)) as any;
    const half = pow(float(1).sub(u.x), float(0.55))
      .mul(smoothstep(0, 0.12, u.x))
      .mul(toothed) as any;
    fern.opacityNode = float(1).sub(smoothstep(half.sub(0.08), half, abs(u.y.sub(0.5)).mul(2))) as any;
    const green = tint().mul(smoothstep(0.0, 0.3, u.x).mul(0.4).add(0.8)) as any;
    const colour = green.mul(smoothstep(0, 0.35, positionGeometry.y).mul(0.55).add(0.45)) as any;
    fern.colorNode = colour;
    fern.emissiveNode = colour
      .mul(sunColour)
      .mul(vec3(1.2, 1.4, 0.5))
      .mul(backlit()) as any;
    fern.positionNode = placed(0.5);
  }

  const grass = new THREE.MeshStandardNodeMaterial({ side: THREE.DoubleSide, roughness: 0.7 });
  {
    const up = uv().y as any;
    const across = abs(uv().x.sub(0.5)) as any;
    const shade = attribute("aShade", "float") as any;
    // The clump's green, then by the blade's own shade: fresher or darker greens, a yellowing one, a dead straw one.
    const green = tint().mul(shade.mul(0.7).add(0.65)) as any;
    const yellowing = mix(tint(), vec3(0.42, 0.36, 0.12), 0.6) as any;
    const straw = vec3(0.36, 0.29, 0.16) as any;
    const own = mix(mix(green, yellowing, smoothstep(0.7, 0.74, shade)), straw, smoothstep(0.9, 0.93, shade)) as any;
    // Paler toward the tip (and drying there), a midrib, dark at the root where it comes out of the earth.
    const blade = mix(own, own.mul(vec3(1.35, 1.25, 0.85)), smoothstep(0.45, 1, up)).mul(float(1).sub(smoothstep(0.0, 0.5, across).mul(0.18))) as any;
    const colour = mix(vec3(0.035, 0.028, 0.015), blade, smoothstep(0, 0.3, up)) as any;
    grass.colorNode = colour;
    grass.emissiveNode = colour
      .mul(sunColour)
      .mul(vec3(1.1, 1.3, 0.5))
      .mul(backlit().mul(up)) as any;
    grass.positionNode = placed(0.9);
  }

  const wood = new THREE.MeshStandardNodeMaterial({ roughness: 0.9 });
  {
    const u = uv().mul(vec2(1, 0.6)) as any;
    wood.colorNode = texture(bark.colour, u).rgb.mul(0.85) as any;
    wood.normalMap = bark.normal;
  }

  const pot = new THREE.MeshStandardNodeMaterial({ roughness: 0.85 });
  {
    // Terracotta, weathered paler and greener toward the foot.
    const y = positionWorld.y as any;
    pot.colorNode = mix(
      vec3(0.42, 0.18, 0.09),
      vec3(0.36, 0.3, 0.22),
      sin(positionWorld.x.mul(23).add(positionWorld.z.mul(17)).add(y.mul(31)))
        .mul(0.15)
        .add(0.2)
    ) as any;
  }

  const cord = new THREE.MeshStandardNodeMaterial({ roughness: 0.9 });
  cord.colorNode = vec3(0.12, 0.1, 0.07);

  const frame = new THREE.MeshStandardNodeMaterial({ roughness: 0.45, metalness: 0.3 });
  frame.colorNode = vec3(0.04, 0.035, 0.03);

  // Canvases: soft fields of colour stacked up the canvas, as a colour-field painter would, each canvas its own
  // palette from its seed, with the weave showing and the paint's edges feathered.
  const canvas = new THREE.MeshStandardNodeMaterial({ roughness: 0.8 });
  {
    const seed = attribute("aSeed", "float") as any;
    const u = uv() as any;
    // Muted: a warm ground, a red-earth or ochre field over a deep blue or umber one, by the seed.
    const pick = sin(seed.mul(12.9898)).mul(0.5).add(0.5) as any;
    const ground = mix(vec3(0.74, 0.68, 0.58), vec3(0.62, 0.6, 0.56), pick) as any;
    const top = mix(vec3(0.5, 0.12, 0.06), vec3(0.62, 0.42, 0.12), pick) as any;
    const low = mix(vec3(0.06, 0.08, 0.16), vec3(0.16, 0.1, 0.06), sin(seed.mul(7.31)).mul(0.5).add(0.5)) as any;
    const field = (y0: number, y1: number) =>
      smoothstep(y0, y0 + 0.03, u.y)
        .mul(float(1).sub(smoothstep(y1 - 0.03, y1, u.y)))
        .mul(smoothstep(0.06, 0.1, u.x))
        .mul(float(1).sub(smoothstep(0.9, 0.94, u.x))) as any;
    const weave = sin(u.x.mul(900))
      .mul(sin(u.y.mul(900)))
      .mul(0.03)
      .add(1) as any;
    canvas.colorNode = mix(mix(ground, top, field(0.52, 0.92)), low, field(0.08, 0.46)).mul(weave) as any;
  }

  return { leaf, stem, fern, grass, wood, pot, cord, frame, canvas };
}

// ---- Growing --------------------------------------------------------------------------------------------------------

// A face to grow over: the rectangle o + a·u + b·v (a in 0..w, b in 0..h), facing n, with holes (openings, in the
// same a, b) that vines turn back from.
type Face = { o: V3; u: V3; v: V3; n: V3; w: number; h: number; holes?: [number, number, number, number][] };
// On a wall `axis = at` facing `sign` (into the room), along its other horizontal axis from a0 to a1 and up from y0 to y1.
function wall(axis: 0 | 2, at: number, sign: 1 | -1, a: [number, number], y: [number, number], holes?: [number, number, number, number][]): Face {
  const along = axis === 0 ? v3(0, 0, 1) : v3(1, 0, 0);
  const o = axis === 0 ? v3(at + sign * 0.002, y[0], a[0]) : v3(a[0], y[0], at + sign * 0.002);
  const n = axis === 0 ? v3(sign, 0, 0) : v3(0, 0, sign);
  return { o, u: along, v: v3(0, 1, 0), n, w: a[1] - a[0], h: y[1] - y[0], holes: holes?.map(([a0, a1, b0, b1]) => [a0 - a[0], a1 - a[0], b0 - y[0], b1 - y[0]]) };
}

type Palette = {
  ivy: THREE.Color[];
  tree: THREE.Color[];
  fern: THREE.Color[];
  grass: THREE.Color[];
  weed: THREE.Color[];
  bloom?: THREE.Color[];
  creeper?: THREE.Color[];
  trail?: THREE.Color[];
  wisteria?: THREE.Color[];
  cypress?: THREE.Color[];
};
const hex = (...list: string[]) => list.map((c) => new THREE.Color(c));
// The trees beyond the court's walls: a holm oak's dark olive green, a stone pine's bluer one.
const FAR_OAK = hex("#2c3e16", "#34481c", "#3e5222", "#2a3a18", "#44562a");
const FAR_PINE = hex("#2a4222", "#32502a", "#3a5a2c", "#2c4826");

class Garden {
  ivy = new Batch();
  oval = new Batch();
  // Small leaves and flowers that only add detail (creeper, trailing tails, wisteria, bougainvillea, weeds): no shadow,
  // and left out of the portals' views.
  fine = new Batch();
  // Leaves of the trees beyond the court's walls: fewer and bigger, cast no shadow, a cheaper leaf.
  far = new Batch();
  farWood = new Wood();
  ferns = new Batch();
  tufts = new Batch();
  wallTufts = new Batch();
  stems = new Stems();
  wood = new Wood();
  pots: THREE.BufferGeometry[] = [];
  cords: THREE.BufferGeometry[] = [];
  rubble: THREE.BufferGeometry[] = [];
  frames: THREE.BufferGeometry[] = [];
  canvases: THREE.BufferGeometry[] = [];
  rand: () => number;
  q = new THREE.Quaternion();
  c = new THREE.Color();
  constructor(
    seed: number,
    public palette: Palette,
    public density: number,
    public room: Room,
    public ground: Ground
  ) {
    this.rand = mulberry32(seed);
  }

  // Whether something can grow at (x, z) on ground at height y, `margin` clear of anything standing there (so no blade or
  // frond goes into a wall or a block), and not in water.
  free(x: number, y: number, z: number, margin: number) {
    for (const b of this.room.boxes) {
      if (b.kind === "floor") continue;
      if (b.kind === "water" && x > b.min.x && x < b.max.x && z > b.min.z && z < b.max.z) return false;
      if (b.max.y <= y + 0.01 || b.min.y > y + 0.6) continue;
      if (x > b.min.x - margin && x < b.max.x + margin && z > b.min.z - margin && z < b.max.z + margin) return false;
    }
    return true;
  }
  pick(list: THREE.Color[], vary = 0.18) {
    const r = this.rand;
    const k = list[Math.floor(r() * list.length)];
    const v = 1 - vary + r() * vary * 2;
    return this.c.copy(k).multiplyScalar(v);
  }

  // A leaf on a face: held a little off it, facing mostly out, its tip down or aside.
  wallLeaf(at: V3, f: Face, size: number, sway: number) {
    const r = this.rand;
    const facing = f.n
      .clone()
      .addScaledVector(f.v, (r() - 0.35) * 0.9)
      .addScaledVector(f.u, (r() - 0.5) * 0.9);
    const up = f.v
      .clone()
      .multiplyScalar(-0.2 - r() * 0.8)
      .addScaledVector(f.u, (r() - 0.5) * 2)
      .addScaledVector(f.n, 0.4);
    facingQuat(facing, up, this.q);
    this.ivy.add(at, this.q, size, this.pick(this.palette.ivy), sway);
  }

  // Virginia creeper's leaf: three leaflets fanned from one stalk, facing mostly out from the face.
  creeperLeaf(at: V3, f: Face, size: number) {
    const r = this.rand;
    const facing = f.n
      .clone()
      .addScaledVector(f.v, (r() - 0.35) * 0.7)
      .addScaledVector(f.u, (r() - 0.5) * 0.7)
      .normalize();
    const up = f.v
      .clone()
      .multiplyScalar(-0.3 - r() * 0.6)
      .addScaledVector(f.u, (r() - 0.5) * 1.6);
    up.addScaledVector(facing, -up.dot(facing)).normalize();
    const colour = this.pick(this.palette.creeper ?? this.palette.ivy, 0.2).clone();
    for (const k of [-1, 0, 1]) {
      const u = up.clone().applyAxisAngle(facing, k * 0.75);
      facingQuat(facing, u, this.q);
      this.fine.add(at, this.q, size * (k ? 0.78 : 1), this.c.copy(colour).multiplyScalar(0.9 + r() * 0.2), 0.012);
    }
  }

  // A raceme of wisteria hanging from a point: small lilac flowers crowded down a drooping stalk, widest at the top.
  raceme(top: V3, length: number) {
    const r = this.rand;
    const n = Math.round(22 * Math.max(0.6, this.density));
    const lean = v3((r() - 0.5) * 0.1, 0, (r() - 0.5) * 0.1);
    for (let i = 0; i < n; i++) {
      const t = i / n;
      const a = r() * Math.PI * 2;
      const spread = (1 - t) * 0.055 + 0.012;
      const at = top
        .clone()
        .addScaledVector(UP, -t * length)
        .addScaledVector(lean, t * t)
        .add(v3(Math.cos(a) * spread, 0, Math.sin(a) * spread));
      const out = v3(Math.cos(a), -0.4, Math.sin(a));
      facingQuat(out, v3(-Math.cos(a), 0.6, -Math.sin(a)), this.q);
      this.fine.add(at, this.q, 0.04 * (1 - t * 0.45), this.pick(this.palette.wisteria ?? this.palette.ivy, 0.18), 0.03 + t * length * 0.08);
    }
  }

  // Ivy climbing a face: vines from its foot (or from `from`), wandering up, branching, turning back from its holes and
  // edges, leaves all along them, biggest low down where the vine is oldest.
  // `kind`: ivy (the default) or Virginia creeper (leaves of three leaflets, green going to red); `woody`: an old vine,
  // its main stems thick bark-covered trunks.
  climb(f: Face, vines: number, reach: number, from?: { a: [number, number]; b: number }, opts: { kind?: "ivy" | "creeper"; woody?: boolean } = {}) {
    const r = this.rand;
    const n = Math.max(1, Math.round(vines * this.density));
    const inHole = (a: number, b: number) => f.holes?.some(([a0, a1, b0, b1]) => a > a0 - 0.05 && a < a1 + 0.05 && b > b0 - 0.05 && b < b1 + 0.05);
    const grow = (a: number, b: number, heading: number, length: number, depth: number) => {
      const points: V3[] = [];
      let travelled = 0;
      let turning = 0;
      for (let step = 0; travelled < length && step < 200; step++) {
        const at = f.o.clone().addScaledVector(f.u, a).addScaledVector(f.v, b).addScaledVector(f.n, 0.012);
        points.push(at);
        // Leaves: a couple a step, set out round the stem.
        const leaves = r() < 0.75 ? 2 : 1;
        for (let k = 0; k < leaves; k++) {
          const off = (r() - 0.5) * 0.16;
          const leafAt = at
            .clone()
            .addScaledVector(f.u, off * Math.cos(heading))
            .addScaledVector(f.v, -off * Math.sin(heading))
            .addScaledVector(f.n, 0.015 + r() * 0.05);
          const age = 1 - Math.min(1, b / Math.max(1, reach));
          if (opts.kind === "creeper") {
            if (r() < 0.6) this.creeperLeaf(leafAt, f, (0.07 + r() * 0.05) * (0.8 + age * 0.4));
          } else this.wallLeaf(leafAt, f, (0.07 + r() * 0.06) * (0.75 + age * 0.45), 0.012);
        }
        // Wander: the rate of turning drifts, and it bends back toward up.
        turning += (r() - 0.5) * 0.5;
        turning *= 0.8;
        heading += turning * 0.3 - heading * 0.06;
        const s = 0.1;
        let na = a + Math.sin(heading) * s;
        let nb = b + Math.cos(heading) * s;
        if (na < 0.05 || na > f.w - 0.05 || inHole(na, nb)) {
          heading = -heading * 0.6;
          turning = 0;
          na = a + Math.sin(heading) * s;
          nb = b + Math.cos(heading) * s;
          if (inHole(na, nb) || na < 0.02 || na > f.w - 0.02) break;
        }
        if (nb > f.h - 0.05) break;
        a = na;
        b = Math.max(0, nb);
        travelled += s;
        if (depth < 2 && r() < 0.045) grow(a, b, heading + (r() < 0.5 ? -1 : 1) * (0.5 + r() * 0.6), (length - travelled) * (0.4 + r() * 0.5), depth + 1);
      }
      if (opts.woody && depth === 0 && points.length > 2) {
        // An old vine's trunk: thick at its foot, standing off the wall by its own girth.
        const off = points.map((q) => q.clone().addScaledVector(f.n, 0.022));
        this.wood.add(
          off,
          off.map((_, i) => 0.034 - (i / off.length) * 0.022),
          6
        );
      } else this.stems.add(points, [0.009 - depth * 0.002, 0.004], () => 0);
    };
    for (let i = 0; i < n; i++) {
      const a = from ? from.a[0] + r() * (from.a[1] - from.a[0]) : 0.1 + r() * (f.w - 0.2);
      const b = from ? from.b : 0;
      if (inHole(a, b)) continue;
      grow(a, b, (r() - 0.5) * 0.8, reach * (0.45 + r() * 0.55), 0);
    }
  }

  // Tails of ivy hanging over an edge: from `a` to `b` along it, falling away from it along `out` and then down, each
  // swaying more the lower it hangs. A carpet of leaves along the top first, where they came over.
  // `bloom`: the share of its leaves that are flowers (the palette's bloom), as a bougainvillea over a pergola.
  // `trail`: a trailing creeper's long thin tails with small round leaves well spaced, rather than ivy.
  spill(a: V3, b: V3, out: V3, strands: number, long: [number, number], top?: V3, bloom = 0, trail = false) {
    const r = this.rand;
    const n = Math.max(1, Math.round(strands * this.density));
    for (let i = 0; i < n; i++) {
      const start = a.clone().lerp(b, r());
      const length = long[0] + r() * r() * (long[1] - long[0]);
      const points: V3[] = [];
      const step = 0.07;
      const curl = (r() - 0.5) * 0.3;
      const lean = 0.03 + r() * 0.08;
      for (let s = 0; s <= length; s += step) {
        const over = Math.min(1, s / 0.12);
        const p = start
          .clone()
          .addScaledVector(out, lean * over + 0.02 + Math.sin(s * 2.3 + i) * 0.015)
          .addScaledVector(UP, -s)
          .addScaledVector(v3().crossVectors(out, UP), Math.sin(s * 1.7 + i * 3) * curl * s * 0.3);
        points.push(p);
        if (r() < 0.85) {
          const facing = out
            .clone()
            .addScaledVector(UP, (r() - 0.3) * 0.8)
            .add(v3((r() - 0.5) * 1.2, 0, (r() - 0.5) * 1.2));
          const up = UP.clone()
            .multiplyScalar(-0.6 - r() * 0.4)
            .add(v3((r() - 0.5) * 1.4, 0, (r() - 0.5) * 1.4));
          facingQuat(facing, up, this.q);
          const size = (0.075 + r() * 0.06) * (1 - (s / Math.max(length, 0.01)) * 0.4);
          const at = p.clone().add(v3((r() - 0.5) * 0.05, 0, (r() - 0.5) * 0.05));
          if (trail) {
            if (r() < 0.55) this.fine.add(at, this.q, size * 0.62, this.pick(this.palette.trail ?? this.palette.ivy, 0.2), 0.02 + s * 0.06);
          } else if (bloom && this.palette.bloom && r() < bloom) this.fine.add(at, this.q, size * 0.75, this.pick(this.palette.bloom, 0.15), 0.02 + s * 0.06);
          else this.ivy.add(at, this.q, size, this.pick(this.palette.ivy), 0.02 + s * 0.06);
        }
      }
      this.stems.add(points, trail ? [0.0035, 0.002] : [0.006, 0.003], (k) => 0.02 + k * step * 0.06);
    }
    if (top) {
      // Leaves lying over the top, back from the edge.
      const across = Math.round(a.distanceTo(b) * 14 * this.density);
      for (let i = 0; i < across; i++) {
        const at = a
          .clone()
          .lerp(b, r())
          .addScaledVector(out, -r() * 0.25)
          .addScaledVector(UP, 0.015);
        const facing = UP.clone().add(v3((r() - 0.5) * 0.9, 0, (r() - 0.5) * 0.9));
        facingQuat(facing, v3(r() - 0.5, 0, r() - 0.5), this.q);
        if (bloom && this.palette.bloom && r() < bloom) this.fine.add(at.addScaledVector(UP, 0.02), this.q, 0.06 + r() * 0.04, this.pick(this.palette.bloom, 0.15), 0.01);
        else this.ivy.add(at, this.q, 0.07 + r() * 0.05, this.pick(this.palette.ivy), 0.01);
      }
    }
  }

  // A fern, its crown a little sunk into the earth, its fronds clear of anything standing near (`check` off for one in a
  // pot, whose rim it rises from). Earth trodden out round it.
  fern(x: number, y: number, z: number, size: number, check = true, margin = 0.4 * size) {
    const r = this.rand;
    if (check && !this.free(x, y, z, margin)) return false;
    // Its fronds rise from the crown along its own y: turned about up, and tipped a very little.
    this.q.setFromEuler(new THREE.Euler((r() - 0.5) * 0.08, r() * Math.PI * 2, (r() - 0.5) * 0.08));
    this.ferns.add(v3(x, y - 0.02, z), this.q, size, this.pick(this.palette.fern), 0.02);
    if (check) this.ground.stamp(x, z, 0.32 * size + 0.1, 0.55);
    return true;
  }

  // A clump of grass standing straight up on the ground, its roots on it, clear of walls and blocks by its own spread;
  // hard against a wall or a block's foot (where the ground map says it is hemmed in), a one-sided clump growing out
  // from it instead, which can stand right in the angle.
  tuft(x: number, y: number, z: number, size: number) {
    const r = this.rand;
    const away = this.ground.hemmed(x, z) > 0.1 ? this.ground.away(x, z) : NaN;
    const against = Number.isFinite(away);
    if (!this.free(x, y, z, against ? 0.025 + 0.03 * size : 0.38 * size + 0.02)) return false;
    this.q.setFromAxisAngle(UP, against ? away + (r() - 0.5) * 0.6 : r() * Math.PI * 2);
    (against ? this.wallTufts : this.tufts).add(v3(x, y + 0.002, z), this.q, size, this.pick(this.palette.grass, 0.25), 0.015);
    this.ground.stamp(x, z, 0.1 + 0.12 * size, 0.45);
    return true;
  }

  // A weed's rosette: broad leaves lying out flat from a crown, as plantain and dandelion grow in a pavement's edge.
  weed(x: number, y: number, z: number, size: number) {
    const r = this.rand;
    if (!this.free(x, y, z, size * 0.9)) return false;
    const leaves = 5 + Math.floor(r() * 5);
    const turn = r() * Math.PI * 2;
    const colour = this.pick(this.palette.weed, 0.2).clone();
    for (let k = 0; k < leaves; k++) {
      const a = turn + (k / leaves) * Math.PI * 2 + (r() - 0.5) * 0.5;
      const out = v3(Math.cos(a), 0.25 + r() * 0.35, Math.sin(a)).normalize();
      facingQuat(UP.clone().addScaledVector(out, -0.4), out, this.q);
      this.fine.add(v3(x, y + 0.006, z), this.q, size * (0.7 + r() * 0.5), this.c.copy(colour).multiplyScalar(0.85 + r() * 0.3), 0.004);
    }
    this.ground.stamp(x, z, size * 0.9, 0.35);
    return true;
  }

  // A shrub: a dome of leaves round a few woody stems, as box and myrtle in a bed or a pot.
  bush(x: number, y: number, z: number, size: number, colours = this.palette.tree) {
    const r = this.rand;
    const n = Math.round(240 * size * this.density);
    const centre = v3(x, y + size * 0.42, z);
    for (let k = 0; k < 3; k++) this.wood.add([v3(x, y - 0.05, z), v3(x + (r() - 0.5) * size * 0.5, y + size * 0.45, z + (r() - 0.5) * size * 0.5)], [0.025 * size + 0.01, 0.012], 5);
    for (let k = 0; k < n; k++) {
      const out = v3(r() - 0.5, r() * 0.9 - 0.15, r() - 0.5).normalize();
      const at = centre.clone().add(v3(out.x * size * 0.55, out.y * size * 0.42, out.z * size * 0.55).multiplyScalar(0.55 + r() * 0.45));
      if (at.y < y + 0.03) at.y = y + 0.03 + r() * 0.04;
      facingQuat(out.clone().add(v3((r() - 0.5) * 0.8, 0.5, (r() - 0.5) * 0.8)), out.clone().add(v3(0, 0.5, 0)), this.q);
      this.oval.add(at, this.q, (0.07 + r() * 0.05) * (0.8 + size * 0.25), this.pick(colours, 0.25), 0.01 + (at.y - y) * 0.01);
    }
    this.ground.stamp(x, z, size * 0.7, 0.6);
  }

  // Growth where the ground meets anything standing on it, thickest in the inside corners (where the ground map says it is
  // most hemmed in): clumps of grass with short ones round their feet, weeds, a fern now and then. `keep` says how
  // welcome growth is at a point (0 to 1).
  corners(count: number, keep: (x: number, z: number) => number = () => 1, ferns = 0.06) {
    const r = this.rand;
    const { min, max } = this.room.inside;
    const n = Math.round(count * this.density);
    for (let i = 0; i < n; i++) {
      const x = min.x + 0.1 + r() * (max.x - min.x - 0.2);
      const z = min.z + 0.1 + r() * (max.z - min.z - 0.2);
      const hemmed = this.ground.hemmed(x, z);
      const want = Math.min(1, Math.max(0, (hemmed - 0.08) / 0.3));
      if (r() > want * keep(x, z)) continue;
      const y = this.ground.height(x, z);
      if (y > 6) continue;
      const pick = r();
      if (pick < ferns) this.fern(x, y, z, 0.35 + r() * 0.3);
      else if (pick < ferns + 0.16) this.weed(x, y, z, 0.07 + r() * 0.06);
      else {
        // A clump: a tall one or two, short ones round it.
        const big = 0.7 + r() * 0.7;
        if (!this.tuft(x, y, z, big)) continue;
        for (let k = 0; k < 1 + Math.floor(r() * 3); k++) {
          const a = r() * Math.PI * 2;
          const d = 0.08 + r() * 0.12;
          this.tuft(x + Math.cos(a) * d, y, z + Math.sin(a) * d, big * (0.35 + r() * 0.3));
        }
      }
    }
  }

  // Along the foot of a wall (on the line from a to b, `out` into the room): tufts in clumps, ferns here and there,
  // thick in drifts and gone in others.
  foot(a: V3, b: V3, out: V3, tufts: number, ferns: number) {
    const r = this.rand;
    const length = a.distanceTo(b);
    const drift = r() * 10;
    const thick = (t: number) => Math.max(0, Math.sin(t * length * 0.9 + drift) * 0.6 + Math.sin(t * length * 0.37 + drift * 2) * 0.6 + 0.2);
    const nt = Math.round(tufts * this.density);
    for (let i = 0; i < nt; i++) {
      const t = r();
      if (r() > thick(t)) continue;
      const at = a
        .clone()
        .lerp(b, t)
        .addScaledVector(out, 0.12 + r() * r() * 0.45);
      for (let k = 0; k < 1 + Math.floor(r() * 3); k++) this.tuft(at.x + (r() - 0.5) * 0.2, at.y, at.z + (r() - 0.5) * 0.2, 0.5 + r() * 0.8);
    }
    const nf = Math.round(ferns * this.density);
    for (let i = 0; i < nf; i++) {
      const t = r();
      const at = a
        .clone()
        .lerp(b, t)
        .addScaledVector(out, 0.3 + r() * 0.2);
      this.fern(at.x, at.y, at.z, 0.4 + r() * 0.35);
    }
  }

  // A bed of earth: ferns and grass over it.
  bed(x: [number, number], z: [number, number], y: number, ferns: number, tufts: number) {
    const r = this.rand;
    const nf = Math.max(1, Math.round(ferns * this.density));
    for (let i = 0; i < nf; i++) this.fern(x[0] + 0.15 + r() * (x[1] - x[0] - 0.3), y, z[0] + 0.15 + r() * (z[1] - z[0] - 0.3), 0.5 + r() * 0.5, true, 0.1);
    const nt = Math.round(tufts * this.density);
    for (let i = 0; i < nt; i++) this.tuft(x[0] + 0.05 + r() * (x[1] - x[0] - 0.1), y, z[0] + 0.05 + r() * (z[1] - z[0] - 0.1), 0.6 + r() * 0.8);
  }

  // Grass up through the joints of a paved floor, scattered over a rectangle in small lines and clumps, kept off the
  // middle of the room (the walkways) by `keep` (a function that says how welcome grass is at a point, 0 to 1).
  // `flags`: the court's flagstones rather than square paving.
  cracks(x: [number, number], z: [number, number], y: number, count: number, keep: (x: number, z: number) => number, flags = false) {
    const r = this.rand;
    const n = Math.round(count * this.density);
    for (let i = 0; i < n; i++) {
      const px = x[0] + r() * (x[1] - x[0]);
      const pz = z[0] + r() * (z[1] - z[0]);
      // Only where dirt has gathered in the joints: near walls and blocks, never out on the open paving.
      if (r() > keep(px, pz) * Math.min(1, this.ground.hemmed(px, pz) * 4)) continue;
      // Along a joint of the paving, a few in a short line.
      const alongX = r() < 0.5;
      const [jx, jz] = flags ? flagJoint(px, pz, alongX) : [alongX ? px : Math.round(px / 0.9) * 0.9, alongX ? Math.round(pz / 0.9) * 0.9 : pz];
      for (let k = 0; k < 2 + Math.floor(r() * 4); k++) this.tuft(jx + (alongX ? k * 0.09 : (r() - 0.5) * 0.03), y, jz + (alongX ? (r() - 0.5) * 0.03 : k * 0.09), 0.3 + r() * 0.4);
    }
  }

  // A tree: a leaning trunk forking into limbs and then twigs, each twig's end in a cloud of leaves.
  // `leaves` scales how full its crown is.
  tree(x: number, y: number, z: number, size: number, { leaves = 1 } = {}) {
    const r = this.rand;
    const leafCount = Math.round(95 * this.density * leaves);
    const branch = (start: V3, dir: V3, length: number, radius: number, depth: number) => {
      const points: V3[] = [start.clone()];
      const radii = [radius];
      const d = dir.clone();
      const steps = depth === 0 ? 7 : 4;
      const p = start.clone();
      for (let i = 1; i <= steps; i++) {
        d.add(v3((r() - 0.5) * 0.25, depth === 0 ? 0.05 : 0.02, (r() - 0.5) * 0.25)).normalize();
        p.addScaledVector(d, length / steps);
        points.push(p.clone());
        radii.push(radius * (1 - (i / steps) * 0.45));
      }
      this.wood.add(points, radii, depth < 2 ? 8 : 5);
      const end = points[points.length - 1];
      if (depth >= 3) {
        // The leaves: around the twig's last half, sprung out from it.
        for (let k = 0; k < leafCount; k++) {
          const t = 0.4 + r() * 0.6;
          const along = points[Math.floor(t * (points.length - 1))];
          const out = v3(r() - 0.5, r() * 0.8 - 0.2, r() - 0.5).normalize();
          const at = along.clone().addScaledVector(out, (0.05 + r() * 0.45) * size);
          const facing = out
            .clone()
            .multiplyScalar(0.6)
            .add(v3(0, 0.7, 0))
            .add(v3((r() - 0.5) * 0.8, 0, (r() - 0.5) * 0.8));
          facingQuat(facing, out.clone().add(v3(0, -0.3, 0)), this.q);
          this.oval.add(at, this.q, (0.14 + r() * 0.1) * size, this.pick(this.palette.tree, 0.22), 0.015 + (at.y - y) * 0.006);
        }
        return;
      }
      const forks = depth === 0 ? 3 + Math.floor(r() * 2) : 2 + Math.floor(r() * 2);
      for (let k = 0; k < forks; k++) {
        const around = (k / forks) * Math.PI * 2 + r() * 0.8;
        const spread = depth === 0 ? 0.65 + r() * 0.3 : 0.5 + r() * 0.4;
        const nd = d
          .clone()
          .multiplyScalar(Math.cos(spread))
          .add(v3(Math.cos(around) * Math.sin(spread), 0, Math.sin(around) * Math.sin(spread)))
          .normalize();
        branch(end, nd, length * (0.62 + r() * 0.2), radius * 0.58, depth + 1);
      }
    };
    branch(v3(x, y - 0.1, z), v3(0.08, 1, -0.05).normalize(), 2.6 * size, 0.15 * size, 0);
  }

  // A tree beyond the walls, built as one reads from across a court: a trunk and limbs carrying clumps of foliage, each
  // clump lit on its top and outer side and dark within, with sky showing between the clumps, never one even ball of
  // leaves. A holm oak (a dense dark dome on a short trunk) or a stone pine (a tall bare trunk under a flat umbrella).
  farTree(x: number, z: number, s: number, kind: "oak" | "pine") {
    const r = this.rand;
    const pine = kind === "pine";
    const colours = pine ? FAR_PINE : FAR_OAK;
    const base = v3(x, -0.1, z);
    const lean = v3((r() - 0.5) * (pine ? 0.3 : 0.18), 1, (r() - 0.5) * (pine ? 0.3 : 0.18)).normalize();
    const fork = base.clone().addScaledVector(lean, (pine ? 4.3 : 2.7) * s);
    const bend = base
      .clone()
      .lerp(fork, 0.5)
      .add(v3((r() - 0.5) * 0.5 * s, 0, (r() - 0.5) * 0.5 * s));
    this.farWood.add([base, bend, fork], [0.17 * s, 0.13 * s, 0.1 * s], 7);
    const centre = v3(fork.x, (pine ? 5.1 : 4.1) * s, fork.z);
    const rx = (pine ? 2.6 : 2.2) * s;
    const ry = (pine ? 0.5 : 1.3) * s;
    const clumps = Math.round((pine ? 24 : 26) * Math.max(0.6, this.density));
    const per = Math.round(42 * Math.max(0.5, this.density));
    const out = v3();
    for (let i = 0; i < clumps; i++) {
      // Clumps out toward the crown's shell: a dome over an open underside for the pine, near round for the oak.
      out.set(r() - 0.5, r() - 0.5, r() - 0.5).normalize();
      if (pine && out.y < 0) out.y *= 0.35;
      const reach = 0.55 + 0.45 * Math.sqrt(r());
      const at = centre.clone().add(v3(out.x * rx * reach, out.y * ry * reach, out.z * rx * reach));
      const size = (pine ? 0.42 : 0.36) * s * (0.7 + r() * 0.6);
      // A limb out to most of them, rising first and then out.
      if (r() < (pine ? 0.9 : 0.65)) {
        const end = fork.clone().lerp(at, 0.88);
        const mid = fork
          .clone()
          .lerp(at, 0.45)
          .add(v3(0, (pine ? 0.5 : 0.3) * s, 0));
        this.farWood.add([fork, mid, end], [0.07 * s, 0.045 * s, 0.018 * s], 4);
      }
      const tint = 0.88 + r() * 0.24;
      for (let k = 0; k < per; k++) {
        const d = v3(r() - 0.5, r() * 1.1 - 0.4, r() - 0.5).normalize();
        const leafAt = at.clone().add(v3(d.x, d.y * (pine ? 0.45 : 0.75), d.z).multiplyScalar(size * (0.3 + 0.7 * Math.sqrt(r()))));
        // Light by where the leaf is: out on the shell and high up it is in the sun, inside and underneath in shade.
        const shell = Math.min(1, Math.hypot((leafAt.x - centre.x) / rx, (leafAt.y - centre.y) / ry, (leafAt.z - centre.z) / rx));
        const high = Math.min(1, Math.max(0, (leafAt.y - centre.y + ry) / (2 * ry)));
        const shade = 0.42 + 0.3 * shell + 0.24 * high + 0.16 * Math.max(0, d.y);
        const facing = d
          .clone()
          .multiplyScalar(0.5)
          .add(v3((r() - 0.5) * 0.7, 0.8, (r() - 0.5) * 0.7));
        facingQuat(facing, d.clone().add(v3(0, -0.3, 0)), this.q);
        this.far.add(leafAt, this.q, (pine ? 0.28 : 0.32) + r() * 0.16, this.pick(colours, 0.14).multiplyScalar(shade * tint), 0.01 + high * 0.025);
      }
    }
  }

  // An Italian cypress beyond the walls: a short trunk and a tall dark spindle of foliage, densest at its middle.
  cypress(x: number, z: number, height: number) {
    const r = this.rand;
    this.farWood.add([v3(x, -0.1, z), v3(x, height * 0.3, z)], [0.16, 0.1], 5);
    const n = Math.round(650 * this.density);
    const width = height * 0.085;
    const colours = this.palette.cypress ?? this.palette.tree;
    for (let i = 0; i < n; i++) {
      const t = Math.pow(r(), 0.85);
      const a = r() * Math.PI * 2;
      // Its outline in upright lobes, as a cypress's sprays grow in flames, not a smooth spindle.
      const lobes = 0.8 + 0.32 * Math.abs(Math.sin(t * 15 + a * 2 + x));
      const reach = width * Math.pow(Math.sin(Math.PI * Math.min(1, 0.06 + t * 0.96)), 0.65) * (1 - t * 0.25) * lobes;
      const d = Math.sqrt(r()) * reach;
      const at = v3(x + Math.cos(a) * d, height * (0.12 + t * 0.88), z + Math.sin(a) * d);
      const out = v3(Math.cos(a), 0.9, Math.sin(a));
      facingQuat(out, v3(Math.cos(a) * 0.3, 1, Math.sin(a) * 0.3), this.q);
      this.far.add(at, this.q, 0.32 + r() * 0.18, this.pick(colours, 0.25).multiplyScalar(0.75 + (d / Math.max(reach, 0.01)) * 0.35), 0.01 + t * 0.03);
    }
  }

  // A pot of plants: on a plinth, or hung from a beam on four cords; trailing tails over its rim if `trails`.
  pot(x: number, y: number, z: number, scale: number, hangFrom?: number, trails = 0) {
    const r = this.rand;
    const g = potShape();
    g.scale(scale, scale, scale);
    g.translate(x, y, z);
    this.pots.push(g);
    this.fern(x, y + 0.3 * scale, z, 0.38 * scale + r() * 0.1, false);
    if (hangFrom !== undefined) {
      for (let k = 0; k < 3; k++) {
        const a = (k / 3) * Math.PI * 2;
        const rim = v3(x + Math.cos(a) * 0.22 * scale, y + 0.36 * scale, z + Math.sin(a) * 0.22 * scale);
        const top = v3(x, hangFrom, z);
        const c = new THREE.CylinderGeometry(0.004, 0.004, top.distanceTo(rim), 4, 1);
        c.deleteAttribute("uv");
        c.translate(0, top.distanceTo(rim) / 2, 0);
        c.applyQuaternion(new THREE.Quaternion().setFromUnitVectors(UP, top.clone().sub(rim).normalize()));
        c.translate(rim.x, rim.y, rim.z);
        this.cords.push(c);
      }
    }
    for (let k = 0; k < Math.round(trails * this.density); k++) {
      const a = r() * Math.PI * 2;
      const out = v3(Math.cos(a), 0, Math.sin(a));
      const edge = v3(x, y + 0.36 * scale, z).addScaledVector(out, 0.23 * scale);
      this.spill(edge, edge, out, 1, [0.5, 1.6]);
    }
  }

  // A painting on a wall: a canvas in a thin dark frame, `at` its middle, facing `n`. Each canvas carries its own seed
  // for the shader to paint from.
  painting(at: V3, n: V3, w: number, h: number, seed: number) {
    const q = facingQuat(n, UP);
    const frame = 0.06;
    const parts = [
      [0, h / 2 + frame / 2, w + frame * 2, frame],
      [0, -h / 2 - frame / 2, w + frame * 2, frame],
      [w / 2 + frame / 2, 0, frame, h],
      [-w / 2 - frame / 2, 0, frame, h]
    ];
    for (const [x, y, bw, bh] of parts) {
      const g = new THREE.BoxGeometry(bw, bh, 0.06);
      g.translate(x, y, 0.03);
      g.applyQuaternion(q);
      g.translate(at.x, at.y, at.z);
      this.frames.push(g);
    }
    const c = new THREE.BoxGeometry(w, h, 0.035);
    c.translate(0, 0, 0.0175);
    c.applyQuaternion(q);
    c.translate(at.x, at.y, at.z);
    c.setAttribute("aSeed", new THREE.Float32BufferAttribute(new Array(c.getAttribute("position").count).fill(seed), 1));
    this.canvases.push(c);
  }

  // Broken stone gathered on the floor: lumps from a noisy, flattened sphere.
  stones(x: number, z: number, spread: number, count: number, size: number) {
    const r = this.rand;
    for (let i = 0; i < Math.round(count * this.density); i++) {
      let g: THREE.BufferGeometry = new THREE.IcosahedronGeometry(1, 1);
      g.deleteAttribute("uv");
      g.deleteAttribute("normal");
      g = mergeVertices(g);
      const p = g.getAttribute("position");
      const k = [r() * 9, r() * 9, r() * 9];
      for (let j = 0; j < p.count; j++) {
        const vx = p.getX(j);
        const vy = p.getY(j);
        const vz = p.getZ(j);
        const bump = 1 + 0.22 * Math.sin(vx * 3.1 + k[0]) * Math.sin(vy * 2.7 + k[1]) + 0.15 * Math.sin(vz * 4.3 + k[2]);
        // Broken flat on one side or two.
        const cut = Math.min(1, 0.55 + 0.5 * Math.abs(vx * 0.6 + vz * 0.8));
        p.setXYZ(j, vx * bump, Math.max(-0.4, vy * bump * cut), vz * bump);
      }
      const s = size * (0.3 + r() * r() * 1.2);
      g.scale(s * (0.8 + r() * 0.5), s * (0.5 + r() * 0.4), s * (0.8 + r() * 0.5));
      g.rotateY(r() * Math.PI * 2);
      const d = Math.sqrt(r()) * spread;
      const a = r() * Math.PI * 2;
      g.translate(x + Math.cos(a) * d, s * 0.25, z + Math.sin(a) * d);
      g.computeVertexNormals();
      // Texture coordinates for the room's stone, whose normal map takes its frame from them.
      const pos = g.getAttribute("position");
      const uvs = new Float32Array(pos.count * 2);
      for (let j = 0; j < pos.count; j++) uvs.set([pos.getX(j) + pos.getZ(j), pos.getY(j)], j * 2);
      g.setAttribute("uv", new THREE.BufferAttribute(uvs, 2));
      g.setAttribute("aTop", new THREE.Float32BufferAttribute(new Array(pos.count).fill(s * 0.6), 1));
      this.rubble.push(g);
    }
  }
}

// ---- The rooms' growth ----------------------------------------------------------------------------------------------

const IVY = hex("#16300b", "#1d3a0e", "#264814", "#12260a", "#304a14", "#3a4a18");
const FERN = hex("#1d3a0c", "#27450f", "#1a300c");
const GRASS = hex("#2c4412", "#3a5216", "#4a5a1c", "#56522a", "#33481a");
const CREEPER = hex("#3a4a14", "#5a3a12", "#7a2a10", "#8a1e12", "#2e4410", "#6a2410");
const TRAIL = hex("#2e5a18", "#3a6a1c", "#28501a", "#447020");
const WEED = hex("#24400e", "#2e4a12", "#1e360c", "#3a5016");

function hall(g: Garden, r: Room) {
  // The west wall: up from its foot and out of the planter by the door, its pilasters in the way.
  g.climb(wall(0, -9, 1, [-7.9, -2.0], [0, 3.6]), 16, 3.4, undefined, { woody: true });
  g.climb(wall(0, -9, 1, [-1.2, 2.2], [0, 7.2]), 10, 5.5);
  g.climb(wall(0, -9, 1, [3.0, 7.6], [0, 7.2]), 22, 6.5, { a: [0.9, 4.6], b: 0.62 }, { woody: true });
  // Virginia creeper up the south wall either side of the door, and trailing creepers down from the ceiling's beams.
  g.climb(wall(2, 8, -1, [-8.6, -5.25], [0, 7.3]), 10, 6.2, undefined, { kind: "creeper" });
  g.climb(wall(2, 8, -1, [5.25, 8.6], [0, 7.3]), 9, 6.0, undefined, { kind: "creeper" });
  for (const c of [-0.44, 3.76]) g.spill(v3(-8.6, 7.29, c), v3(8.6, 7.29, c), v3(0, 0, -1), 22, [0.8, 3.6], undefined, 0, true);
  // Up the piers between the slits, its leaves catching the light at their edges.
  const slits: [number, number, number, number][] = [-5.4, -1.8, 1.8, 5.4].map((s) => [s - 0.55, s + 0.55, 1.2, 6.6]);
  g.climb(wall(0, 9, -1, [-7.9, 7.9], [0, 7.3], slits), 40, 6.8);
  // Spilling over the mezzanine's parapet in tails.
  for (const [a, b] of [
    [-8.6, -5.2],
    [-1.6, 2.8],
    [5.0, 8.6]
  ])
    g.spill(v3(a, 5.06, -4.4), v3(b, 5.06, -4.4), v3(0, 0, 1), 40, [0.6, 3.1], UP);
  // Over the low block and the tall one.
  g.spill(v3(-7.4, 2.41, -0.8), v3(-5.6, 2.41, -0.8), v3(0, 0, 1), 8, [0.3, 1.4], UP);
  for (const b of r.beds) g.bed(b.x, b.z, b.y, 5, 30);
  // Along the feet of the walls, and grass in the joints near them.
  g.foot(v3(-8.95, 0, -7.9), v3(-8.95, 0, 3.9), v3(1, 0, 0), 90, 5);
  g.foot(v3(8.95, 0, -7.9), v3(8.95, 0, 7.9), v3(-1, 0, 0), 90, 4);
  g.foot(v3(-8.9, 0, 7.95), v3(8.9, 0, 7.95), v3(0, 0, -1), 60, 3);
  g.foot(v3(-8.9, 0, -4.5), v3(8.9, 0, -4.5), v3(0, 0, -1), 50, 4);
  const edge = (x: number, z: number) => Math.max(0, 1 - Math.min(9 - Math.abs(x), 8 - Math.abs(z)) / 3.5);
  g.cracks([-8.8, 8.8], [-7.8, 7.8], 0, 340, (x, z) => edge(x, z) * 0.9);
  // In the corners and round the blocks' feet.
  g.corners(12000);
  g.stones(-8.2, -7.3, 0.7, 18, 0.12);
  g.stones(8.1, 7.2, 0.6, 12, 0.1);
  g.stones(-4, -4.9, 0.5, 6, 0.08);
}

function gallery(g: Garden, r: Room) {
  for (const t of r.trees) g.tree(t.x, t.y, t.z, t.size);
  // Up the north wall from the long bed, and in round the windows.
  g.climb(wall(2, -8, 1, [-9.9, -3.3], [0.45, 6.5]), 20, 5.6);
  const windows: [number, number, number, number][] = [-4.6, 0, 4.6].map((c) => [c - 1.3, c + 1.3, 0.6, 6.05]);
  g.climb(wall(0, 10, -1, [-7.9, 7.9], [0, 6.5], windows), 18, 5);
  // Big pots on the floor in the corners, each a small tree.
  for (const [x, z, s] of [
    [-9.2, 7.2, 0.5],
    [9.1, 7.1, 0.45],
    [-9.2, -1.2, 0.42]
  ]) {
    g.pot(x, 0, z, 2.1);
    g.tree(x, 0.62, z, s);
  }
  // Paintings on the west wall and either side of the door.
  g.painting(v3(-9.98, 2.5, -3.6), v3(1, 0, 0), 2.4, 1.7, 1);
  g.painting(v3(-9.98, 2.7, 4.2), v3(1, 0, 0), 1.3, 1.9, 2);
  g.painting(v3(-4.2, 2.4, 7.98), v3(0, 0, -1), 1.8, 1.3, 3);
  g.painting(v3(4.6, 2.6, 7.98), v3(0, 0, -1), 1.2, 1.6, 4);
  for (const b of r.beds) g.bed(b.x, b.z, b.y, 7, 30);
  // Pots on the plinths, and hung from the beams.
  g.pot(-6.9, 1.1, 3.1, 1.1, undefined, 4);
  g.pot(-6.9, 0.9, -4.9, 1.0, undefined, 3);
  g.pot(6.3, 1.0, 4.5, 1.1, undefined, 4);
  g.pot(0, 4.5, 2.8, 1.0, 6.58, 7);
  g.pot(-5, 4.3, -2.5, 1.0, 6.58, 7);
  g.pot(5, 4.8, 1.6, 0.9, 6.58, 6);
  g.pot(-7.5, 4.9, 5.4, 0.9, 6.58, 6);
  g.foot(v3(-9.95, 0, -7.0), v3(-9.95, 0, 7.9), v3(1, 0, 0), 40, 2);
  g.foot(v3(9.95, 0, -7.9), v3(9.95, 0, 7.9), v3(-1, 0, 0), 30, 1);
  g.spill(v3(-3.3, 0.46, -7.2), v3(-9.9, 0.46, -7.2), v3(0, 0, 1), 10, [0.2, 0.42]);
  // A little has got in at the corners even here.
  g.corners(2200, () => 1, 0);
  g.spill(v3(-9.9, 6.57, -7.3), v3(-3.4, 6.57, -7.3), v3(0, 0, 1), 12, [0.6, 2.6], undefined, 0, true);
}

function night(g: Garden, r: Room) {
  // Long tails down from both edges of the slot, catching the moon.
  g.spill(v3(-6.9, 9.99, -1.1), v3(6.9, 9.99, -1.1), v3(0, 0, 1), 70, [1.2, 5.6]);
  g.spill(v3(-6.9, 9.99, 1.1), v3(6.9, 9.99, 1.1), v3(0, 0, -1), 70, [1.2, 5.6]);
  // Over the arcades' lintels.
  for (const cz of [-3.8, 3.8]) {
    const s = Math.sign(cz);
    g.spill(v3(-6.4, 7.76, cz - s * 0.42), v3(6.4, 7.76, cz - s * 0.42), v3(0, 0, -s), 34, [0.4, 2.6], UP);
  }
  // Up three of the columns, all four faces, and up the walls behind the beds.
  for (const [cx, cz] of [
    [-6, -3.8],
    [2, -3.8],
    [-2, 3.8]
  ]) {
    g.climb(wall(0, cx + 0.45, 1, [cz - 0.42, cz + 0.42], [0.55, 6.7]), 3, 6);
    g.climb(wall(0, cx - 0.45, -1, [cz - 0.42, cz + 0.42], [0.55, 6.7]), 3, 6);
    g.climb(wall(2, cz + 0.45, 1, [cx - 0.42, cx + 0.42], [0.55, 6.7]), 3, 6);
    g.climb(wall(2, cz - 0.45, -1, [cx - 0.42, cx + 0.42], [0.55, 6.7]), 3, 6);
  }
  g.climb(wall(2, -7, 1, [-10.9, -3.6], [0, 7.0]), 16, 6.6, { a: [1.5, 6.4], b: 0.42 });
  g.climb(wall(2, 7, -1, [3.6, 10.9], [0, 7.0]), 16, 6.6, { a: [0.8, 5.8], b: 0.42 });
  g.climb(wall(0, -11, 1, [-6.9, -4.6], [0, 7.0]), 5, 5, undefined, { woody: true });
  // Creeper, gone red, up the end walls, and fine trailing creepers down from the slot among the ivy.
  g.climb(wall(0, -11, 1, [1.0, 6.9], [0, 7.0]), 10, 6.4, undefined, { kind: "creeper" });
  g.climb(wall(0, 11, -1, [-6.9, -1.0], [0, 7.0]), 10, 6.4, undefined, { kind: "creeper" });
  for (const z of [-1.1, 1.1]) g.spill(v3(-6.9, 9.99, z), v3(6.9, 9.99, z), v3(0, 0, -Math.sign(z)), 30, [2.0, 7.5], undefined, 0, true);
  g.climb(wall(2, -7, 1, [-3.4, 3.4], [0, 7.0]), 8, 6.6, undefined, { woody: true });
  for (const b of r.beds) g.bed(b.x, b.z, b.y, 6, 30);
  // Ferns by the columns' bases, on the side away from the aisle.
  for (const cx of [-6, -2, 2, 6])
    for (const cz of [-3.8, 3.8]) {
      g.fern(cx + 0.35, 0, cz + Math.sign(cz) * 1.05, 0.5);
      g.fern(cx - 1.0, 0, cz + Math.sign(cz) * 0.5, 0.4);
    }
  g.foot(v3(-10.95, 0, -6.9), v3(-10.95, 0, 6.9), v3(1, 0, 0), 60, 3);
  g.foot(v3(10.95, 0, -6.9), v3(10.95, 0, 6.9), v3(-1, 0, 0), 60, 3);
  g.foot(v3(-4.3, 0, -6.95), v3(10.9, 0, -6.95), v3(0, 0, 1), 50, 2);
  g.foot(v3(-10.9, 0, 6.95), v3(4.3, 0, 6.95), v3(0, 0, -1), 50, 2);
  // Round the pool.
  g.foot(v3(-1.7, 0, -0.95), v3(1.7, 0, -0.95), v3(0, 0, -1), 14, 0);
  g.foot(v3(-1.7, 0, 0.95), v3(1.7, 0, 0.95), v3(0, 0, 1), 14, 0);
  g.cracks([-10.8, 10.8], [-6.8, 6.8], 0, 300, (_, z) => (Math.abs(z) > 2.6 ? 0.55 : 0.08));
  // Thick in the corners, round the columns' bases and the pool's kerb.
  g.corners(9000);
  g.stones(-10.3, 6.3, 0.6, 14, 0.12);
  g.stones(10.2, -6.3, 0.6, 10, 0.1);
}

function court(g: Garden, r: Room) {
  for (const t of r.trees) g.tree(t.x, t.y, t.z, t.size, { leaves: 1.35 });
  // Trees beyond the walls, their crowns over the cornice: broad ones and dark cypresses, all round.
  const rand = mulberry32(77);
  // Holm oaks, and every third a stone pine.
  [
    [-16, -15, 2.6],
    [-6, -17, 2.9],
    [5, -16.5, 2.5],
    [15, -15, 2.8],
    [21, -4, 2.4],
    [20, 7, 2.7],
    [11, 16, 2.5],
    [-2, 17, 2.8],
    [-14, 15, 2.5],
    [-21, 5, 2.6],
    [-20, -6, 2.7]
  ].forEach(([x, z, s], i) => g.farTree(x + (rand() - 0.5) * 2, z + (rand() - 0.5) * 2, s * (0.9 + rand() * 0.2), i % 3 === 1 ? "pine" : "oak"));
  for (const [x, z, h] of [
    [-10, -14, 13],
    [-8.6, -14.6, 11],
    [9.5, -13.5, 14],
    [17.5, 2, 12],
    [16.5, 11, 13],
    [-17, 10, 12],
    [4, 14, 11]
  ])
    g.cypress(x, z, h);
  // Wisteria hanging from the pergola's beam over the west half of the terrace, its old trunks up the piers.
  for (let i = 0; i < Math.round(46 * g.density); i++) g.raceme(v3(-11.5 + rand() * 11, 6.88, -6.35 + rand() * 0.45), 0.22 + rand() * 0.3);
  // The pergola: up its piers, over its rafters, and hanging from its beam.
  for (const c of [-9, -3.5, 2, 7.5]) {
    g.climb(wall(2, -5.84, 1, [c - 0.27, c + 0.27], [3.6, 6.9]), 2, 3.3, undefined, { woody: true });
    g.climb(wall(0, c + 0.28, 1, [-6.38, -5.86], [3.6, 6.9]), 1, 3.3);
    g.climb(wall(0, c - 0.28, -1, [-6.38, -5.86], [3.6, 6.9]), 1, 3.3);
  }
  g.spill(v3(-11.9, 7.21, -5.9), v3(11.9, 7.21, -5.9), v3(0, 0, 1), 70, [0.4, 2.2], UP, 0.3);
  g.spill(v3(-11.9, 7.21, -6.35), v3(11.9, 7.21, -6.35), v3(0, 0, -1), 30, [0.3, 1.4], UP, 0.3);
  // Over the terrace's edge.
  for (const [a, b] of [
    [-11.8, -6],
    [-1, 3.5],
    [7, 11.8]
  ])
    g.spill(v3(a, 3.79, -5.5), v3(b, 3.79, -5.5), v3(0, 0, 1), 26, [0.4, 2.8], UP);
  // Up the face of the terrace, the west wall over its bed, and the south wall behind you.
  g.climb(wall(2, -5.6, 1, [-11.8, -5.0], [0, 3.6]), 12, 3.5);
  g.climb(wall(2, -5.6, 1, [6.0, 11.8], [0, 3.6]), 9, 3.5);
  g.climb(wall(0, -12, 1, [-5.5, 8.8], [0.4, 7.4]), 18, 6.8, { a: [0.2, 8.0], b: 0.4 });
  g.climb(wall(2, 9, -1, [-11.8, -5], [0, 7.4]), 10, 5.5, undefined, { woody: true });
  g.climb(wall(2, 9, -1, [-4.5, 5.4], [0, 7.4]), 12, 6.4, undefined, { kind: "creeper" });
  g.spill(v3(-11.5, 7.49, -8.75), v3(11.5, 7.49, -8.75), v3(0, 0, 1), 26, [1.0, 3.8], undefined, 0, true);
  g.climb(wall(2, 9, -1, [6, 11.8], [0, 7.4]), 7, 4.5);
  // Down from the cornice in a few places.
  g.spill(v3(11.75, 7.49, -3), v3(11.75, 7.49, 4), v3(-1, 0, 0), 12, [0.4, 2.0]);
  g.spill(v3(-4, 7.49, 8.75), v3(3, 7.49, 8.75), v3(0, 0, -1), 10, [0.4, 1.8]);
  for (const b of r.beds) g.bed(b.x, b.z, b.y, 6, 50);
  g.foot(v3(11.95, 0, -8.9), v3(11.95, 0, 8.9), v3(-1, 0, 0), 120, 4);
  g.foot(v3(-11.9, 0, 8.95), v3(11.9, 0, 8.95), v3(0, 0, -1), 120, 5);
  g.foot(v3(-11.9, 0, -5.55), v3(11.9, 0, -5.55), v3(0, 0, 1), 120, 6);
  g.foot(v3(-11.95, 0, 2.7), v3(-11.95, 0, 8.9), v3(1, 0, 0), 40, 2);
  // Round the blocks standing in the court.
  g.foot(v3(-3.05, 0, 1), v3(-3.05, 0, 3), v3(-1, 0, 0), 14, 1);
  g.foot(v3(-3, 0, 3.05), v3(-1, 0, 3.05), v3(0, 0, 1), 14, 1);
  g.foot(v3(4, 0, 1.55), v3(7.5, 0, 1.55), v3(0, 0, 1), 18, 1);
  g.foot(v3(-9, 0, 6.05), v3(-6, 0, 6.05), v3(0, 0, 1), 16, 1);
  const edge = (x: number, z: number) => Math.max(0, 1 - Math.min(12 - Math.abs(x), 9 - Math.abs(z), z + 5.6) / 3);
  g.cracks([-11.8, 11.8], [-5.5, 8.8], 0, 900, (x, z) => edge(x, z) * 0.9 + 0.1, true);
  g.corners(12000);
  // Shrubs in the beds, and along the terrace's parapet.
  for (const [x, y, z, s] of [
    [-7.6, 0.52, -1.3, 0.75],
    [-5.3, 0.52, -3.7, 0.6],
    [5.05, 0.47, 6.25, 0.55],
    [7.0, 0.47, 4.35, 0.65],
    [-11.5, 0.32, -4.6, 0.55],
    [-11.5, 0.32, 1.9, 0.6],
    [-1.4, 3.6, -8.5, 0.75],
    [9.6, 3.6, -8.4, 0.7],
    [-10.6, 3.6, -8.5, 0.6]
  ])
    g.bush(x, y, z, s);
  // Pots on the terrace, each a small tree, and big pots of shrubs along the walls below.
  for (const [x, y, z, s] of [
    [-6.3, 3.6, -7.7, 0.55],
    [4.8, 3.6, -7.8, 0.5],
    [-10.9, 0, 7.75, 0.62],
    [11.0, 0, -4.4, 0.58]
  ]) {
    g.pot(x, y, z, 2.0);
    g.tree(x, y + 0.6, z, s);
  }
  for (const [x, z, s] of [
    [11.15, 2.9, 1.5],
    [-4.7, 8.2, 1.6],
    [3.4, 8.25, 1.4],
    [8.0, -1.0, 1.3]
  ]) {
    g.pot(x, 0, z, s, undefined, 2);
    g.bush(x, 0.33 * s, z, 0.32 * s);
  }
  // Shrubs grown up along the walls' feet, and ivy up the east wall and the tall pier.
  for (const z of [-3.2, 0.4, 5.6, 7.9]) g.bush(11.35, 0, z, 0.7 + ((z * 7.3) % 1) * 0.2);
  for (const x of [-9.8, -7.4, 6.3, 8.9]) g.bush(x, 0, -5.05, 0.65);
  for (const x of [-10.8, 7.6, 10.6]) g.bush(x, 0, 8.4, 0.75);
  g.climb(wall(0, 12, -1, [-5.4, 8.8], [0, 7.4]), 14, 6.5);
  g.climb(wall(2, 7, 1, [8.5, 10.5], [0, 5.5]), 4, 5.2);
  g.climb(wall(0, 8.5, -1, [5.0, 7.0], [0, 5.5]), 3, 5.2);
  g.spill(v3(8.5, 5.51, 5), v3(10.5, 5.51, 5), v3(0, 0, -1), 8, [0.3, 2.2], UP, 0.25);
  g.stones(11.2, -5, 0.6, 12, 0.12);
  g.stones(-11.2, 8.3, 0.6, 12, 0.12);
}

const PALETTES: Record<Room["name"], Palette> = {
  hall: { ivy: IVY, tree: hex("#2a4010"), fern: FERN, grass: GRASS, weed: WEED, creeper: CREEPER, trail: TRAIL },
  gallery: { ivy: IVY, tree: hex("#3b4a26", "#46552c", "#33421f", "#55603a"), fern: hex("#24450e", "#2f5212"), grass: GRASS, weed: WEED, trail: TRAIL },
  night: { ivy: IVY, tree: hex("#2a4010"), fern: FERN, grass: GRASS, weed: WEED, creeper: CREEPER, trail: TRAIL },
  court: {
    ivy: hex("#18300a", "#22400e", "#2c4a12", "#1a2c08", "#3a4a14"),
    tree: hex("#2e4c0e", "#3a5a12", "#46661a", "#2a420c", "#5a6a20"),
    fern: FERN,
    grass: hex("#3e5416", "#526020", "#6a6428", "#5c5a2a", "#4a5a1c"),
    weed: hex("#2e4c10", "#3a5814", "#2a420e"),
    // Bougainvillea's bracts over the pergola.
    bloom: hex("#b8206e", "#c8307e", "#a01860", "#d24a90"),
    creeper: CREEPER,
    trail: TRAIL,
    wisteria: hex("#9a88d0", "#b4a2e0", "#8070c0", "#c8b8ec"),
    cypress: hex("#1c2e12", "#22361a", "#1a2a10", "#263a18")
  }
};

const BUILD = { hall, gallery, night, court };

// One room's growth as meshes, in a group. `rubble` is the room's own stone. Counts are scaled by the tier the visit
// started on (never rebuilt when Auto steps down).
export function buildPlants(r: Room, materials: PlantMaterials, rubble: THREE.Material, tier: QualityTier, ground: Ground) {
  const density = tier === "low" ? 0.4 : tier === "medium" ? 0.75 : 1;
  const g = new Garden(r.name.length * 131 + 7, PALETTES[r.name], density, r, ground);
  BUILD[r.name](g, r);
  const group = new THREE.Group();
  const geometries: THREE.BufferGeometry[] = [];
  const shapes = {
    ivy: ivyLeaf(),
    oval: ovalLeaf(2),
    far: ovalLeaf(2, 0.3),
    fern: fernShape(5, tier === "low" ? 7 : 9, tier === "low" ? 8 : 12),
    tuft: tuftShape(21, 18),
    wallTuft: tuftShape(37, 16, 0.12, 0.36, true)
  };
  const add = (geometry: THREE.BufferGeometry, material: THREE.Material, shadow: boolean, detail = false) => {
    geometries.push(geometry);
    const mesh = new THREE.Mesh(geometry, material);
    if (detail) mesh.layers.set(DETAIL_LAYER);
    mesh.frustumCulled = false;
    mesh.castShadow = shadow;
    mesh.receiveShadow = true;
    group.add(mesh);
  };
  const batches: [Batch, THREE.BufferGeometry, THREE.Material, boolean, boolean][] = [
    [g.ivy, shapes.ivy, materials.leaf, true, false],
    [g.oval, shapes.oval, materials.leaf, true, false],
    [g.fine, shapes.far, materials.leaf, false, true],
    [g.far, shapes.far, materials.leaf, false, false],
    [g.ferns, shapes.fern, materials.fern, false, true],
    [g.tufts, shapes.tuft, materials.grass, false, true],
    [g.wallTufts, shapes.wallTuft, materials.grass, false, true]
  ];
  for (const [batch, shape, material, shadow, detail] of batches) if (batch.count) add(instanced(shape, batch), material, shadow, detail);
  Object.values(shapes).forEach((s) => s.dispose());
  if (g.stems.index.length) add(g.stems.build(), materials.stem, true);
  if (g.farWood.parts.length) {
    const merged = mergeGeometries(g.farWood.parts);
    g.farWood.parts.forEach((p) => p.dispose());
    if (merged) add(merged, materials.wood, false);
  }
  for (const [parts, material] of [
    [g.wood.parts, materials.wood],
    [g.pots, materials.pot],
    [g.cords, materials.cord],
    [g.rubble, rubble],
    [g.frames, materials.frame],
    [g.canvases, materials.canvas]
  ] as [THREE.BufferGeometry[], THREE.Material][]) {
    if (!parts.length) continue;
    const merged = mergeGeometries(parts.map((p) => (p.index ? p : mergeVertices(p))));
    parts.forEach((p) => p.dispose());
    if (merged) add(merged, material, true);
  }
  const leaves = g.ivy.count + g.oval.count;
  return { group, geometries, counts: { leaves, ferns: g.ferns.count, tufts: g.tufts.count + g.wallTufts.count } };
}
