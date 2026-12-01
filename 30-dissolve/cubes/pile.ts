import * as THREE from "three/webgpu";
import { CERAMIC_CUBE, FACE_CUBE, type Carving, type Slot } from "./carve";
import type { Impact } from "./sim";

// The cubes' own physics, small and made for this, in the calendar's frame: each cube a rigid body of its own (a cube's
// inertia is the same about every axis, so its spin needs no tensor) falling under gravity, spinning, and meeting the
// floor at its lowest corner with an impulse there, so it bounces, skids and tumbles over as a real one does. They do not
// meet each other in the air; on the floor each one that comes to rest raises a height field under it, which the next
// lands on, and one perched on a step too steep slides off it first, so they heap. The tiles still up and the slab behind
// them are solid to them, and a tile hit hard enough comes loose. Flights (up into the letters, back into the calendar)
// are scripted on curves.

const GRAVITY = 16;
// How near the pointer's ray a cube is batted away.
const REACH = 0.8;
const CELL = 0.0625;
const FIELD = { nx: 384, nz: 256, back: 3 };

// What a cube is doing.
const HOME = 0; // in the calendar: the calendar draws it
const LOOSE = 1; // falling, tumbling
const REST = 2; // asleep on the floor
const FLYING = 3; // on a scripted path
const PLACED = 4; // part of a letter
const HELD = 5; // shown in place, about to let go

export type Stage = "standing" | "letters" | "spelt" | "fallen" | "returning";

// `frames`: where each piece is now, as the calendar has put it, kept up to date by the caller every frame.
export function makePile(v: Carving, mesh: THREE.InstancedMesh, frames: THREE.Matrix4[], floorY: number, centreX: number) {
  const N = v.count;
  const P = v.pieces.length;
  const pos = new Float32Array(N * 3);
  const vel = new Float32Array(N * 3);
  const quat = new Float32Array(N * 4);
  const spin = new Float32Array(N * 3);
  const size = new Float32Array(N);
  const scale = new Float32Array(N);
  const state = new Uint8Array(N);
  const still = new Float32Array(N);
  const age = new Float32Array(N);
  const slides = new Uint8Array(N);
  const from = new Float32Array(N * 3);
  const fromQ = new Float32Array(N * 4);
  const to = new Float32Array(N * 3);
  const toQ = new Float32Array(N * 4);
  const lift = new Float32Array(N);
  const fromS = new Float32Array(N);
  const toS = new Float32Array(N);
  const start = new Float32Array(N);
  const length = new Float32Array(N);
  const twist = new Float32Array(N * 4);
  const ending = new Uint8Array(N);
  const pop = new Float32Array(N);
  // How hot a cube glows, 0 to 1: at the crack as it comes away, at the click as it locks into a letter, and under the light
  // that runs along the message; drawn at its edges (finale.tsx). And how far a letter's cube leans out toward the pointer.
  const heat = new Float32Array(N);
  const lean = new Float32Array(N);
  const placedList: number[] = [];
  const x0 = centreX - (FIELD.nx * CELL) / 2;
  const z0 = -FIELD.back;
  const heights = new Float32Array(FIELD.nx * FIELD.nz).fill(floorY);
  const active = new Int32Array(N);
  let activeCount = 0;
  const inList = new Uint8Array(N);
  const wake = (i: number) => {
    if (!inList[i]) {
      inList[i] = 1;
      active[activeCount++] = i;
    }
  };

  const whole = v.pieces.map(() => true);
  const hits = new Float32Array(P);
  const toughness = v.pieces.map(() => 14 + Math.random() * 30);
  const shake = new Float32Array(P);
  const homing = new Int32Array(P);
  const tiles = v.pieces.map((p, i) => (p.kind === "tile" ? i : -1)).filter((i) => i >= 0);
  const pending: { at: number; piece: number; point: THREE.Vector3 | null }[] = [];

  const matrix = mesh.instanceMatrix.array as Float32Array;
  // Cubes are drawn from slots handed out as their pieces come away, in that order, so only those in play are drawn
  // (the instance count is the slots in use): a tile's worth at the first crack rather than every cube in the calendar.
  // Each slot's colour and glow are kept here, for the caller to send up.
  const slotOf = new Int32Array(N).fill(-1);
  const slotColour = new Float32Array(N * 3);
  const slotHeat = new Float32Array(N);
  let used = 0;
  let coloursChanged = false;
  const freeSlots = () => {
    slotOf.fill(-1);
    used = 0;
    mesh.count = 0;
  };
  let clock = 0;
  const impacts: Impact[] = [];
  const snaps: number[] = [];
  // Where each piece let go since the caller last looked, across the calendar, for its crack.
  const broken: number[] = [];

  for (let i = 0; i < N; i++) quat[i * 4 + 3] = 1;
  matrix.fill(0);
  mesh.instanceMatrix.needsUpdate = true;

  // The instance's matrix from its place, turn and size (0 hides it), moved by an offset for the letters' swell and lean.
  function write(i: number, s: number, dx = 0, dy = 0, dz = 0) {
    const x = quat[i * 4];
    const y = quat[i * 4 + 1];
    const z = quat[i * 4 + 2];
    const w = quat[i * 4 + 3];
    if (slotOf[i] < 0) return;
    const o = slotOf[i] * 16;
    matrix[o] = (1 - 2 * (y * y + z * z)) * s;
    matrix[o + 1] = 2 * (x * y + w * z) * s;
    matrix[o + 2] = 2 * (x * z - w * y) * s;
    matrix[o + 3] = 0;
    matrix[o + 4] = 2 * (x * y - w * z) * s;
    matrix[o + 5] = (1 - 2 * (x * x + z * z)) * s;
    matrix[o + 6] = 2 * (y * z + w * x) * s;
    matrix[o + 7] = 0;
    matrix[o + 8] = 2 * (x * z + w * y) * s;
    matrix[o + 9] = 2 * (y * z - w * x) * s;
    matrix[o + 10] = (1 - 2 * (x * x + y * y)) * s;
    matrix[o + 11] = 0;
    matrix[o + 12] = pos[i * 3] + dx;
    matrix[o + 13] = pos[i * 3 + 1] + dy;
    matrix[o + 14] = pos[i * 3 + 2] + dz;
    matrix[o + 15] = 1;
  }

  // The highest the heap stands anywhere under a square of half-width h, and raising it.
  function ground(x: number, z: number, h: number) {
    const i0 = Math.max(0, Math.floor((x - h - x0) / CELL));
    const i1 = Math.min(FIELD.nx - 1, Math.floor((x + h - x0) / CELL));
    const j0 = Math.max(0, Math.floor((z - h - z0) / CELL));
    const j1 = Math.min(FIELD.nz - 1, Math.floor((z + h - z0) / CELL));
    let top = floorY;
    for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) top = Math.max(top, heights[j * FIELD.nx + i]);
    return top;
  }
  function raise(x: number, z: number, h: number, top: number) {
    const i0 = Math.max(0, Math.floor((x - h - x0) / CELL));
    const i1 = Math.min(FIELD.nx - 1, Math.floor((x + h - x0) / CELL));
    const j0 = Math.max(0, Math.floor((z - h - z0) / CELL));
    const j1 = Math.min(FIELD.nz - 1, Math.floor((z + h - z0) / CELL));
    for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) heights[j * FIELD.nx + i] = Math.max(heights[j * FIELD.nx + i], top);
  }
  function reheap() {
    heights.fill(floorY);
    for (let i = 0; i < N; i++) if (state[i] === REST) raise(pos[i * 3], pos[i * 3 + 2], size[i] * 0.45, pos[i * 3 + 1] + size[i] / 2);
    fieldChanged = true;
  }
  let fieldChanged = false;
  let reheapDue = false;
  let reheapAt = 0;
  let heatChanged = false;
  // The warm cubes: anything that warms a cube lists it here.
  const hotList = new Int32Array(N);
  const inHot = new Uint8Array(N);
  let hotCount = 0;
  const warmUp = (i: number) => {
    if (inHot[i]) return;
    inHot[i] = 1;
    hotList[hotCount++] = i;
  };
  let wasHot = false;
  // The pointer's ray, in the calendar's frame, and how hard it is moving (0 to 1) and which way, set by the caller.
  const poking = { on: false, o: new THREE.Vector3(), d: new THREE.Vector3(0, 0, -1), v: new THREE.Vector3(), strength: 0 };

  // The tiles still up, as boxes, read off where the calendar has them each frame; and the slab's face, and its edges.
  const boxes = new Float32Array(P * 6);
  const piecePos = new THREE.Vector3();
  const pieceQuat = new THREE.Quaternion();
  const pieceScale = new THREE.Vector3();
  let slabFront = -0.35;
  const slabRect = [0, 0, 0, 0];
  function measure() {
    standingCount = 0;
    around.fill(Infinity, 0, 3);
    around.fill(-Infinity, 3, 6);
    for (const p of tiles) {
      if (!whole[p]) continue;
      const e = frames[p].elements;
      const sx = Math.hypot(e[0], e[1], e[2]);
      const sz = Math.hypot(e[8], e[9], e[10]);
      boxes.set([e[12] - 0.5 * sx, e[12] + 0.5 * sx, e[13] - 0.625 * sx, e[13] + 0.625 * sx, e[14] - 0.15 * sz, e[14] + 0.15 * sz], p * 6);
      standing[standingCount++] = p;
      around[0] = Math.min(around[0], boxes[p * 6]);
      around[1] = Math.min(around[1], boxes[p * 6 + 2]);
      around[2] = Math.min(around[2], boxes[p * 6 + 4]);
      around[3] = Math.max(around[3], boxes[p * 6 + 1]);
      around[4] = Math.max(around[4], boxes[p * 6 + 3]);
      around[5] = Math.max(around[5], boxes[p * 6 + 5]);
    }
    const e = frames[v.slab].elements;
    slabFront = e[14] + 0.06;
    slabRect[0] = slabHalf.x;
    slabRect[1] = slabHalf.y;
    slabRect[2] = e[12];
    slabRect[3] = e[13];
  }
  const slabHalf = new THREE.Vector2(5, 4);
  // The tiles still up, and the box round them all, so a cube nowhere near any (most of them, in the heap) skips them.
  const standing = new Int32Array(P);
  let standingCount = 0;
  const around = new Float32Array(6);
  // Whether anything still stands for the cubes to hit, besides the floor.
  let blocking = true;

  // Let a piece go: the calendar stops drawing it and its cubes are shown where it was, let go from the bottom up, pushed
  // away from where it was struck. Its neighbours shaken, and perhaps knocked loose after it.
  const at = new THREE.Vector3();
  function breakPiece(p: number, point: THREE.Vector3 | null) {
    if (!whole[p] || stage !== "standing") return false;
    whole[p] = false;
    // Across the calendar for a day (for its sound), or NaN for any other piece.
    broken.push(v.pieces[p].kind === "tile" ? frames[p].elements[12] - centreX : NaN);
    const piece = v.pieces[p];
    frames[p].decompose(piecePos, pieceQuat, pieceScale);
    const k = pieceScale.x;
    for (let i = piece.start; i < piece.start + piece.count; i++) {
      slotOf[i] = used;
      slotColour[used * 3] = v.colour[i * 3];
      slotColour[used * 3 + 1] = v.colour[i * 3 + 1];
      slotColour[used * 3 + 2] = v.colour[i * 3 + 2];
      used++;
    }
    mesh.count = used;
    coloursChanged = true;
    for (let i = piece.start; i < piece.start + piece.count; i++) {
      const o = i * 3;
      at.fromArray(v.local, o).applyMatrix4(frames[p]);
      pos[o] = at.x;
      pos[o + 1] = at.y;
      pos[o + 2] = at.z;
      quat.set([pieceQuat.x, pieceQuat.y, pieceQuat.z, pieceQuat.w], i * 4);
      size[i] = v.size[i] * k;
      // Bursting a little out from the piece's middle, and forward off its face; the slab, at the back, goes over
      // backwards, heaping behind where the tiles' cubes heap in front.
      const ox = (pos[o] - piecePos.x) / Math.max(0.3, k);
      const oy = (pos[o + 1] - piecePos.y) / Math.max(0.3, k);
      let vx = ox * 1.1 + (Math.random() - 0.5) * 0.6;
      let vy = oy * 0.8 + 0.3 + Math.random() * 0.8;
      let vz = piece.kind === "slab" ? -0.2 - Math.random() * 0.9 : 0.7 + Math.random() * 1.8;
      if (point) {
        const dx = pos[o] - point.x;
        const dy = pos[o + 1] - point.y;
        const f = 3.2 * Math.exp(-(dx * dx + dy * dy) / 0.12);
        const d = Math.hypot(dx, dy) + 0.05;
        vx += (dx / d) * f;
        vy += (dy / d) * f;
        vz += f * 0.8;
      }
      vel.set([vx, vy, vz], o);
      spin.set([(Math.random() - 0.5) * 9, (Math.random() - 0.5) * 9, (Math.random() - 0.5) * 9], o);
      state[i] = HELD;
      heat[i] = piece.kind === "slab" ? 0.35 + Math.random() * 0.3 : 0.65 + Math.random() * 0.35;
      warmUp(i);
      // The bottom goes first and the rest follow, a crumble rather than the whole block at once.
      age[i] = -v.rise[i] * 0.24 - Math.random() * 0.05;
      still[i] = 0;
      slides[i] = 0;
      scale[i] = size[i];
      write(i, size[i]);
      wake(i);
    }
    mesh.instanceMatrix.needsUpdate = true;
    // Knocked loose: the tile below likeliest, then beside, then above.
    if (piece.kind === "tile") {
      const e = frames[p].elements;
      for (const q of tiles) {
        if (!whole[q] || q === p) continue;
        const f = frames[q].elements;
        const dx = Math.abs(f[12] - e[12]) / 1.1;
        const dy = (f[13] - e[13]) / 1.35;
        if (dx > 1.5 || Math.abs(dy) > 1.5) continue;
        const chance = dx < 0.5 && dy < -0.5 ? 0.42 : Math.abs(dy) < 0.5 ? 0.2 : dx < 0.5 ? 0.1 : 0.04;
        shake[q] = Math.max(shake[q], 0.6);
        if (Math.random() < chance) pending.push({ at: clock + 0.35 + Math.random() * 0.6, piece: q, point: null });
      }
    }
    return true;
  }

  const unit = new THREE.Vector3();
  const up = new THREE.Vector3(0, 1, 0);
  const q1 = new THREE.Quaternion();
  const q2 = new THREE.Quaternion();
  const q3 = new THREE.Quaternion();

  // Settling a slow cube: off the step if it is perched on too steep a one, else turned flat on its nearest face and laid
  // into the heap.
  function settle(i: number) {
    const o = i * 3;
    const s = size[i];
    const h = s / 2;
    const x = pos[o];
    const z = pos[o + 2];
    const here = ground(x, z, h * 0.6);
    if (slides[i] < 14) {
      let low = here;
      let dx = 0;
      let dz = 0;
      for (const [ax, az] of [
        [1, 0],
        [-1, 0],
        [0, 1],
        [0, -1]
      ]) {
        const g = ground(x + ax * s * 1.1, z + az * s * 1.1, h * 0.6);
        if (g < low) {
          low = g;
          dx = ax;
          dz = az;
        }
      }
      if (here - low > s * 0.55) {
        slides[i]++;
        vel[o] = dx * (0.9 + Math.random() * 0.6) + (Math.random() - 0.5) * 0.3;
        vel[o + 1] = 0.6;
        vel[o + 2] = dz * (0.9 + Math.random() * 0.6) + (Math.random() - 0.5) * 0.3;
        spin[o] = dz * 8;
        spin[o + 2] = -dx * 8;
        still[i] = 0;
        return false;
      }
    }
    q1.set(quat[i * 4], quat[i * 4 + 1], quat[i * 4 + 2], quat[i * 4 + 3]);
    let best = 0;
    let bestUp = -1;
    for (let a = 0; a < 3; a++) {
      unit.set(a === 0 ? 1 : 0, a === 1 ? 1 : 0, a === 2 ? 1 : 0).applyQuaternion(q1);
      if (Math.abs(unit.y) > bestUp) {
        bestUp = Math.abs(unit.y);
        best = a;
      }
    }
    unit.set(best === 0 ? 1 : 0, best === 1 ? 1 : 0, best === 2 ? 1 : 0).applyQuaternion(q1);
    if (unit.y < 0) unit.negate();
    q2.setFromUnitVectors(unit, up);
    q1.premultiply(q2).normalize();
    quat.set([q1.x, q1.y, q1.z, q1.w], i * 4);
    const top = ground(x, z, h * 0.85);
    pos[o + 1] = top + h;
    raise(x, z, h * 0.9, top + s);
    fieldChanged = true;
    state[i] = REST;
    write(i, s);
    return true;
  }

  // Pushed out of a box it has got into, on the shallowest side, losing most of its speed that way.
  function boxOut(o: number, b: number, r: number, t: number) {
    const dTop = boxes[b + 3] + r - pos[o + 1];
    const dFront = boxes[b + 5] + r - pos[o + 2];
    const dLeft = pos[o] - (boxes[b] - r);
    const dRight = boxes[b + 1] + r - pos[o];
    const dBottom = pos[o + 1] - (boxes[b + 2] - r);
    const least = Math.min(dTop, dFront, dLeft, dRight, dBottom);
    if (least <= 0) return 0;
    let speed = 0;
    if (least === dTop) {
      pos[o + 1] += dTop;
      speed = -vel[o + 1];
      if (vel[o + 1] < 0) vel[o + 1] *= -0.3;
      // Off the ledge rather than resting on it.
      vel[o + 2] += 12 * t;
    } else if (least === dFront) {
      pos[o + 2] += dFront;
      speed = -vel[o + 2];
      if (vel[o + 2] < 0) vel[o + 2] *= -0.3;
    } else if (least === dLeft) {
      pos[o] -= dLeft;
      speed = vel[o];
      if (vel[o] > 0) vel[o] *= -0.3;
    } else if (least === dRight) {
      pos[o] += dRight;
      speed = -vel[o];
      if (vel[o] < 0) vel[o] *= -0.3;
    } else {
      pos[o + 1] -= dBottom;
      if (vel[o + 1] > 0) vel[o + 1] *= -0.3;
    }
    return speed;
  }

  // One step of a loose cube's motion.
  function step(i: number, dt: number) {
    const o = i * 3;
    const q = i * 4;
    const s = size[i];
    const h = s / 2;
    vel[o + 1] -= GRAVITY * dt;
    const drag = 1 - 0.04 * dt;
    vel[o] *= drag;
    vel[o + 2] *= drag;
    const sd = 1 - 0.25 * dt;
    spin[o] *= sd;
    spin[o + 1] *= sd;
    spin[o + 2] *= sd;
    pos[o] += vel[o] * dt;
    pos[o + 1] += vel[o + 1] * dt;
    pos[o + 2] += vel[o + 2] * dt;
    // The turn, carried on by the spin.
    const wx = spin[o];
    const wy = spin[o + 1];
    const wz = spin[o + 2];
    let x = quat[q];
    let y = quat[q + 1];
    let z = quat[q + 2];
    let w = quat[q + 3];
    const hd = dt * 0.5;
    const nx = x + hd * (wx * w + wy * z - wz * y);
    const ny = y + hd * (wy * w + wz * x - wx * z);
    const nz = z + hd * (wz * w + wx * y - wy * x);
    const nw = w - hd * (wx * x + wy * y + wz * z);
    const len = Math.sqrt(nx * nx + ny * ny + nz * nz + nw * nw);
    x = nx / len;
    y = ny / len;
    z = nz / len;
    w = nw / len;
    quat[q] = x;
    quat[q + 1] = y;
    quat[q + 2] = z;
    quat[q + 3] = w;

    // The tiles still up, and the slab behind them (the cube taken as a ball for these).
    const r = h * 1.1;
    if (blocking && pos[o + 2] < 0.5 + r) {
      const near = pos[o] > around[0] - r && pos[o + 1] > around[1] - r && pos[o + 2] > around[2] - r && pos[o] < around[3] + r && pos[o + 1] < around[4] + r && pos[o + 2] < around[5] + r;
      for (let k = 0; near && k < standingCount; k++) {
        const t = standing[k];
        const b = t * 6;
        if (pos[o] < boxes[b] - r || pos[o] > boxes[b + 1] + r || pos[o + 1] < boxes[b + 2] - r || pos[o + 1] > boxes[b + 3] + r || pos[o + 2] > boxes[b + 5] + r || pos[o + 2] < boxes[b + 4] - r) continue;
        const speed = boxOut(o, b, r, dt);
        if (speed > 0.3) {
          const mass = (s / 0.0625) ** 3;
          hits[t] += speed * mass;
          shake[t] = Math.min(1, Math.max(shake[t], (hits[t] / toughness[t]) * 0.8));
          if (hits[t] > toughness[t]) pending.push({ at: clock + 0.02, piece: t, point: null });
          if (speed > 1 && impacts.length < 24) impacts.push({ speed, size: s, x: pos[o] - centreX });
        }
        break;
      }
      if (whole[v.slab] && pos[o + 2] < slabFront + r && Math.abs(pos[o] - slabRect[2]) < slabRect[0] && Math.abs(pos[o + 1] - slabRect[3]) < slabRect[1]) {
        pos[o + 2] = slabFront + r;
        if (vel[o + 2] < 0) vel[o + 2] *= -0.3;
      }
    }

    // The floor, or the heap on it, at the lowest corner.
    const ax = 2 * (x * y + w * z);
    const ay = 1 - 2 * (x * x + z * z);
    const az = 2 * (y * z - w * x);
    const lowest = pos[o + 1] - h * (Math.abs(ax) + Math.abs(ay) + Math.abs(az));
    const g = ground(pos[o], pos[o + 2], h * 0.7);
    let touching = false;
    if (lowest < g) {
      touching = true;
      pos[o + 1] += g - lowest;
      // The corner, from the centre: the sum of each axis taken the way that points down.
      const sx = ax > 0 ? -h : h;
      const sy = ay > 0 ? -h : h;
      const sz = az > 0 ? -h : h;
      const rx = sx * (1 - 2 * (y * y + z * z)) + sy * 2 * (x * y - w * z) + sz * 2 * (x * z + w * y);
      const rz = sx * 2 * (x * z - w * y) + sy * 2 * (y * z + w * x) + sz * (1 - 2 * (x * x + y * y));
      const ry2 = sx * ax + sy * ay + sz * az;
      // The corner's velocity: the body's plus the spin's about the centre.
      let cvx = vel[o] + (spin[o + 1] * rz - spin[o + 2] * ry2);
      const cvy = vel[o + 1] + (spin[o + 2] * rx - spin[o] * rz);
      let cvz = vel[o + 2] + (spin[o] * ry2 - spin[o + 1] * rx);
      if (cvy < 0) {
        const invI = 6 / (s * s);
        const e = cvy < -2 ? 0.32 : 0.05;
        const j = (-(1 + e) * cvy) / (1 + invI * (rx * rx + rz * rz));
        vel[o + 1] += j;
        spin[o] += invI * -rz * j;
        spin[o + 2] += invI * rx * j;
        if (-cvy > 1.1 && impacts.length < 24) impacts.push({ speed: -cvy, size: s, x: pos[o] - centreX });
        // Friction across the floor at the corner, no more than the push allows.
        cvx = vel[o] + (spin[o + 1] * rz - spin[o + 2] * ry2);
        cvz = vel[o + 2] + (spin[o] * ry2 - spin[o + 1] * rx);
        const vt = Math.sqrt(cvx * cvx + cvz * cvz);
        if (vt > 1e-5) {
          const tx = cvx / vt;
          const tz = cvz / vt;
          // r × t, with t flat: (ry tz, rz tx − rx tz, −ry tx).
          const cx = ry2 * tz;
          const cy = rz * tx - rx * tz;
          const cz = -ry2 * tx;
          const jt = Math.min(vt / (1 + invI * (cx * cx + cy * cy + cz * cz)), 0.55 * j);
          vel[o] -= jt * tx;
          vel[o + 2] -= jt * tz;
          spin[o] -= invI * cx * jt;
          spin[o + 1] -= invI * cy * jt;
          spin[o + 2] -= invI * cz * jt;
        }
      }
      const roll = 1 - 1.8 * dt;
      spin[o] *= roll;
      spin[o + 1] *= roll;
      spin[o + 2] *= roll;
    }
    age[i] += dt;
    const sp = vel[o] * vel[o] + vel[o + 1] * vel[o + 1] + vel[o + 2] * vel[o + 2];
    const sw = wx * wx + wy * wy + wz * wz;
    // Laid to rest as soon as it has all but stopped (a cube rocking on an edge is turned flat when it is), so that the heap
    // quickly costs nothing; at the latest a few seconds after it let go.
    if (touching && sp < 0.3 && sw < 9) still[i] += dt;
    else still[i] = 0;
    if ((touching && (still[i] > 0.15 || age[i] > 3)) || pos[o + 1] < floorY - 2) return settle(i);
    return false;
  }

  // Into flight: from wherever it is to `target`, turned to `turn`, over `seconds`, starting `delay` from now.
  function fly(i: number, target: THREE.Vector3, turn: THREE.Quaternion, s: number, delay: number, seconds: number, end: number) {
    const o = i * 3;
    from.set([pos[o], pos[o + 1], pos[o + 2]], o);
    fromQ.set(quat.subarray(i * 4, i * 4 + 4), i * 4);
    to.set([target.x, target.y, target.z], o);
    toQ.set([turn.x, turn.y, turn.z, turn.w], i * 4);
    fromS[i] = scale[i] || size[i];
    toS[i] = s;
    start[i] = clock + delay;
    length[i] = seconds;
    lift[i] = 0.8 + Math.random() * 1.4;
    unit.set(Math.random() - 0.5, Math.random() - 0.5, Math.random() - 0.5).normalize();
    twist.set([unit.x, unit.y, unit.z, (Math.random() < 0.5 ? -1 : 1) * Math.PI * (1 + Math.floor(Math.random() * 2))], i * 4);
    ending[i] = end;
    state[i] = FLYING;
    wake(i);
  }

  function flight(i: number) {
    const o = i * 3;
    const t = (clock - start[i]) / length[i];
    if (t < 0) return false;
    const u = Math.min(1, t);
    // Eased in and out, a hop up off the heap first and swinging round to come in from the front.
    const e = u < 0.5 ? 4 * u * u * u : 1 - (-2 * u + 2) ** 3 / 2;
    const k = 1 - e;
    const ax = from[o];
    const ay = from[o + 1];
    const az = from[o + 2];
    const bx = to[o];
    const by = to[o + 1];
    const bz = to[o + 2];
    const c1y = ay + lift[i] * 1.4;
    const c2z = bz + 1.4;
    pos[o] = k * k * k * ax + 3 * k * k * e * ax + 3 * k * e * e * bx + e * e * e * bx;
    pos[o + 1] = k * k * k * ay + 3 * k * k * e * c1y + 3 * k * e * e * by + e * e * e * by;
    pos[o + 2] = k * k * k * az + 3 * k * k * e * az + 3 * k * e * e * c2z + e * e * e * bz;
    q1.set(fromQ[i * 4], fromQ[i * 4 + 1], fromQ[i * 4 + 2], fromQ[i * 4 + 3]);
    q2.set(toQ[i * 4], toQ[i * 4 + 1], toQ[i * 4 + 2], toQ[i * 4 + 3]);
    q1.slerp(q2, e);
    unit.set(twist[i * 4], twist[i * 4 + 1], twist[i * 4 + 2]);
    q3.setFromAxisAngle(unit, twist[i * 4 + 3] * k);
    q1.premultiply(q3);
    quat.set([q1.x, q1.y, q1.z, q1.w], i * 4);
    scale[i] = fromS[i] + (toS[i] - fromS[i]) * e;
    if (u >= 1) {
      pos.set(to.subarray(o, o + 3), o);
      quat.set(toQ.subarray(i * 4, i * 4 + 4), i * 4);
      scale[i] = toS[i];
      return true;
    }
    return false;
  }

  // Every piece let go in a falling order: the tiles over a couple of seconds from the top row down, then the slab and
  // its frame, then the title and the badges.
  let allDownAt = -1;
  let dropping = false;
  function dropAll() {
    if (stage !== "standing" || dropping) return;
    dropping = true;
    // A wave of breaking that runs out and down from the top of the month, unhurried, the days going nearly one by one.
    const xs = tiles.map((p) => frames[p].elements[12]);
    const ys = tiles.map((p) => frames[p].elements[13]);
    const top = Math.max(...ys);
    const middle = (Math.min(...xs) + Math.max(...xs)) / 2;
    tiles.forEach((p, k) => {
      if (!whole[p]) return;
      if (!seen(p)) return vanish(p);
      const far = Math.hypot((xs[k] - middle) * 0.7, top - ys[k]);
      pending.push({ at: clock + 0.3 + Math.pow(far, 0.9) * 0.8 + Math.random() * 0.45, piece: p, point: null });
    });
  }

  // A piece out of view, gone at once and unseen: no cubes let loose, nothing drawn, and back at once when it all comes
  // back. `seen` says whether a piece is in view now (the caller's, from the camera).
  const vanished = new Uint8Array(P);
  let seen: (p: number) => boolean = () => true;
  function vanish(p: number) {
    if (!whole[p] || stage !== "standing") return false;
    whole[p] = false;
    vanished[p] = 1;
    shake[p] = 0;
    return true;
  }
  // Each piece's own box, in its frame, for the caller to test against the view.
  const pieceBox = v.pieces.map((piece) => {
    const box = new THREE.Box3();
    for (let i = piece.start; i < piece.start + piece.count; i++) box.expandByPoint(at.fromArray(v.local, i * 3));
    return box;
  });
  // The cubes free to make the message: how many of the posters' faces, and in all.
  function available() {
    let faces = 0;
    let total = 0;
    for (let i = 0; i < N; i++)
      if (state[i] === REST || state[i] === LOOSE) {
        total++;
        if (v.kind[i] === FACE_CUBE) faces++;
      }
    return { faces, total };
  }

  // One piece struck sets off the whole month, like the first domino: it breaks at once, from where it was struck, and
  // the breaking spreads out from it tile by tile, each shivering before it goes, a few seconds from the first to the last;
  // then, the days all down, the slab, the title and the badges as ever. Once it is running, nothing starts it again.
  function spreadFrom(p: number, point: THREE.Vector3 | null) {
    if (stage !== "standing" || dropping || !whole[p]) return false;
    dropping = true;
    const e = frames[p].elements;
    const x = point ? point.x : e[12];
    const y = point ? point.y : e[13];
    breakPiece(p, point);
    tiles.forEach((q) => {
      if (!whole[q]) return;
      // Out of view (a phone sees a few days of the month): gone at once, unseen, so the breaking spreads only through
      // what can be seen and is over as soon there as on a screen that shows it all.
      if (!seen(q)) return vanish(q);
      const f = frames[q].elements;
      // How many tiles away, the grid's rows a little further apart than its columns.
      const far = Math.hypot((f[12] - x) / 1.14, (f[13] - y) / 1.39);
      pending.push({ at: clock + 0.6 + Math.pow(far, 0.85) * 0.95 + Math.random() * 0.45, piece: q, point: null });
    });
    return true;
  }

  // The thank-you: the cubes lying in the heap lifted a wave at a time, left to right, into its letters; the poster cubes
  // into the front layer in the month's own order, day 1 at the start of the message and day 30 at its end.
  let stage: Stage = "standing";
  let speltAt = 0;
  // Told once, as the message is finished, for its chord.
  let spelt = false;
  let calm = 0;
  let placed = 0;
  let toPlace = 0;
  let spanX = [0, 1];
  const identity = new THREE.Quaternion();
  function spell(slots: Slot[]) {
    stage = "letters";
    const take = (want: (i: number) => boolean, key: (i: number) => number) => {
      const list: number[] = [];
      for (let i = 0; i < N; i++) if ((state[i] === REST || state[i] === LOOSE) && want(i)) list.push(i);
      const keys = new Float32Array(N);
      list.forEach((i) => (keys[i] = key(i)));
      return list.sort((a, b) => keys[a] - keys[b]);
    };
    const front = slots.filter((s) => !s.small && s.layer === 0).sort((a, b) => a.x - b.x + (a.y - b.y) * 0.02);
    const back = slots.filter((s) => !s.small && s.layer > 0).sort((a, b) => a.x - b.x);
    const small = slots.filter((s) => s.small).sort((a, b) => a.x - b.x);
    const faces = take((i) => v.kind[i] === FACE_CUBE, (i) => v.day[i] + Math.random() * 0.999);
    const ceramic = take((i) => v.kind[i] === CERAMIC_CUBE, (i) => pos[i * 3] + (Math.random() - 0.5) * 2);
    // The slab, its frame, the title and the badges make the letters' backing, and the ceramic the rest of it: so that the
    // heap left under the message is low, the tiles' own.
    const rest = take((i) => v.kind[i] !== FACE_CUBE && v.kind[i] !== CERAMIC_CUBE, (i) => pos[i * 3] + (Math.random() - 0.5) * 2);
    spanX = front.length ? [front[0].x, front[front.length - 1].x] : [0, 1];
    const wave = (x: number) => Math.floor(((x - spanX[0]) / (spanX[1] - spanX[0] + 1e-6)) * 10);
    placed = 0;
    toPlace = 0;
    placedList.length = 0;
    const assign = (group: Slot[], cubes: number[], delay: number, seconds: number) => {
      const n = Math.min(group.length, cubes.length);
      for (let k = 0; k < n; k++) {
        const i = cubes[Math.floor((k * cubes.length) / n)];
        const s = group[Math.floor((k * group.length) / n)];
        fly(i, at.set(s.x, s.y, s.z), identity, s.s * 0.94, delay + wave(s.x) * 0.38 + Math.random() * 0.3, seconds + Math.random() * 0.5, PLACED);
        toPlace++;
      }
    };
    // The small line from the ceramic, the front from the poster cubes, the backing from the slab's and the rest. Where
    // there are too few of a kind (on a phone only the days in view come down), the others make up the difference.
    let others = rest.slice();
    let left = ceramic.slice(small.length);
    const smallCubes = ceramic.slice(0, small.length);
    if (smallCubes.length < small.length) smallCubes.push(...others.splice(0, small.length - smallCubes.length));
    const short = Math.max(0, front.length - faces.length);
    const frontCubes = short ? faces.concat(left.splice(0, short)) : faces;
    if (frontCubes.length < front.length) frontCubes.push(...others.splice(0, front.length - frontCubes.length));
    others = others.concat(left.slice(0, Math.max(0, back.length - others.length)));
    left = [];
    assign(front, frontCubes, 0.15, 1.3);
    assign(back, others.sort((a, b) => pos[a * 3] - pos[b * 3]), 0, 1.3);
    assign(small, smallCubes, 10 * 0.38 + 0.4, 1.4);
    reheap();
  }

  // Everything back into the calendar: the slab first, then the tiles, then the title and badges, each piece drawn by the
  // calendar again once all its cubes are home, wherever the calendar has it by then.
  // The finished message, clicked: it comes apart the way the calendar did, from where it was struck outward, each cube
  // flaring as it lets go, tumbling down onto the heap.
  function collapse(point: THREE.Vector3) {
    if (stage !== "spelt") return false;
    stage = "fallen";
    for (const i of placedList) {
      if (state[i] !== PLACED) continue;
      const o = i * 3;
      const dx = pos[o] - point.x;
      const dy = pos[o + 1] - point.y;
      const d = Math.hypot(dx, dy) + 0.05;
      const f = 2.6 * Math.exp(-(d * d) / 1.2) + 0.4;
      vel.set([(dx / d) * f + (Math.random() - 0.5) * 0.6, (dy / d) * f * 0.6 + Math.random() * 0.8, 0.4 + f * 0.9 + Math.random() * 0.8], o);
      spin.set([(Math.random() - 0.5) * 12, (Math.random() - 0.5) * 12, (Math.random() - 0.5) * 12], o);
      size[i] = scale[i];
      state[i] = HELD;
      age[i] = -d * 0.11 - Math.random() * 0.06;
      heat[i] = Math.max(heat[i], 0.9 - Math.min(0.5, d * 0.08));
      warmUp(i);
      still[i] = 0;
      slides[i] = 0;
      lean[i] = 0;
      write(i, size[i]);
      wake(i);
    }
    placedList.length = 0;
    mesh.instanceMatrix.needsUpdate = true;
    return true;
  }

  // Put back at once, as built: every piece whole, every cube home and hidden, nothing pending, glowing or heaped.
  function reset() {
    whole.fill(true);
    vanished.fill(0);
    hits.fill(0);
    shake.fill(0);
    homing.fill(0);
    pending.length = 0;
    state.fill(HOME);
    scale.fill(0);
    heat.fill(0);
    lean.fill(0);
    pop.fill(0);
    inList.fill(0);
    activeCount = 0;
    inHot.fill(0);
    hotCount = 0;
    wasHot = false;
    heatChanged = true;
    placedList.length = 0;
    stage = "standing";
    dropping = false;
    allDownAt = -1;
    calm = 0;
    broken.length = 0;
    heights.fill(floorY);
    fieldChanged = true;
    matrix.fill(0);
    mesh.instanceMatrix.needsUpdate = true;
    slotHeat.fill(0);
    freeSlots();
  }

  // Where the message stands, as a box in the calendar's frame, for a click to find it.
  function letterBox() {
    if (stage !== "spelt" || !placedList.length) return null;
    let x0 = Infinity;
    let x1 = -Infinity;
    let y0 = Infinity;
    let y1 = -Infinity;
    let z = 0;
    for (const i of placedList) {
      const o = i * 3;
      x0 = Math.min(x0, pos[o]);
      x1 = Math.max(x1, pos[o]);
      y0 = Math.min(y0, pos[o + 1]);
      y1 = Math.max(y1, pos[o + 1]);
      z = Math.max(z, pos[o + 2]);
    }
    return { x0, x1, y0, y1, z };
  }

  function gather() {
    if (stage === "standing" && whole.every((w) => w)) return;
    stage = "returning";
    pending.length = 0;
    dropping = false;
    homing.fill(0);
    // What went unseen is simply there again.
    v.pieces.forEach((_, p) => {
      if (!vanished[p]) return;
      vanished[p] = 0;
      whole[p] = true;
    });
    if (whole.every((w) => w)) {
      stage = "standing";
      allDownAt = -1;
      freeSlots();
      return;
    }
    v.pieces.forEach((piece, p) => {
      if (whole[p]) return;
      const kind = piece.kind;
      const base = kind === "slab" ? 0 : kind === "tile" ? 0.6 + Math.random() * 1.6 : 2.4;
      frames[p].decompose(piecePos, pieceQuat, pieceScale);
      for (let i = piece.start; i < piece.start + piece.count; i++) {
        homing[p]++;
        at.fromArray(v.local, i * 3).applyMatrix4(frames[p]);
        fly(i, at, pieceQuat, v.size[i] * pieceScale.x, base + Math.random() * 0.5, 1.2 + Math.random() * 0.5, HOME);
      }
    });
    heights.fill(floorY);
    fieldChanged = true;
  }

  function arrive(i: number) {
    if (ending[i] === PLACED) {
      state[i] = PLACED;
      pop[i] = 1;
      heat[i] = Math.max(heat[i], 0.8);
      warmUp(i);
      placed++;
      placedList.push(i);
      snaps.push(placed / Math.max(1, toPlace));
      if (placed >= toPlace) {
        stage = "spelt";
        speltAt = clock;
        spelt = true;
      }
      return;
    }
    // Home: hidden again, and its piece drawn by the calendar once the last one is in.
    state[i] = HOME;
    scale[i] = 0;
    write(i, 0);
    const p = v.piece[i];
    if (--homing[p] <= 0) {
      whole[p] = true;
      hits[p] = 0;
      shake[p] = 0;
      snaps.push(0.5);
      if (whole.every((w) => w)) {
        stage = "standing";
        allDownAt = -1;
        dropping = false;
        placedList.length = 0;
        freeSlots();
      }
    }
  }

  function update(dt: number, slots: () => Slot[], time: number) {
    dt = Math.min(dt, 1 / 30);
    clock += dt;
    impacts.length = 0;
    snaps.length = 0;
    // Standing whole with nothing moving or glowing: nothing to do.
    if (stage === "standing" && !dropping && !activeCount && !pending.length && !hotCount && whole.every((w) => w)) {
      for (const p of tiles) shake[p] = 0;
      return { impacts, snaps, stage, changed: false, glowing: false, finished: false };
    }
    measure();
    blocking = whole[v.slab] || tiles.some((p) => whole[p]);

    // Breaks that are due (a tile about to go trembling first), then the slab, the title and the badges once every tile
    // is down.
    for (let k = pending.length - 1; k >= 0; k--) {
      const soon = pending[k].at - clock;
      if (soon > 0 && soon < 0.4) shake[pending[k].piece] = Math.max(shake[pending[k].piece], 0.25 + (0.4 - soon) * 1.6);
      if (pending[k].at > clock) continue;
      const { piece, point } = pending[k];
      pending.splice(k, 1);
      if (seen(piece)) breakPiece(piece, point);
      else vanish(piece);
    }
    if (stage === "standing" && allDownAt < 0 && tiles.every((p) => !whole[p])) allDownAt = clock;
    if (stage === "standing" && allDownAt >= 0) {
      if (clock > allDownAt + 0.6) (seen(v.slab) ? breakPiece : vanish)(v.slab, null);
      if (clock > allDownAt + 1.2) v.pieces.forEach((piece, p) => (piece.kind === "title" || piece.kind === "badge") && (seen(p) ? breakPiece : vanish)(p, null));
    }

    // Loose cubes stepped, flights on their curves.
    const half = dt / 2;
    const twice = dt > 1 / 45;
    const moving = activeCount > 0;
    let n = 0;
    let loose = 0;
    for (let a = 0; a < activeCount; a++) {
      const i = active[a];
      let keep = true;
      const st = state[i];
      if (st === HELD) {
        age[i] += dt;
        if (age[i] >= 0) state[i] = LOOSE;
        loose++;
      } else if (st === LOOSE) {
        loose++;
        // Two half steps near anything it can hit (the floor, the heap, a tile still up) when the frames are long; one
        // whole one in open air, or at sixty frames a second.
        const o = i * 3;
        const open = pos[o + 1] - floorY > 1.2 && (!blocking || pos[o + 2] > 0.7);
        if (open || !twice ? step(i, dt) : step(i, half) || step(i, half)) keep = false;
        else write(i, size[i]);
      } else if (st === FLYING) {
        loose++;
        if (flight(i)) {
          arrive(i);
          keep = state[i] === PLACED;
        }
        if (state[i] !== HOME) write(i, scale[i]);
      } else if (st === PLACED) {
        // The click into place: a quick swell and back.
        pop[i] = Math.max(0, pop[i] - dt * 7);
        if (pop[i] <= 0) keep = false;
      } else keep = false;
      if (keep) active[n++] = i;
      else inList[i] = 0;
    }
    activeCount = n;

    // The pointer among the cubes: those lying near its ray are batted away and tumble, as fast as it moves.
    if (poking.on && poking.strength > 0.02 && stage !== "returning") {
      let woke = false;
      for (let i = 0; i < N; i++) {
        const st = state[i];
        if (st !== REST && st !== LOOSE) continue;
        const o = i * 3;
        const wx = pos[o] - poking.o.x;
        const wy = pos[o + 1] - poking.o.y;
        const wz = pos[o + 2] - poking.o.z;
        const t = wx * poking.d.x + wy * poking.d.y + wz * poking.d.z;
        const px = wx - t * poking.d.x;
        const py = wy - t * poking.d.y;
        const pz = wz - t * poking.d.z;
        const d = Math.sqrt(px * px + py * py + pz * pz);
        if (d > REACH) continue;
        const f = poking.strength * (1 - d / REACH) * (3 + Math.random() * 2);
        vel[o] += (px / (d + 1e-4)) * f + poking.v.x * f * 0.6;
        vel[o + 1] += Math.abs(py / (d + 1e-4)) * f * 0.5 + f * 0.9;
        vel[o + 2] += (pz / (d + 1e-4)) * f + poking.v.z * f * 0.6;
        spin[o] += (Math.random() - 0.5) * 18 * poking.strength;
        spin[o + 1] += (Math.random() - 0.5) * 18 * poking.strength;
        spin[o + 2] += (Math.random() - 0.5) * 18 * poking.strength;
        if (st === REST) woke = true;
        state[i] = LOOSE;
        heat[i] = Math.max(heat[i], 0.25 * poking.strength);
        warmUp(i);
        still[i] = 0;
        slides[i] = 0;
        age[i] = 0;
        wake(i);
      }
      if (woke) reheapDue = true;
    }
    if (reheapDue && clock - reheapAt > 0.25) {
      reheapDue = false;
      reheapAt = clock;
      reheap();
    }

    // The message, once in place, breathing: a slow swell running along it, each cube a little forward as it passes; a
    // light running along it from time to time, the first time as it is finished; and leaning out toward the pointer.
    if (placedList.length) {
      const w = spanX[1] - spanX[0] + 1e-6;
      const since = stage === "spelt" ? clock - speltAt : -1;
      const cycle = since < 0 ? -1 : since % 7;
      const sweep = spanX[0] - 1 + cycle * (w + 2) * 0.7;
      const bright = since < 7 ? 1.3 : 0.8;
      const k = 1 - Math.exp(-dt * 10);
      const reach = w * 0.075;
      const reach2 = reach * reach;
      for (const i of placedList) {
        if (state[i] !== PLACED) continue;
        const o = i * 3;
        const x = pos[o];
        const swell = Math.sin(time * 1.3 - ((x - spanX[0]) / w) * 7 + pos[o + 1] * 0.8) * w * 0.0025;
        if (cycle >= 0 && cycle < 2.2) {
          const g = (x + pos[o + 1] * 0.35 - sweep) / (w * 0.06);
          if (g > -3 && g < 3) {
            heat[i] = Math.max(heat[i], Math.exp(-g * g) * bright);
            warmUp(i);
          }
        }
        // Under the pointer the letters part round it and swell toward the eye, warming, in a patch a few letters wide.
        const wx = x - poking.o.x;
        const wy = pos[o + 1] - poking.o.y;
        const wz = pos[o + 2] - poking.o.z;
        const t = wx * poking.d.x + wy * poking.d.y + wz * poking.d.z;
        const px = wx - t * poking.d.x;
        const py = wy - t * poking.d.y;
        const pz = wz - t * poking.d.z;
        const d2 = px * px + py * py + pz * pz;
        const want = poking.on && d2 < reach2 * 6 ? Math.exp(-d2 / reach2) : 0;
        lean[i] += (want - lean[i]) * k;
        if (lean[i] < 0.002) {
          write(i, scale[i] * (1 + 0.22 * Math.sin(pop[i] * Math.PI)), 0, 0, swell);
          continue;
        }
        const d = Math.sqrt(d2) + 1e-4;
        const apart = lean[i] * reach * 0.32;
        const out = lean[i] * reach * 0.6;
        if (lean[i] > 0.05) {
          heat[i] = Math.max(heat[i], lean[i] * 0.85);
          warmUp(i);
        }
        write(i, scale[i] * (1 + 0.22 * Math.sin(pop[i] * Math.PI) + lean[i] * 0.35), (px / d) * apart - poking.d.x * out, (py / d) * apart - poking.d.y * out, swell + (pz / d) * apart - poking.d.z * out);
      }
    }
    if (moving || placedList.length) mesh.instanceMatrix.needsUpdate = true;

    // The glow cooling: only the cubes that are warm, kept in a list as they warm, so a cold heap costs nothing here.
    const cool = Math.exp(-dt * 1.7);
    let kept = 0;
    for (let k = 0; k < hotCount; k++) {
      const i = hotList[k];
      heat[i] = heat[i] < 0.004 ? 0 : heat[i] * cool;
      if (slotOf[i] >= 0) slotHeat[slotOf[i]] = heat[i];
      if (heat[i] > 0) hotList[kept++] = i;
      else inHot[i] = 0;
    }
    const hot = kept > 0;
    hotCount = kept;
    if (hot || wasHot) heatChanged = true;
    wasHot = hot;
    for (const p of tiles) shake[p] = whole[p] ? shake[p] * Math.exp(-dt * 3) : 0;

    // Once all is down and still, the letters.
    if (stage === "standing" && whole.every((w) => !w)) {
      calm = loose === 0 ? calm + dt : 0;
      if (calm > 0.4 || (allDownAt >= 0 && clock > allDownAt + 6)) spell(slots());
    }
    const changed = fieldChanged;
    fieldChanged = false;
    const glowing = heatChanged;
    heatChanged = false;
    const finished = spelt;
    spelt = false;
    return { impacts, snaps, stage, changed, glowing, finished };
  }

  return {
    update,
    breakPiece,
    dropAll,
    spreadFrom,
    gather,
    collapse,
    letterBox,
    reset,
    vanish,
    pieceBox,
    available,
    set seen(test: (p: number) => boolean) {
      seen = test;
    },
    leanMost: () => lean.reduce((a, b) => Math.max(a, b), 0),
    // The light along the message run again from its start, for testing.
    replay: () => {
      if (stage === "spelt") speltAt = clock;
    },
    broken,
    heat,
    slotColour,
    slotHeat,
    get used() {
      return used;
    },
    // Whether new slots have been given colours since the caller last asked.
    takeColours: () => {
      const changed = coloursChanged;
      coloursChanged = false;
      return changed;
    },
    poking,
    heights,
    field: { x0, z0, cell: CELL, nx: FIELD.nx, nz: FIELD.nz },
    slabHalf,
    isWhole: (p: number) => whole[p],
    shakeOf: (p: number) => shake[p],
    get stage() {
      return stage;
    },
    get started() {
      return dropping || whole.some((w) => !w);
    },
    get clock() {
      return clock;
    }
  };
}
export type Pile = ReturnType<typeof makePile>;
