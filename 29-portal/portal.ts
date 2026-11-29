import * as THREE from "three/webgpu";
import { faceBounds, room, type Hit } from "./world";

// A portal is a living blob of loose jelly. Its outline is where a handful of metaballs merge (BLOBS of them, each on its
// own loose spring, wandering, and left behind by how the portal moves, so dragging it pulls lobes out of it and lets them
// slosh back), and over that a ring of RIM radii, each a mass tied to its neighbours by
// tension (so a knock runs round the rim as a wave), pulled gently to a slowly wandering rest shape, and thrown about by
// how the portal moves. Carried, it hangs in front of you on a loose spring and its trailing side stretches and sloshes;
// fired, it flies to the wall and splats flat; it never quite stops moving.

export const RIM = 128;
// The oval's half width and half height, metres, at size 1. Tall enough to walk through.
export const HALF = new THREE.Vector2(0.66, 1.08);
// How far past the rim the portal's quad reaches, for the edge's wisps and flames, as a multiple of the oval.
export const REACH = 2.7;
export const CARRY_SCALE = 0.62;
export const MAX_PORTALS = 8;
export const SIZES = { min: 0.4, max: 3.2 };
export const BLOBS = 6;
// Each metaball: where it sits at rest (metres at size 1), its radius, how stiffly it holds there, and how far and how
// fast it wanders. The middle one holds the hole open; the outer ones are looser the further out they sit.
const LAYOUT = [
  { x: 0, y: -0.05, r: 0.32, k: 90, wander: 0.06 },
  { x: 0.1, y: 0.5, r: 0.25, k: 38, wander: 0.14 },
  { x: -0.08, y: -0.62, r: 0.27, k: 48, wander: 0.12 },
  { x: 0.34, y: -0.22, r: 0.2, k: 22, wander: 0.18 },
  { x: -0.33, y: 0.2, r: 0.2, k: 26, wander: 0.18 },
  { x: -0.05, y: 0.86, r: 0.15, k: 12, wander: 0.2 }
];
// The outline's distance scale: far off, the merged blobs fall off like one ball this big.
export const BLOB_SPAN = Math.sqrt(LAYOUT.reduce((s, b) => s + b.r * b.r, 0));
const LAG = 0.35;
const STRAY = 0.6;

export type PortalState = "off" | "carried" | "flying" | "locked" | "closing";

export type Portal = {
  index: number;
  state: PortalState;
  pos: THREE.Vector3;
  vel: THREE.Vector3;
  acc: THREE.Vector3;
  quat: THREE.Quaternion;
  // Open-ness (0 shut, 1 open; less while carried) and the visitor's chosen size.
  scale: number;
  scaleVel: number;
  size: number;
  sizeGoal: number;
  goal: { pos: THREE.Vector3; quat: THREE.Quaternion; box: number } | null;
  box: number;
  flightTime: number;
  rim: Float32Array;
  rimVel: Float32Array;
  // Each metaball's x, y and radius (metres at size 1, from the portal's middle), and its velocity.
  blobs: Float32Array;
  blobVel: Float32Array;
  energy: number;
  seed: number;
  right: THREE.Vector3;
  up: THREE.Vector3;
  normal: THREE.Vector3;
};

export function makePortal(index: number): Portal {
  return {
    index,
    state: "off",
    pos: new THREE.Vector3(),
    vel: new THREE.Vector3(),
    acc: new THREE.Vector3(),
    quat: new THREE.Quaternion(),
    scale: 0,
    scaleVel: 0,
    size: 1,
    sizeGoal: 1,
    goal: null,
    box: -1,
    flightTime: 0,
    rim: new Float32Array(RIM).fill(1),
    rimVel: new Float32Array(RIM),
    blobs: new Float32Array(LAYOUT.flatMap((b) => [b.x, b.y, b.r])),
    blobVel: new Float32Array(BLOBS * 2),
    energy: 1,
    seed: index * 17.3 + 4.1,
    right: new THREE.Vector3(1, 0, 0),
    up: new THREE.Vector3(0, 1, 0),
    normal: new THREE.Vector3(0, 0, 1)
  };
}

export const isOpen = (p: Portal) => p.state !== "off";
// Portals come in pairs: 0 and 1, 2 and 3, and so on.
export const partnerOf = (i: number) => i ^ 1;
// Its size on the wall right now, in metres.
export const extent = (p: Portal) => p.size * p.scale;

const basis = new THREE.Matrix4();
export function quatFrom(right: THREE.Vector3, up: THREE.Vector3, normal: THREE.Vector3, out = new THREE.Quaternion()) {
  basis.makeBasis(right, up, normal);
  return out.setFromRotationMatrix(basis);
}

// Where a portal of `size` fired along `hit` would land: square to the face, its top up the wall (or, on a floor or
// ceiling, pointing the way you look), slid wholly onto the face, and down to the floor if it's nearly there. Null if it
// can't fit, or would cover another.
export function landing(hit: Hit, forward: THREE.Vector3, size: number, others: Portal[]) {
  const n = hit.normal.clone();
  const up = Math.abs(n.y) < 0.5 ? new THREE.Vector3(0, 1, 0) : new THREE.Vector3(forward.x, 0, forward.z).normalize().multiplyScalar(n.y > 0 ? 1 : -1);
  if (up.lengthSq() < 0.5) up.set(0, 0, -1);
  const right = new THREE.Vector3().crossVectors(up, n).normalize();
  up.crossVectors(n, right).normalize();
  const { lo, hi } = faceBounds(hit);
  const pos = hit.point.clone();
  const margin = 0.06;
  // A face too small for it (a column, a pier, a narrow sill) takes it smaller, down to the smallest size there is.
  for (let a = 0; a < 3; a++) {
    if (Math.abs(n.getComponent(a)) > 0.5) continue;
    const span = (hi.getComponent(a) - lo.getComponent(a)) / 2 - margin;
    size = Math.min(size, span / Math.hypot(HALF.x * right.getComponent(a), HALF.y * up.getComponent(a)));
  }
  if (size < SIZES.min - 1e-6) return null;
  const hx = HALF.x * size;
  const hy = HALF.y * size;
  for (let a = 0; a < 3; a++) {
    if (Math.abs(n.getComponent(a)) > 0.5) continue;
    const reach = Math.hypot(hx * right.getComponent(a), hy * up.getComponent(a)) + margin;
    const min = lo.getComponent(a) + reach;
    const max = hi.getComponent(a) - reach;
    if (min > max + 1e-6) return null;
    pos.setComponent(a, Math.min(max, Math.max(min, pos.getComponent(a))));
  }
  // A wall portal low enough to be nearly on the floor sits on it, so you can walk in.
  const floor = room.current.inside.min.y;
  if (Math.abs(n.y) < 0.5 && room.current.boxes[hit.box].min.y <= floor + 0.01 && pos.y - hy < floor + 0.7) pos.y = floor + hy + margin;
  pos.addScaledVector(n, 0.012);
  for (const o of others) {
    if (o.state !== "locked") continue;
    if (o.normal.dot(n) > 0.9 && o.pos.distanceTo(pos) < HALF.y * (o.size + size) * 0.8) return null;
  }
  return { pos, quat: quatFrom(right, up, n), box: hit.box, size };
}

const scratch = { a: new THREE.Vector3(), v: new THREE.Vector3() };
const lastVel = new Map<number, THREE.Vector3>();

// One step of a portal's motion toward where it wants to be. `carry` is where it hangs in front of the eye.
export function stepPortal(p: Portal, dt: number, time: number, carry: { pos: THREE.Vector3; quat: THREE.Quaternion }) {
  let prevVel = lastVel.get(p.index);
  if (!prevVel) lastVel.set(p.index, (prevVel = new THREE.Vector3()));
  prevVel.copy(p.vel);
  let scaleGoal = 1;
  if (p.state === "carried") {
    // A loose, slightly bouncy follow; a big portal hangs further off.
    scratch.v.copy(carry.pos);
    spring(p, scratch.v, 40, 0.48, dt);
    p.quat.slerp(carry.quat, 1 - Math.exp(-dt * 6));
    scaleGoal = CARRY_SCALE;
  } else if (p.state === "flying" && p.goal) {
    p.flightTime += dt;
    spring(p, p.goal.pos, 260, 0.75, dt);
    p.quat.slerp(p.goal.quat, 1 - Math.exp(-dt * 16));
    scaleGoal = 0.85;
  } else if (p.state === "locked") {
    p.vel.set(0, 0, 0);
  } else if (p.state === "closing") {
    scaleGoal = 0;
    p.vel.multiplyScalar(Math.exp(-dt * 4));
    p.pos.addScaledVector(p.vel, dt);
  }
  // Open-ness on its own spring, popping open with an overshoot; size eases to what's asked, with a wobble.
  const k = 140;
  p.scaleVel += ((scaleGoal - p.scale) * k - p.scaleVel * 2 * Math.sqrt(k) * (p.state === "closing" ? 0.9 : 0.42)) * dt;
  p.scale = Math.max(0, p.scale + p.scaleVel * dt);
  const grow = p.sizeGoal - p.size;
  p.size += grow * (1 - Math.exp(-dt * 9));
  if (Math.abs(grow) > 0.002) for (let i = 0; i < RIM; i++) p.rimVel[i] += grow * dt * 40 * (1 + 0.3 * Math.sin(i * 0.15 + time * 3));
  if (p.state === "closing" && p.scale < 0.02) {
    p.state = "off";
    p.scale = 0;
    p.scaleVel = 0;
  }

  p.acc.copy(p.vel).sub(prevVel).divideScalar(Math.max(dt, 1e-4));
  p.right.set(1, 0, 0).applyQuaternion(p.quat);
  p.up.set(0, 1, 0).applyQuaternion(p.quat);
  p.normal.set(0, 0, 1).applyQuaternion(p.quat);
  const speed = p.vel.length();
  p.energy += (1 + Math.min(speed * 0.35, 1.4) - p.energy) * (1 - Math.exp(-dt * 6));
  stepRim(p, dt, time);
  stepBlobs(p, dt, time);
}

// The metaballs: each sprung loosely to a home that wanders on its own slow loop, and left behind as the portal
// accelerates (as if the portal were dragged out from under it), the looser ones furthest, so a swing stretches the
// outline into trailing lobes that bounce back and slosh.
export function stepBlobs(p: Portal, dt: number, time: number) {
  const ax = p.acc.dot(p.right);
  const ay = p.acc.dot(p.up);
  const steps = Math.max(1, Math.ceil(dt / (1 / 240)));
  const h = dt / steps;
  for (let i = 0; i < BLOBS; i++) {
    const b = LAYOUT[i];
    const ph = p.seed * (i + 1) * 1.7;
    const hx = b.x + b.wander * (Math.sin(time * (0.31 + i * 0.07) + ph) + 0.45 * Math.sin(time * (0.83 + i * 0.11) + ph * 2.3));
    const hy = b.y + b.wander * (Math.cos(time * (0.27 + i * 0.09) + ph * 1.3) + 0.45 * Math.sin(time * (0.71 + i * 0.13) + ph * 0.7));
    const damp = 2 * Math.sqrt(b.k) * 0.3;
    for (let s = 0; s < steps; s++) {
      const x = p.blobs[i * 3];
      const y = p.blobs[i * 3 + 1];
      p.blobVel[i * 2] += (-(x - hx) * b.k - p.blobVel[i * 2] * damp - ax * LAG) * h;
      p.blobVel[i * 2 + 1] += (-(y - hy) * b.k - p.blobVel[i * 2 + 1] * damp - ay * LAG) * h;
      p.blobs[i * 3] += p.blobVel[i * 2] * h;
      p.blobs[i * 3 + 1] += p.blobVel[i * 2 + 1] * h;
    }
    // Never pulled clean away.
    const dx = p.blobs[i * 3] - b.x;
    const dy = p.blobs[i * 3 + 1] - b.y;
    const d = Math.hypot(dx, dy);
    if (d > STRAY) {
      p.blobs[i * 3] = b.x + (dx / d) * STRAY;
      p.blobs[i * 3 + 1] = b.y + (dy / d) * STRAY;
      p.blobVel[i * 2] *= 0.5;
      p.blobVel[i * 2 + 1] *= 0.5;
    }
    p.blobs[i * 3 + 2] = b.r * (1 + 0.12 * Math.sin(time * (0.5 + i * 0.17) + ph * 3.1));
  }
}

// Back to a fresh, round-ish blob, for a newly summoned portal.
export function resetShape(p: Portal) {
  p.rim.fill(1);
  p.rimVel.fill(0);
  p.blobVel.fill(0);
  LAYOUT.forEach((b, i) => p.blobs.set([b.x, b.y, b.r], i * 3));
}

// Kicks every metaball out from the middle (a splat) or along a direction (a poke).
function kickBlobs(p: Portal, out: number, along = 0, theta = 0) {
  for (let i = 0; i < BLOBS; i++) {
    const x = p.blobs[i * 3];
    const y = p.blobs[i * 3 + 1] - 0.06;
    const d = Math.hypot(x, y) || 1;
    p.blobVel[i * 2] += (x / d) * out * (0.6 + 0.4 * Math.sin(i * 2.1 + p.seed)) + Math.cos(theta) * along;
    p.blobVel[i * 2 + 1] += (y / d) * out * (0.6 + 0.4 * Math.cos(i * 1.7 + p.seed)) + Math.sin(theta) * along;
  }
}

// The outline, as a number that is 1 on it, below 1 inside and above 1 outside: the merged metaballs' 1/√(Σ r²/d²) (for one
// ball, d/r), over the jelly ring's radius there. `x`, `y` in metres at size 1.
export function shapeAt(p: Portal, x: number, y: number) {
  let f = 0;
  for (let i = 0; i < BLOBS; i++) {
    const dx = x - p.blobs[i * 3];
    const dy = y - p.blobs[i * 3 + 1];
    const r = p.blobs[i * 3 + 2];
    f += (r * r) / (dx * dx + dy * dy + 4e-4);
  }
  return 1 / Math.sqrt(f) / radiusAt(p, x / HALF.x, y / HALF.y);
}

// A point on the outline in the direction `theta` from the middle (metres at size 1).
export function edgePoint(p: Portal, theta: number) {
  const c = Math.cos(theta);
  const s = Math.sin(theta);
  let lo = 0;
  let hi = 2.4;
  for (let i = 0; i < 14; i++) {
    const m = (lo + hi) / 2;
    if (shapeAt(p, c * m, s * m + 0.06) < 1) lo = m;
    else hi = m;
  }
  return { x: c * lo, y: s * lo + 0.06 };
}

function spring(p: Portal, target: THREE.Vector3, k: number, zeta: number, dt: number) {
  const c = 2 * Math.sqrt(k) * zeta;
  scratch.a.copy(target).sub(p.pos).multiplyScalar(k).addScaledVector(p.vel, -c);
  p.vel.addScaledVector(scratch.a, dt);
  p.pos.addScaledVector(p.vel, dt);
}

// The rim as a loop of loose jelly: r'' = c² r_θθ − β r_θθθθ − k (r − rest) − γ r' + ν r'_θθ − inertia. Tension carries
// a knock round the rim as a travelling wave; a little stiffness against bending and a viscosity that falls hardest on
// the finest ripples keep it smooth; the weak pull to rest and light damping keep it loose and slow to settle.
const WAVES = [
  { k: 3, amp: 0.02, rate: -0.21 },
  { k: 5, amp: 0.012, rate: -0.33 },
  { k: 7, amp: 0.006, rate: 0.55 }
];
const H = (Math.PI * 2) / RIM;
const TENSION = 7.5 / (H * H);
const BEND = 0.0016 / (H * H * H * H);
const PULL = 22;
const DAMP = 1.6;
const VISCOUS = 0.012 / (H * H);
const THROW = 0.12;
const rest = new Float32Array(RIM);
const lap = new Float32Array(RIM);
export function stepRim(p: Portal, dt: number, time: number) {
  const ax = p.acc.dot(p.right) / HALF.x;
  const ay = p.acc.dot(p.up) / HALF.y;
  const vx = p.vel.dot(p.right) / HALF.x;
  const vy = p.vel.dot(p.up) / HALF.y;
  const az = p.acc.dot(p.normal);
  for (let i = 0; i < RIM; i++) {
    const theta = ((i + 0.5) / RIM) * Math.PI * 2 - Math.PI;
    let r = 1;
    for (const w of WAVES) r += w.amp * Math.sin(w.k * theta + time * w.rate + p.seed * w.k);
    rest[i] = r + Math.max(-0.14, Math.min(0.4, -(vx * Math.cos(theta) + vy * Math.sin(theta)) * 0.05));
  }
  const steps = Math.max(1, Math.ceil(dt / (1 / 480)));
  const h = dt / steps;
  for (let s = 0; s < steps; s++) {
    for (let i = 0; i < RIM; i++) lap[i] = p.rim[(i + RIM - 1) % RIM] + p.rim[(i + 1) % RIM] - 2 * p.rim[i];
    for (let i = 0; i < RIM; i++) {
      const theta = ((i + 0.5) / RIM) * Math.PI * 2 - Math.PI;
      const bend = lap[(i + RIM - 1) % RIM] + lap[(i + 1) % RIM] - 2 * lap[i];
      const visc = p.rimVel[(i + RIM - 1) % RIM] + p.rimVel[(i + 1) % RIM] - 2 * p.rimVel[i];
      const force = TENSION * lap[i] - BEND * bend - PULL * (p.rim[i] - rest[i]) - DAMP * p.rimVel[i] + VISCOUS * visc - THROW * (ax * Math.cos(theta) + ay * Math.sin(theta)) - 0.004 * az;
      p.rimVel[i] += force * h;
    }
    for (let i = 0; i < RIM; i++) {
      p.rim[i] += p.rimVel[i] * h;
      if (p.rim[i] < 0.45) {
        p.rim[i] = 0.45;
        p.rimVel[i] = Math.max(0, p.rimVel[i]);
      } else if (p.rim[i] > 2.1) {
        p.rim[i] = 2.1;
        p.rimVel[i] = Math.min(0, p.rimVel[i]);
      }
    }
  }
}

// A splat: the rim flung out unevenly, so the knock runs round it in waves.
export function splat(p: Portal, strength: number) {
  for (let i = 0; i < RIM; i++) p.rimVel[i] += strength * (0.7 + 0.5 * Math.sin(i * 0.2 + p.seed) + 0.25 * Math.sin(i * 0.53 + p.seed * 3));
  p.scaleVel += strength * 0.5;
  kickBlobs(p, strength * 0.5);
}

// A poke at one point of the rim (a slosh), and a shiver all round, for a portal that couldn't land.
export function poke(p: Portal, theta: number, strength: number) {
  for (let i = 0; i < RIM; i++) {
    const a = ((i + 0.5) / RIM) * Math.PI * 2 - Math.PI;
    const d = Math.atan2(Math.sin(a - theta), Math.cos(a - theta));
    p.rimVel[i] += strength * Math.exp(-(d * d) / 0.08);
  }
  kickBlobs(p, 0, strength * 0.35, theta);
}
export function shiver(p: Portal, strength: number) {
  for (let i = 0; i < RIM; i++) p.rimVel[i] += strength * Math.sin(i * ((Math.PI * 2 * 7) / RIM));
  kickBlobs(p, strength * 0.25 * Math.sin(p.seed * 9.1 + performance.now() * 0.01));
}

export function radiusAt(p: Portal, x: number, y: number) {
  const theta = Math.atan2(y, x);
  const f = ((theta + Math.PI) / (Math.PI * 2)) * RIM - 0.5;
  const i = Math.floor(f);
  const t = f - i;
  const a = p.rim[(i + RIM) % RIM];
  const b = p.rim[(i + 1 + RIM) % RIM];
  return a + (b - a) * t;
}

// Where a world point sits in a portal's own frame: across, up, and out from its face (metres).
export function local(p: Portal, point: THREE.Vector3, out = new THREE.Vector3()) {
  scratch.v.copy(point).sub(p.pos);
  return out.set(scratch.v.dot(p.right), scratch.v.dot(p.up), scratch.v.dot(p.normal));
}

// Whether a point in a portal's frame lies within its opening (with `slack`, a fraction of the oval).
export function within(p: Portal, l: THREE.Vector3, slack = 1) {
  const s = Math.max(extent(p), 1e-3);
  return shapeAt(p, l.x / s, l.y / s) < slack;
}

// The map from one portal's space into the other's: in through the face of `from`, out through the face of `to`, scaled
// by their sizes.
const flip = new THREE.Matrix4().makeRotationY(Math.PI);
const ma = new THREE.Matrix4();
const mb = new THREE.Matrix4();
const one = new THREE.Vector3(1, 1, 1);
const ratio = new THREE.Vector3();
export function through(from: Portal, to: Portal, out = new THREE.Matrix4(), scaled = true) {
  ma.compose(from.pos, from.quat, one).invert();
  const r = scaled ? to.size / Math.max(from.size, 1e-3) : 1;
  mb.compose(to.pos, to.quat, ratio.set(r, r, r));
  return out.copy(mb).multiply(flip).multiply(ma);
}
