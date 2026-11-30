/* eslint-disable @typescript-eslint/no-explicit-any -- TSL's node types do not model every operator. */
import * as THREE from "three/webgpu";
import { mergeGeometries } from "three/examples/jsm/utils/BufferGeometryUtils.js";
import { attribute, cameraPosition, cos, dot, float, floor, fract, length, max, mix, mx_noise_float, normalize, positionGeometry, positionWorld, pow, select, sin, smoothstep, step, vec3, normalWorld } from "three/tsl";
import { COMB } from "./comb";
import type { Lighting } from "./light";
import { BOTTOM_BAR } from "./setting";

// Worker bees, a centimetre and a half long: crawling over the comb in starts and stops, turning by angle, keeping a
// little apart, getting out of the knife's way, and coming to feed at cells it has opened; a few always in the air,
// lit up against the sun. One draw for every body (legs walking in the shader from each bee's gait) and one for the
// wings. Forward is +x, up (out of the comb) is +z.

const BODY_HEIGHT = 0.3;
type Bee = {
  x: number;
  y: number;
  z: number;
  heading: number;
  turn: number;
  speed: number;
  want: number;
  // Seconds left of what it is doing: walking, pausing, feeding.
  wait: number;
  mode: "walk" | "pause" | "feed" | "fly" | "dance";
  gait: number;
  flap: number;
  // In the air: where it is going, its velocity.
  goal: THREE.Vector3;
  vel: THREE.Vector3;
  flown: number;
  // In the air: on its way out of the picture, gone, coming back, hanging about, or coming in to land; for how long.
  // "far": one of the bees roaming the air behind the comb, never landing.
  trip: "out" | "away" | "back" | "hover" | "land" | "far";
  timer: number;
  anchor: THREE.Vector3;
  q: THREE.Quaternion;
  bank: number;
  dance: number;
  feedAt: number;
  seed: number;
};

function ellipsoid(rx: number, ry: number, rz: number, x: number, y: number, z: number, kind: number, segments = 16) {
  const g = new THREE.SphereGeometry(1, segments, Math.max(8, segments * 0.75));
  g.scale(rx, ry, rz).translate(x, y, z);
  return tag(g, kind);
}
function tag(g: THREE.BufferGeometry, kind: number, leg = -1, seg = 0) {
  const n = g.attributes.position.count;
  g.setAttribute("aKind", new THREE.Float32BufferAttribute(new Float32Array(n).fill(kind), 1));
  g.setAttribute("aLeg", new THREE.Float32BufferAttribute(new Float32Array(n).fill(leg), 1));
  g.setAttribute("aSeg", new THREE.Float32BufferAttribute(new Float32Array(n).fill(seg), 1));
  g.deleteAttribute("uv");
  return g;
}
// A thin segment from a to b.
function rod(a: THREE.Vector3, b: THREE.Vector3, r0: number, r1: number, kind: number, leg = -1, seg = 0) {
  const length = a.distanceTo(b);
  const g = new THREE.CylinderGeometry(r1, r0, length, 5, 1);
  g.translate(0, length / 2, 0);
  const q = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), b.clone().sub(a).normalize());
  g.applyQuaternion(q).translate(a.x, a.y, a.z);
  return tag(g, kind, leg, seg);
}

function beeBody(low: boolean) {
  const parts: THREE.BufferGeometry[] = [];
  // Kinds: 0 thorax, 1 abdomen, 2 head, 3 eyes, 4 legs and antennae.
  parts.push(ellipsoid(0.2, 0.18, 0.18, 0, 0, 0, 0));
  // The abdomen, tapering behind and tipped down a little.
  const abdomen = new THREE.SphereGeometry(1, 20, 14);
  const p = abdomen.attributes.position as THREE.BufferAttribute;
  for (let i = 0; i < p.count; i++) {
    const x = p.getX(i);
    const taper = x < 0 ? 1 - (x * x) * 0.35 : 1;
    p.setXYZ(i, x * 0.42 - 0.5, p.getY(i) * 0.21 * taper, p.getZ(i) * 0.19 * taper - (x < 0 ? x * x * 0.06 : 0));
  }
  abdomen.computeVertexNormals();
  parts.push(tag(abdomen, 1));
  parts.push(ellipsoid(0.12, 0.15, 0.15, 0.26, 0, -0.01, 2));
  for (const s of [-1, 1]) parts.push(ellipsoid(0.065, 0.06, 0.1, 0.28, s * 0.1, 0.01, 3, 10));
  // Fur: sparse shells of hair standing off the thorax and head, and a thinner one over the front of the abdomen
  // (kinds 5 and 6), drawn as specks cut out of each shell so the silhouette goes soft and catches the light.
  // On Low, two coarser shells in place of three: most of the bee's triangles are in them.
  const shells = low ? [1.16, 1.32] : [1.12, 1.24, 1.36];
  for (const s of shells) parts.push(ellipsoid(0.2 * s, 0.18 * s, 0.18 * s, 0, 0, 0.01, 5, low ? 14 : 22));
  parts.push(ellipsoid(0.12 * 1.16, 0.15 * 1.16, 0.15 * 1.16, 0.26, 0, -0.01, 5, 14));
  const fuzzBelly = abdomen.clone().scale(1.07, 1.12, 1.12).translate(-0.04, 0, 0);
  parts.push(tag(fuzzBelly, 6));
  // Antennae: elbowed, out and forward.
  for (const s of [-1, 1]) {
    const a = new THREE.Vector3(0.36, s * 0.04, 0.05);
    const b = new THREE.Vector3(0.44, s * 0.1, 0.16);
    const c = new THREE.Vector3(0.62, s * 0.2, 0.12);
    parts.push(rod(a, b, 0.014, 0.012, 4), rod(b, c, 0.012, 0.01, 4));
  }
  // Legs: three pairs from under the thorax, each femur out and down, tibia down to the foot. aLeg numbers them for the
  // gait (0..5), aSeg how far out a vertex is (0 hip, 1 foot), so the shader can swing and lift each.
  const hips = [0.1, 0.0, -0.1];
  const feet = [
    [0.42, 0.42],
    [0.02, 0.5],
    [-0.4, 0.46]
  ];
  hips.forEach((hx, k) => {
    for (const s of [-1, 1]) {
      const leg = k * 2 + (s > 0 ? 1 : 0);
      const hip = new THREE.Vector3(hx, s * 0.08, -0.12);
      const knee = new THREE.Vector3((hx + feet[k][0]) / 2, s * feet[k][1] * 0.62, 0.02);
      const foot = new THREE.Vector3(feet[k][0], s * feet[k][1], -BODY_HEIGHT + 0.02);
      const femur = rod(hip, knee, 0.028, 0.022, 4, leg, 0);
      const tibia = rod(knee, foot, 0.02, 0.012, 4, leg, 1);
      // aSeg runs 0 to 1 along the whole leg.
      for (const [g, from, to] of [
        [femur, hip, knee],
        [tibia, knee, foot]
      ] as [THREE.BufferGeometry, THREE.Vector3, THREE.Vector3][]) {
        const pos = g.attributes.position as THREE.BufferAttribute;
        const seg = g.attributes.aSeg as THREE.BufferAttribute;
        const total = hip.distanceTo(knee) + knee.distanceTo(foot);
        for (let i = 0; i < pos.count; i++) {
          const v = new THREE.Vector3(pos.getX(i), pos.getY(i), pos.getZ(i));
          const along = from === hip ? hip.distanceTo(v) : hip.distanceTo(knee) + knee.distanceTo(v);
          seg.setX(i, Math.min(1, along / total));
          void to;
        }
      }
      parts.push(femur, tibia);
    }
  });
  const merged = mergeGeometries(parts.map((g) => g.toNonIndexed()))!;
  parts.forEach((g) => g.dispose());
  return merged;
}

function wingGeometry() {
  // Two pairs: the fore wing long and narrow, the hind smaller; each a flat ellipse from its root, lying back over the
  // abdomen. aWing: 0 fore, 1 hind; aSide -1 left, 1 right; the root at the origin of each.
  const parts: THREE.BufferGeometry[] = [];
  for (const [w, len, wid, x0] of [
    [0, 0.82, 0.24, 0.06],
    [1, 0.56, 0.17, -0.04]
  ])
    for (const side of [-1, 1]) {
      const shape = new THREE.Shape();
      shape.absellipse(len / 2, 0, len / 2, wid / 2, 0, Math.PI * 2, false, 0);
      const g = new THREE.ShapeGeometry(shape, 18);
      const n = g.attributes.position.count;
      const pos = g.attributes.position as THREE.BufferAttribute;
      const roots = new Float32Array(n * 3);
      for (let i = 0; i < n; i++) roots.set([x0, side * 0.08, 0.15], i * 3);
      // Laid in the wing's own plane: x along it, y across.
      for (let i = 0; i < n; i++) pos.setY(i, pos.getY(i) * side);
      g.setAttribute("aWing", new THREE.Float32BufferAttribute(new Float32Array(n).fill(w), 1));
      g.setAttribute("aSide", new THREE.Float32BufferAttribute(new Float32Array(n).fill(side), 1));
      g.setAttribute("aRoot", new THREE.Float32BufferAttribute(roots, 3));
      parts.push(g);
    }
  const merged = mergeGeometries(parts)!;
  parts.forEach((g) => g.dispose());
  return merged;
}

// `count` on the comb (`onBars` of them starting out on the frame's bars), `flyers` in the air in front of it, `distant`
// roaming the air behind it, out of focus.
export function buildBees(l: Lighting, count: number, flyers: number, low = false, onBars = 0, distant = 0) {
  const total = count + flyers + distant;
  const body = beeBody(low);
  // Each bee's gait phase, walking speed (for the legs), flap phase and whether it is flying.
  const gait = new THREE.InstancedBufferAttribute(new Float32Array(total * 4), 4);
  gait.setUsage(THREE.DynamicDrawUsage);
  body.setAttribute("aGait", gait);
  const kind = attribute("aKind", "float") as any;
  const leg = attribute("aLeg", "float") as any;
  const seg = attribute("aSeg", "float") as any;
  const g = attribute("aGait", "vec4") as any;
  // Tripod gait: legs 0, 3, 4 together, then 1, 2, 5. Each swings forward and back about its hip, lifting as it
  // comes forward; in the air the legs hang down and back.
  const set = select(leg.equal(0).or(leg.equal(3)).or(leg.equal(4)), float(0), float(Math.PI)) as any;
  const phase = g.x.add(set) as any;
  const swing = sin(phase).mul(0.42).mul(g.y) as any;
  const lift = max(cos(phase), 0).mul(0.09).mul(g.y) as any;
  const p = positionGeometry as any;
  const isLeg = leg.greaterThanEqual(0) as any;
  const reach = seg.mul(seg) as any;
  const inAir = g.w as any;
  const legMoved = vec3(p.x.add(swing.mul(reach).mul(0.5)).sub(inAir.mul(reach).mul(0.25)), p.y.mul(float(1).sub(inAir.mul(reach).mul(0.35))), p.z.add(lift.mul(reach)).add(inAir.mul(reach).mul(0.12))) as any;
  // The abdomen breathes: a slow pump in and out.
  const pump = select(kind.equal(1), sin(g.x.mul(0.3).add(g.z)).mul(0.03).add(1), float(1)) as any;
  const bodyMaterial = new THREE.MeshPhysicalNodeMaterial({ alphaTest: 0.5 });
  // The fur's specks: each shell keeps a scatter of points, fewer the further out it lies.
  const shell = kind.greaterThanEqual(5) as any;
  const cellOf = floor(positionGeometry.mul(62)) as any;
  const speck = fract(sin(dot(cellOf, vec3(12.9898, 78.233, 37.719))).mul(43758.5453)) as any;
  const out = length(positionGeometry.sub(vec3(select(kind.equal(6), float(-0.5), float(0.05)), 0, 0))) as any;
  bodyMaterial.opacityNode = select(shell, step(select(kind.equal(6), float(0.78), out.mul(2.2).add(0.2)), speck), float(1));
  bodyMaterial.positionNode = select(isLeg, legMoved, vec3(p.x, p.y.mul(pump), p.z.mul(pump)));
  // Colours: a golden-brown furry thorax, a banded abdomen (amber bands, black between, the tip dark), a dark head and
  // eyes, black legs.
  const band = sin(p.x.add(0.5).mul(Math.PI * 2 / 0.16)) as any;
  const bands = smoothstep(-0.15, 0.25, band) as any;
  const tip = smoothstep(-0.75, -0.88, p.x) as any;
  const abdomenColour = mix(mix(vec3(0.55, 0.3, 0.05), vec3(0.04, 0.025, 0.015), bands), vec3(0.03, 0.02, 0.01), tip.max(smoothstep(-0.3, -0.18, p.x).mul(0.4))) as any;
  const thoraxColour = mix(vec3(0.3, 0.2, 0.08), vec3(0.55, 0.38, 0.16), mx_noise_float(positionGeometry.mul(40)).mul(0.5).add(0.5)) as any;
  const hairColour = mix(vec3(0.26, 0.17, 0.08), vec3(0.55, 0.4, 0.2), speck) as any;
  const colour = select(shell, select(kind.equal(6), mix(hairColour.mul(0.8), vec3(0.08, 0.05, 0.02), bands.mul(0.7)), hairColour), select(kind.equal(0), thoraxColour, select(kind.equal(1), abdomenColour, select(kind.equal(2), vec3(0.06, 0.045, 0.03), select(kind.equal(3), vec3(0.02, 0.018, 0.015), vec3(0.025, 0.02, 0.015)))))) as any;
  bodyMaterial.colorNode = colour;
  bodyMaterial.roughnessNode = select(shell, float(0.9), select(kind.equal(3), float(0.15), select(kind.equal(1), float(0.45), float(0.8))));
  bodyMaterial.clearcoatNode = select(kind.equal(3), float(1), select(kind.equal(1), float(0.4), float(0)));
  bodyMaterial.clearcoatRoughnessNode = float(0.1);
  // Fur: a soft sheen at the silhouette, and the sun through it from behind, the thorax's most of all.
  const toEye = normalize(cameraPosition.sub(positionWorld)) as any;
  const edge = pow(float(1).sub(max(dot(normalWorld, toEye), 0)), 2.5) as any;
  const fuzz = select(shell, float(1.6), select(kind.equal(0), float(0.6), select(kind.equal(1), bands.oneMinus().mul(0.3).add(0.15), select(kind.equal(2), float(0.4), float(0))))) as any;
  const behind = pow(max(dot(toEye, (l.toSun as any).negate()), 0), 1.5) as any;
  bodyMaterial.emissiveNode = (l.sun as any).mul(vec3(1, 0.7, 0.35)).mul(edge.mul(fuzz).mul(behind.mul(0.9).add(0.12)));
  bodyMaterial.sheenNode = select(kind.equal(0), vec3(0.8, 0.6, 0.3), select(kind.equal(1), vec3(0.35, 0.22, 0.1), vec3(0, 0, 0))) as any;
  bodyMaterial.sheenRoughnessNode = float(0.4);
  const bodies = new THREE.InstancedMesh(body, bodyMaterial, total);
  bodies.castShadow = !low;
  bodies.receiveShadow = true;
  bodies.frustumCulled = false;

  const wingGeo = wingGeometry();
  wingGeo.setAttribute("aGait", gait);
  const w = attribute("aWing", "float") as any;
  const side = attribute("aSide", "float") as any;
  const root = attribute("aRoot", "vec3") as any;
  // At rest the wings lie back over the abdomen, crossed a little; in the air they beat (about 230 a second, shown as a
  // fast flicker and a blur of transparency).
  const rest = float(Math.PI * 0.92) as any;
  const beat = sin(g.z.mul(1)).mul(0.9) as any;
  const sweep = mix(rest.add(side.mul(0.12)), side.mul(1.55).add(beat.mul(0.25)), inAir) as any;
  const raise = mix(float(0.06), beat.mul(0.9), inAir) as any;
  const q = positionGeometry as any;
  // Turn about z by sweep (the wing's own x lies along it), then raise its outer edge.
  const ca = cos(sweep) as any;
  const sa = sin(sweep) as any;
  const outward = q.x as any;
  const rotated = vec3(ca.mul(outward).sub(sa.mul(q.y)), sa.mul(outward).add(ca.mul(q.y)), outward.mul(sin(raise)).mul(side.mul(0).add(1))) as any;
  const wingMaterial = new THREE.MeshPhysicalNodeMaterial({ transparent: true, depthWrite: false, side: THREE.DoubleSide, roughness: 0.15, metalness: 0, clearcoat: 1, clearcoatRoughness: 0.05 });
  wingMaterial.positionNode = rotated.add(root).add(vec3(0, 0, w.mul(-0.01)));
  // Veins: a few dark lines along and across the membrane.
  const along = sin(q.x.mul(48).add(q.y.mul(12))).abs() as any;
  const veins = smoothstep(0.93, 1.0, along).mul(0.6) as any;
  wingMaterial.colorNode = mix(vec3(0.75, 0.72, 0.65), vec3(0.15, 0.1, 0.05), veins);
  wingMaterial.opacityNode = mix(float(0.22).add(veins), float(0.1), inAir);
  // Iridescence: a thin-film sheen of colour where the light glances off them.
  const glance = pow(float(1).sub(max(dot(toEye, vec3(0, 0, 1)), 0).abs()), 3) as any;
  wingMaterial.emissiveNode = (l.sun as any).mul(mix(vec3(0.3, 0.6, 0.9), vec3(0.9, 0.5, 0.8), sin(q.x.mul(20)).mul(0.5).add(0.5))).mul(glance.mul(0.25).add(pow(max(dot(toEye, (l.toSun as any).negate()), 0), 3).mul(0.35)));
  const wings = new THREE.InstancedMesh(wingGeo, wingMaterial, total);
  wings.frustumCulled = false;
  wings.renderOrder = 2;

  // Each bee, scattered over the comb.
  let seed = 5309;
  const random = () => ((seed = (seed * 16807) % 2147483647) - 1) / 2147483646;
  const onComb = (b: Bee) => {
    b.x = (random() - 0.5) * (COMB.width - 2);
    b.y = (random() - 0.5) * (COMB.height - 1.5);
  };
  // Somewhere well out of the picture: off to a side, up, or behind the eye.
  const farAway = (out: THREE.Vector3) => {
    const side = random() < 0.5 ? -1 : 1;
    const kind = random();
    if (kind < 0.45) return out.set(side * (110 + random() * 90), 10 + random() * 60, -40 + random() * 160);
    if (kind < 0.75) return out.set((random() - 0.5) * 160, 70 + random() * 50, -20 + random() * 80);
    return out.set((random() - 0.5) * 120, (random() - 0.2) * 40, 90 + random() * 60);
  };
  // Somewhere on the frame's bars: the top bar (out along its ears), the sides, or the bottom bar.
  const onFrame = (b: Bee) => {
    const where = random();
    const side = random() < 0.5 ? -1 : 1;
    if (where < 0.4) {
      b.x = (random() - 0.5) * (COMB.width + 7);
      b.y = COMB.height / 2 + 0.4 + random() * 1.5;
    } else if (where < 0.75) {
      b.x = side * (COMB.width / 2 + 0.35 + random() * 0.6);
      b.y = (random() - 0.5) * (COMB.height + 1);
    } else {
      b.x = (random() - 0.5) * (COMB.width + 1.5);
      b.y = BOTTOM_BAR + 0.3 + random() * 0.6;
    }
  };
  // Somewhere in the air behind the comb, between it and the hives: out of focus there, a busy blur of bees.
  const backdrop = (out: THREE.Vector3) => out.set((random() - 0.5) * 200, -30 + random() * 70, -12 - random() * 110);
  // In the air in front of the comb, where bees hang about.
  const loiter = (out: THREE.Vector3, near?: THREE.Vector3) =>
    near ? out.set(near.x + (random() - 0.5) * 6, near.y + (random() - 0.5) * 4, Math.max(2.5, near.z + (random() - 0.5) * 4)) : out.set((random() - 0.5) * 46, -11 + random() * 24, 3 + random() * 14);

  const bees: Bee[] = Array.from({ length: total }, (_, i) => {
    const air = i >= count;
    const far = i >= count + flyers;
    const b = {
      x: 0,
      y: 0,
      z: BODY_HEIGHT,
      heading: random() * Math.PI * 2,
      turn: 0,
      speed: 0,
      want: 0,
      wait: random() * 2,
      mode: air ? "fly" : random() < 0.5 ? "pause" : "walk",
      gait: random() * 10,
      flap: random() * 100,
      goal: new THREE.Vector3(),
      vel: new THREE.Vector3(),
      flown: 0,
      feedAt: -1,
      seed: random(),
      trip: far ? "far" : "hover",
      timer: 2 + random() * 6,
      anchor: new THREE.Vector3(),
      q: new THREE.Quaternion(),
      bank: 0,
      dance: 0
    } as Bee;
    onComb(b);
    if (i < onBars + 3) onFrame(b);
    if (far) {
      backdrop(b.anchor);
      b.x = b.anchor.x;
      b.y = b.anchor.y;
      b.z = b.anchor.z;
      backdrop(b.goal);
      b.vel.set((random() - 0.5) * 20, (random() - 0.5) * 6, (random() - 0.5) * 20);
    } else if (air) {
      loiter(b.anchor);
      b.goal.copy(b.anchor);
      b.x = b.anchor.x;
      b.y = b.anchor.y;
      b.z = b.anchor.z;
    }
    return b;
  });
  // A few dancers near the middle of the comb, telling the others where the flowers are.
  for (let i = 0; i < Math.min(3, count); i++) {
    const b = bees[i];
    b.mode = "dance";
    b.x = (random() - 0.5) * 16;
    b.y = (random() - 0.5) * 8;
    b.heading = random() * Math.PI * 2;
    b.dance = random() * 3;
    b.timer = 10 + random() * 14;
    b.anchor.set(b.x, b.y, b.heading);
  }

  const takeOff = (b: Bee, vx: number, vy: number) => {
    b.mode = "fly";
    b.flown = 0;
    b.vel.set(vx, vy, 16);
    b.trip = random() < 0.55 ? "out" : "hover";
    b.timer = 2 + random() * 5;
    if (b.trip === "out") farAway(b.goal);
    else {
      loiter(b.anchor, pos.set(b.x, b.y, 6 + random() * 6));
      b.goal.copy(b.anchor);
    }
  };

  // A grid of who is where, so each bee looks only at its neighbours.
  const GRID = 1.5;
  const grid = new Map<number, number[]>();
  const key = (x: number, y: number) => Math.floor(x / GRID) * 1000 + Math.floor(y / GRID);

  const m = new THREE.Matrix4();
  const basis = new THREE.Matrix4();
  const qn = new THREE.Quaternion();
  const qa = new THREE.Quaternion();
  const e = new THREE.Euler();
  const pos = new THREE.Vector3();
  const scale = new THREE.Vector3(1, 1, 1);
  const dir = new THREE.Vector3();
  const want = new THREE.Vector3();
  const fx = new THREE.Vector3();
  const fy = new THREE.Vector3();
  const fz = new THREE.Vector3();
  const zAxis = new THREE.Vector3(0, 0, 1);
  const xAxis = new THREE.Vector3(1, 0, 0);
  const worldUp = new THREE.Vector3(0, 1, 0);
  const angleTo = (a: number) => Math.atan2(Math.sin(a), Math.cos(a));
  // Where a walking bee may go: the comb and the frame's faces, the top bar out along its ears.
  const X = COMB.width / 2 + 1.0;
  const XT = COMB.width / 2 + 4.0;
  const YT = COMB.height / 2 + 2.0;
  const YB = BOTTOM_BAR + 0.15;

  // `knife`: where the blade touches the face, if it does; `honeyAt`: how much honey an open cell at a point holds.
  const update = (dt: number, time: number, knife: THREE.Vector3 | null, honeyAt: (x: number, y: number) => number) => {
    grid.clear();
    for (let i = 0; i < total; i++) {
      const b = bees[i];
      if (b.mode === "fly") continue;
      const k = key(b.x, b.y);
      const list = grid.get(k);
      if (list) list.push(i);
      else grid.set(k, [i]);
    }
    for (let i = 0; i < total; i++) {
      const b = bees[i];
      b.flap += dt * 160;
      let wag = 0;
      if (b.mode === "fly") {
        b.flown += dt;
        b.timer -= dt;
        pos.set(b.x, b.y, b.z);
        const toGoal = dir.copy(b.goal).sub(pos).length();
        let cruise = 12;
        // Behind the comb: roaming from one point to the next, never landing.
        if (b.trip === "far") {
          cruise = 22;
          if (toGoal < 4 || random() < dt * 0.15) backdrop(b.goal);
        }
        // Out of the picture and gone a while; back from somewhere else, to hang about in front of the comb, or to land.
        if (b.trip === "out") {
          cruise = 70;
          if (toGoal < 8) {
            b.trip = "away";
            b.timer = 3 + random() * 16;
            b.vel.set(0, 0, 0);
          }
        } else if (b.trip === "away") {
          cruise = 0;
          if (b.timer <= 0) {
            farAway(pos);
            b.x = pos.x;
            b.y = pos.y;
            b.z = pos.z;
            b.trip = "back";
            loiter(b.anchor);
            b.goal.copy(b.anchor);
          }
        } else if (b.trip === "back") {
          cruise = 55;
          if (toGoal < 4) {
            b.trip = "hover";
            b.timer = 1.5 + random() * 5;
          }
        } else if (b.trip === "hover") {
          // Hanging in the air, darting a little this way and that.
          cruise = 9;
          if (toGoal < 0.8 || random() < dt * 1.5) loiter(b.goal, b.anchor);
          if (b.timer <= 0) {
            if (random() < 0.6) {
              b.trip = "land";
              b.goal.set(THREE.MathUtils.clamp(b.anchor.x + (random() - 0.5) * 8, -COMB.width / 2 + 1, COMB.width / 2 - 1), THREE.MathUtils.clamp(b.anchor.y + (random() - 0.5) * 6, -COMB.height / 2 + 1, COMB.height / 2 - 0.5), BODY_HEIGHT);
              // Now and then onto the frame instead.
              if (random() < 0.3) {
                onFrame(b);
                b.goal.set(b.x, b.y, BODY_HEIGHT);
                b.x = pos.x;
                b.y = pos.y;
              }
            } else {
              b.trip = "out";
              farAway(b.goal);
            }
          }
        } else if (b.trip === "land") {
          // In slowly, steadying just off the comb, then down onto it.
          cruise = toGoal > 3 ? 14 : 4 + toGoal * 2;
          if (b.z < BODY_HEIGHT + 0.25 && toGoal < 0.6) {
            b.mode = "pause";
            b.wait = 0.4 + random() * 1.2;
            b.z = BODY_HEIGHT;
            b.x = b.goal.x;
            b.y = b.goal.y;
            b.heading = Math.atan2(b.vel.y, b.vel.x);
            b.vel.set(0, 0, 0);
          }
        }
        if (b.mode === "fly" && b.trip !== "away") {
          want.copy(b.goal).sub(pos.set(b.x, b.y, b.z));
          const length = want.length();
          want.multiplyScalar(length > 1e-4 ? Math.min(cruise, length * 3) / length : 0);
          // Steered toward it with a bee's restless jinks.
          const jink = b.trip === "hover" ? 60 : 20;
          b.vel.x += (want.x - b.vel.x) * Math.min(1, dt * 3.5) + (random() - 0.5) * jink * dt;
          b.vel.y += (want.y - b.vel.y) * Math.min(1, dt * 3.5) + (random() - 0.5) * jink * dt;
          b.vel.z += (want.z - b.vel.z) * Math.min(1, dt * 3.5) + (random() - 0.5) * jink * 0.5 * dt;
          b.x += b.vel.x * dt;
          b.y += b.vel.y * dt;
          b.z = b.trip === "far" ? b.z + b.vel.z * dt : Math.max(BODY_HEIGHT, b.z + b.vel.z * dt);
          // Never through the comb or the frame.
          if (Math.abs(b.x) < X + 1 && b.y < YT + 1 && b.y > YB - 1 && b.z < 1.2 && b.trip !== "land" && b.trip !== "far") b.z = 1.2;
          const h = Math.atan2(b.vel.y, b.vel.x);
          const turning = angleTo(h - b.heading);
          b.heading += turning * Math.min(1, dt * 8);
          b.bank += (THREE.MathUtils.clamp(turning * 2, -0.7, 0.7) - b.bank) * Math.min(1, dt * 6);
        }
      } else {
        b.wait -= dt;
        // The knife coming: every bee in its path up and away into the air before the blade gets there, the ones a little
        // further off scurrying clear of it. None is ever under the blade.
        let fleeing = false;
        if (knife) {
          const dx = b.x - knife.x;
          const dy = b.y - knife.y;
          const d = Math.hypot(dx, dy);
          if (d < 3.2 && (i % 2 === 0 || d < 2.2)) {
            takeOff(b, (dx / (d + 0.01)) * 14, (dy / (d + 0.01)) * 14 + 6);
            continue;
          }
          if (d < 7) {
            fleeing = true;
            const away = Math.atan2(dy, dx);
            b.heading += angleTo(away - b.heading) * Math.min(1, dt * 12);
            b.want = 7;
            b.mode = "walk";
            b.wait = Math.max(b.wait, 1.2);
          }
        }
        if (b.mode === "dance" && !fleeing) {
          // The waggle dance: a straight run with the body shaking side to side, then a loop back round to the start,
          // alternately to the left and to the right.
          b.dance += dt;
          b.timer -= dt;
          const lap = b.dance % 3.2;
          const runAngle = b.anchor.z;
          if (lap < 1.4) {
            b.heading = runAngle;
            b.want = 1.1;
            wag = Math.sin(b.dance * Math.PI * 2 * 13) * 0.35;
          } else {
            const side = Math.floor(b.dance / 3.2) % 2 === 0 ? 1 : -1;
            b.heading = runAngle + Math.PI + side * Math.PI * ((lap - 1.4) / 1.8 - 0.5);
            b.want = 1.0;
          }
          if (b.timer <= 0) {
            b.mode = "walk";
            b.wait = 1;
          }
        } else if (!fleeing) {
          if (b.wait <= 0) {
            // What next: mostly walking a little way, or stopping a moment; now and then off into the air.
            if (random() < 0.07 && b.mode !== "feed") {
              takeOff(b, (random() - 0.5) * 6, 3 + random() * 4);
              continue;
            }
            b.mode = b.mode === "walk" ? "pause" : "walk";
            b.wait = b.mode === "walk" ? 0.5 + random() * 2.4 : 0.3 + random() * 2.8;
            b.want = 0.8 + random() * 1.8;
            b.turn = (random() - 0.5) * 2.4;
          }
          // Honey: a bee near an open cell goes to it and feeds there, head in.
          if (b.mode !== "feed") {
            const here = honeyAt(b.x + Math.cos(b.heading) * 0.6, b.y + Math.sin(b.heading) * 0.6);
            if (here > 0.15 && random() < dt * 3) {
              b.mode = "feed";
              b.wait = 3 + random() * 6;
            }
          } else if (honeyAt(b.x + Math.cos(b.heading) * 0.6, b.y + Math.sin(b.heading) * 0.6) < 0.05) b.wait = Math.min(b.wait, 0.2);
        }
        const moving = b.mode === "walk" || b.mode === "dance";
        b.speed += ((moving ? b.want : 0) - b.speed) * Math.min(1, dt * 6);
        if (b.mode === "walk") {
          // Turning by angle, its rate jittering.
          b.turn += (random() - 0.5) * dt * 6;
          b.turn *= 1 - Math.min(1, dt * 1.5);
          b.heading += b.turn * dt * (fleeing ? 0.2 : 1);
        }
        // Keeping apart: steer from any neighbour too close, and push off a little.
        const k0 = Math.floor(b.x / GRID);
        const k1 = Math.floor(b.y / GRID);
        for (let gx = k0 - 1; gx <= k0 + 1; gx++)
          for (let gy = k1 - 1; gy <= k1 + 1; gy++) {
            const list = grid.get(gx * 1000 + gy);
            if (!list) continue;
            for (const j of list) {
              if (j === i) continue;
              const o = bees[j];
              const dx = b.x - o.x;
              const dy = b.y - o.y;
              const d2 = dx * dx + dy * dy;
              if (d2 > 0.95 * 0.95 || d2 < 1e-6) continue;
              const d = Math.sqrt(d2);
              const push = (0.95 - d) * (b.mode === "dance" ? 0.1 : 0.5);
              b.x += (dx / d) * push * Math.min(1, dt * 8);
              b.y += (dy / d) * push * Math.min(1, dt * 8);
              if (b.mode === "walk") b.heading += angleTo(Math.atan2(dy, dx) - b.heading) * dt * 1.5;
            }
          }
        b.x += Math.cos(b.heading) * b.speed * dt;
        b.y += Math.sin(b.heading) * b.speed * dt;
        // Over the comb and the frame, not off them: turn back in at the edges.
        const xMax = b.y > COMB.height / 2 + 0.2 ? XT : X;
        if (Math.abs(b.x) > xMax || b.y > YT || b.y < YB) {
          b.heading += angleTo(Math.atan2(-b.y, -b.x) - b.heading) * Math.min(1, dt * 4);
          b.x = THREE.MathUtils.clamp(b.x, -xMax, xMax);
          b.y = THREE.MathUtils.clamp(b.y, YB, YT);
        }
        b.gait += dt * b.speed * 9;
        // The side bars stand a little proud of the comb's face.
        const sideBar = b.y < COMB.height / 2 + 0.2 ? THREE.MathUtils.smoothstep(Math.abs(b.x), COMB.width / 2 - 0.1, COMB.width / 2 + 0.2) * 0.35 : 0;
        b.z = BODY_HEIGHT + sideBar + (b.y > COMB.height / 2 ? 0.05 : 0) + Math.abs(Math.sin(b.gait * 0.5)) * 0.015 * Math.min(1, b.speed);
        b.bank *= 1 - Math.min(1, dt * 8);
      }

      // Pose. On the comb: lying on its face (up out of it), heading in its plane, the dancers waggling. In the air:
      // upright, facing where it flies, pitched a little by its climb and banked into its turns. Eased between the two,
      // so a take-off rolls the body up off the comb and a landing lays it down.
      const air = b.mode === "fly";
      const feeding = b.mode === "feed";
      if (air) {
        // Facing where it flies, its climb or dive softened (y is up in the world; the comb's face is x and y).
        fx.set(b.vel.x, b.vel.y * 0.4, b.vel.z);
        if (fx.lengthSq() < 1e-4) fx.set(Math.cos(b.heading), 0, Math.sin(b.heading));
        fx.normalize();
        fz.copy(worldUp).addScaledVector(fx, -fx.dot(worldUp)).normalize();
        fy.crossVectors(fz, fx);
        qn.setFromRotationMatrix(basis.makeBasis(fx, fy, fz));
        qn.multiply(qa.setFromAxisAngle(xAxis, b.bank));
      } else {
        qn.setFromAxisAngle(zAxis, b.heading + wag);
        if (feeding) qn.multiply(qa.setFromEuler(e.set(0, 0.35, 0)));
      }
      b.q.slerp(qn, b.flown < 0.6 || b.mode !== "fly" ? Math.min(1, dt * 10) : Math.min(1, dt * 14));
      if (b.trip === "away" && air) {
        bodies.setMatrixAt(i, m.makeScale(0, 0, 0));
        wings.setMatrixAt(i, m);
      } else {
        pos.set(b.x, b.y, b.z - (feeding ? 0.06 : 0));
        m.compose(pos, b.q, scale);
        bodies.setMatrixAt(i, m);
        wings.setMatrixAt(i, m);
      }
      gait.setXYZW(i, b.gait, Math.min(1, b.speed * 1.2) + (feeding ? 0.15 * Math.sin(time * 6 + i) : 0), air ? b.flap : b.flap * 0.02, air ? 1 : 0);
    }
    bodies.instanceMatrix.needsUpdate = true;
    wings.instanceMatrix.needsUpdate = true;
    gait.needsUpdate = true;
  };

  // How busy the air is near the comb, for the buzz.
  const flying = () => bees.reduce((a, b) => a + (b.mode === "fly" && b.trip !== "away" && b.trip !== "out" && b.trip !== "far" ? 1 : 0), 0);
  return { bodies, wings, update, flying, bees, geometries: [body, wingGeo], materials: [bodyMaterial, wingMaterial] };
}
