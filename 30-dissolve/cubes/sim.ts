import * as THREE from "three/webgpu";
import { TILE } from "../calendar/build";
import { CALENDAR_EDGES, CERAMIC_CUBE, FACE_CUBE, type Slot, type Voxels } from "./voxels";

// The cubes' own physics, small and made for this: each cube a rigid body of its own (a cube's inertia is the same about
// every axis, so its spin needs no tensor) falling under gravity, spinning, and meeting the floor at its lowest corner
// with an impulse there, so it bounces, skids and tumbles over as a real one does. They do not meet each other in the air;
// on the floor each one that comes to rest raises a height field under it, which the next lands on, and one perched on a
// step too steep slides off it first, so they heap. The tiles still up and the plate behind are solid to them, and a
// tile hit hard enough comes loose. Flights (up into the letters, back into the calendar) are scripted on curves.

export const FLOOR = -3.75;
const GRAVITY = 16;
const FIELD = { x0: -16, z0: -8, cell: 0.0625, nx: 512, nz: 320 };

// What a cube is doing.
const HOME = 0; // in the calendar, drawn by the calendar's own mesh
const LOOSE = 1; // falling, tumbling
const REST = 2; // asleep on the floor
const FLYING = 3; // on a scripted path
const PLACED = 4; // part of a letter
const HELD = 5; // shown in place, about to let go

export type Impact = { speed: number; size: number; x: number };

export function makeSim(v: Voxels, mesh: THREE.InstancedMesh) {
  const N = v.count;
  const pos = new Float32Array(N * 3);
  const vel = new Float32Array(N * 3);
  const quat = new Float32Array(N * 4);
  const spin = new Float32Array(N * 3);
  const scale = new Float32Array(N);
  const state = new Uint8Array(N);
  const still = new Float32Array(N);
  const age = new Float32Array(N);
  const slides = new Uint8Array(N);
  // A flight: from, to, its start and length, a twist it unwinds, the size it ends at, and what it ends as.
  const from = new Float32Array(N * 3);
  const fromQ = new Float32Array(N * 4);
  const to = new Float32Array(N * 3);
  const lift = new Float32Array(N);
  const fromS = new Float32Array(N);
  const toS = new Float32Array(N);
  const start = new Float32Array(N);
  const length = new Float32Array(N);
  const twist = new Float32Array(N * 4);
  const ending = new Uint8Array(N);
  const pop = new Float32Array(N);
  const heights = new Float32Array(FIELD.nx * FIELD.nz).fill(FLOOR);
  const active = new Int32Array(N);
  let activeCount = 0;
  const inList = new Uint8Array(N);
  const wake = (i: number) => {
    if (!inList[i]) {
      inList[i] = 1;
      active[activeCount++] = i;
    }
  };

  // Each part's state: whole (its mesh drawn), broken, or coming back; tiles shake as they are hit.
  const whole = v.parts.map(() => true);
  const hits = v.parts.map(() => 0);
  const toughness = v.parts.map(() => 14 + Math.random() * 30);
  const shake = v.parts.map(() => 0);
  const rest = v.parts.map((p) => p.meshes.map((m) => m.position.clone()));
  const tileParts = v.parts.map((p, i) => (p.tile >= 0 ? i : -1)).filter((i) => i >= 0);
  const plateWhole = () => whole[v.plate];
  const pending: { at: number; part: number; point: THREE.Vector3 | null }[] = [];
  const homing = new Int32Array(v.parts.length);

  const matrix = mesh.instanceMatrix.array as Float32Array;
  let clock = 0;
  const impacts: Impact[] = [];
  const snaps: number[] = [];

  for (let i = 0; i < N; i++) {
    quat[i * 4 + 3] = 1;
    write(i, 0);
  }
  mesh.instanceMatrix.needsUpdate = true;

  // The instance's matrix from its place, turn and size (0 hides it).
  function write(i: number, s: number) {
    const x = quat[i * 4];
    const y = quat[i * 4 + 1];
    const z = quat[i * 4 + 2];
    const w = quat[i * 4 + 3];
    const o = i * 16;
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
    matrix[o + 12] = pos[i * 3];
    matrix[o + 13] = pos[i * 3 + 1];
    matrix[o + 14] = pos[i * 3 + 2];
    matrix[o + 15] = 1;
  }

  // The highest the heap stands anywhere under a square of half-width h.
  function ground(x: number, z: number, h: number) {
    const i0 = Math.max(0, Math.floor((x - h - FIELD.x0) / FIELD.cell));
    const i1 = Math.min(FIELD.nx - 1, Math.floor((x + h - FIELD.x0) / FIELD.cell));
    const j0 = Math.max(0, Math.floor((z - h - FIELD.z0) / FIELD.cell));
    const j1 = Math.min(FIELD.nz - 1, Math.floor((z + h - FIELD.z0) / FIELD.cell));
    let top = FLOOR;
    for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) top = Math.max(top, heights[j * FIELD.nx + i]);
    return top;
  }
  function raise(x: number, z: number, h: number, top: number) {
    const i0 = Math.max(0, Math.floor((x - h - FIELD.x0) / FIELD.cell));
    const i1 = Math.min(FIELD.nx - 1, Math.floor((x + h - FIELD.x0) / FIELD.cell));
    const j0 = Math.max(0, Math.floor((z - h - FIELD.z0) / FIELD.cell));
    const j1 = Math.min(FIELD.nz - 1, Math.floor((z + h - FIELD.z0) / FIELD.cell));
    for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) heights[j * FIELD.nx + i] = Math.max(heights[j * FIELD.nx + i], top);
  }
  // The heap made again from the cubes lying in it, after some have left it.
  function reheap() {
    heights.fill(FLOOR);
    for (let i = 0; i < N; i++) if (state[i] === REST) raise(pos[i * 3], pos[i * 3 + 2], v.size[i] * 0.42, pos[i * 3 + 1] + v.size[i] / 2);
  }

  // Let a part go: its mesh hidden and its cubes shown in its place, let go from the bottom up, pushed away from where it
  // was struck. Its neighbours shaken, and perhaps knocked loose after it.
  function breakPart(p: number, point: THREE.Vector3 | null) {
    if (!whole[p]) return false;
    whole[p] = false;
    const part = v.parts[p];
    part.meshes.forEach((m) => (m.visible = false));
    const tall = v.rise[part.start + part.count - 1] + 1;
    for (let i = part.start; i < part.start + part.count; i++) {
      const o = i * 3;
      pos[o] = v.home[o];
      pos[o + 1] = v.home[o + 1];
      pos[o + 2] = v.home[o + 2];
      quat.set([0, 0, 0, 1], i * 4);
      let vx = (Math.random() - 0.5) * 0.5;
      let vy = Math.random() * 0.4;
      let vz = 0.5 + Math.random() * 1.3;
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
      // The bottom goes first and the rest follow, a crumble rather than the whole block at once.
      age[i] = -(v.rise[i] / tall) * 0.22 - Math.random() * 0.05;
      still[i] = 0;
      slides[i] = 0;
      scale[i] = v.size[i];
      write(i, v.size[i]);
      wake(i);
    }
    mesh.instanceMatrix.needsUpdate = true;
    // Knocked loose: below likeliest, then beside, then above.
    if (part.tile >= 0) {
      const c = part.tile % 8;
      const r = Math.floor(part.tile / 8);
      const near: [number, number, number][] = [
        [c, r + 1, 0.42],
        [c - 1, r, 0.2],
        [c + 1, r, 0.2],
        [c, r - 1, 0.1]
      ];
      for (const [nc, nr, chance] of near) {
        const t = nr * 8 + nc;
        if (nc < 0 || nc > 7 || nr < 0 || t >= tileParts.length) continue;
        const q = tileParts[t];
        if (!whole[q]) continue;
        shake[q] = Math.max(shake[q], 0.6);
        if (Math.random() < chance) pending.push({ at: clock + 0.35 + Math.random() * 0.6, part: q, point: null });
      }
    }
    return true;
  }

  // An intact tile under the cube, if any, by where it is.
  function tileAt(x: number, y: number) {
    const c = Math.round((x - CALENDAR_EDGES.x0 - TILE.w / 2) / CALENDAR_EDGES.step);
    const r = Math.round((-CALENDAR_EDGES.y0 - TILE.h / 2 - y) / CALENDAR_EDGES.stepY);
    if (c < 0 || c > 7 || r < 0 || r > 3) return -1;
    const t = r * 8 + c;
    return t < tileParts.length ? tileParts[t] : -1;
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
    const s = v.size[i];
    const h = s / 2;
    const x = pos[o];
    const z = pos[o + 2];
    const here = ground(x, z, h * 0.6);
    if (slides[i] < 8) {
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
      if (here - low > s * 0.9) {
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
    raise(x, z, h * 0.42, top + s);
    state[i] = REST;
    write(i, s);
    return true;
  }

  // One step of a loose cube's motion.
  function step(i: number, dt: number) {
    const o = i * 3;
    const q = i * 4;
    const s = v.size[i];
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
    const len = Math.hypot(nx, ny, nz, nw);
    x = nx / len;
    y = ny / len;
    z = nz / len;
    w = nw / len;
    quat[q] = x;
    quat[q + 1] = y;
    quat[q + 2] = z;
    quat[q + 3] = w;

    // The tiles still up, and the plate behind them, as solid boxes (the cube taken as a ball for these).
    const r = h * 1.1;
    if (pos[o + 2] < TILE.d + r) {
      const t = tileAt(pos[o], pos[o + 1]);
      if (t >= 0 && whole[t]) {
        const cx = rest[t][0].x;
        const cy = rest[t][0].y;
        const dTop = cy + TILE.h / 2 + r - pos[o + 1];
        const dFront = TILE.d + r - pos[o + 2];
        const dLeft = pos[o] - (cx - TILE.w / 2 - r);
        const dRight = cx + TILE.w / 2 + r - pos[o];
        const dBottom = pos[o + 1] - (cy - TILE.h / 2 - r);
        const least = Math.min(dTop, dFront, dLeft, dRight, dBottom);
        if (least > 0) {
          let speed = 0;
          if (least === dTop) {
            pos[o + 1] += dTop;
            speed = -vel[o + 1];
            if (vel[o + 1] < 0) vel[o + 1] *= -0.3;
            // Off the ledge rather than resting on it.
            vel[o + 2] += 12 * dt;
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
          if (speed > 0.3) {
            const mass = (s / 0.0625) ** 3;
            hits[t] += speed * mass;
            shake[t] = Math.min(1, Math.max(shake[t], (hits[t] / toughness[t]) * 0.8));
            if (hits[t] > toughness[t]) pending.push({ at: clock + 0.02, part: t, point: null });
            if (speed > 1) impacts.push({ speed, size: s, x: pos[o] });
          }
        }
      }
    }
    if (plateWhole() && pos[o + 2] < 0.05 + r && Math.abs(pos[o]) < 5.15 && Math.abs(pos[o + 1]) < 3.2) {
      pos[o + 2] = 0.05 + r;
      if (vel[o + 2] < 0) vel[o + 2] *= -0.3;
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
        if (-cvy > 1.1) impacts.push({ speed: -cvy, size: s, x: pos[o] });
        // Friction across the floor at the corner, no more than the push allows.
        cvx = vel[o] + (spin[o + 1] * rz - spin[o + 2] * ry2);
        cvz = vel[o + 2] + (spin[o] * ry2 - spin[o + 1] * rx);
        const vt = Math.hypot(cvx, cvz);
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
    if (touching && sp < 0.06 && sw < 2) still[i] += dt;
    else still[i] = 0;
    if ((touching && (still[i] > 0.12 || age[i] > 6)) || pos[o + 1] < FLOOR - 2) return settle(i);
    return false;
  }

  // Into flight: from wherever it is to `target`, over `seconds`, starting `delay` from now.
  function fly(i: number, target: [number, number, number], size: number, delay: number, seconds: number, end: number) {
    const o = i * 3;
    if (state[i] === HOME) {
      pos[o] = v.home[o];
      pos[o + 1] = v.home[o + 1];
      pos[o + 2] = v.home[o + 2];
      quat.set([0, 0, 0, 1], i * 4);
    }
    from.set([pos[o], pos[o + 1], pos[o + 2]], o);
    fromQ.set(quat.subarray(i * 4, i * 4 + 4), i * 4);
    to.set(target, o);
    fromS[i] = scale[i] || v.size[i];
    toS[i] = size;
    start[i] = clock + delay;
    length[i] = seconds;
    lift[i] = 1.2 + Math.random() * 1.6;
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
    // Eased in and out, and a hop up off the heap before it swings round to come in from the front.
    const e = u < 0.5 ? 4 * u * u * u : 1 - (-2 * u + 2) ** 3 / 2;
    const k = 1 - e;
    const ax = from[o];
    const ay = from[o + 1];
    const az = from[o + 2];
    const bx = to[o];
    const by = to[o + 1];
    const bz = to[o + 2];
    const c1y = ay + lift[i] * 1.4;
    const c2z = bz + 1.6;
    pos[o] = k * k * k * ax + 3 * k * k * e * ax + 3 * k * e * e * bx + e * e * e * bx;
    pos[o + 1] = k * k * k * ay + 3 * k * k * e * c1y + 3 * k * e * e * by + e * e * e * by;
    pos[o + 2] = k * k * k * az + 3 * k * k * e * az + 3 * k * e * e * c2z + e * e * e * bz;
    q1.set(fromQ[i * 4], fromQ[i * 4 + 1], fromQ[i * 4 + 2], fromQ[i * 4 + 3]);
    q2.identity();
    q1.slerp(q2, e);
    unit.set(twist[i * 4], twist[i * 4 + 1], twist[i * 4 + 2]);
    q3.setFromAxisAngle(unit, twist[i * 4 + 3] * k);
    q1.premultiply(q3);
    quat.set([q1.x, q1.y, q1.z, q1.w], i * 4);
    scale[i] = fromS[i] + (toS[i] - fromS[i]) * e;
    if (u >= 1) {
      pos.set(to.subarray(o, o + 3), o);
      quat.set([0, 0, 0, 1], i * 4);
      scale[i] = toS[i];
      return true;
    }
    return false;
  }

  // Every part's cubes thrown loose, in a falling order: the tiles over a couple of seconds from the top, then the plate,
  // frame and corner, then the title.
  let dropAt = -1;
  let allBrokenAt = -1;
  function dropAll() {
    if (stage !== "standing") return;
    tileParts.forEach((p, k) => {
      if (!whole[p]) return;
      const r = Math.floor(k / 8);
      pending.push({ at: clock + r * 0.45 + Math.random() * 0.5, part: p, point: null });
    });
    dropAt = clock;
  }

  // The thank-you: the cubes lying in the heap lifted a wave at a time, left to right, into its letters.
  let stage: "standing" | "letters" | "spelt" | "returning" = "standing";
  let calm = 0;
  let placed = 0;
  let toPlace = 0;
  function spell(slots: Slot[]) {
    stage = "letters";
    const take = (want: (i: number) => boolean) => {
      const list: number[] = [];
      for (let i = 0; i < N; i++) if ((state[i] === REST || state[i] === LOOSE) && want(i)) list.push(i);
      // Sorted roughly by where they lie, so each flies up more or less over itself.
      const key = new Float32Array(N);
      list.forEach((i) => (key[i] = pos[i * 3] + (Math.random() - 0.5) * 2.2));
      return list.sort((a, b) => key[a] - key[b]);
    };
    const big = slots.filter((s) => !s.small);
    const small = slots.filter((s) => s.small);
    const faces = take((i) => v.kind[i] === FACE_CUBE);
    const ceramic = take((i) => v.kind[i] === CERAMIC_CUBE);
    // The big lines from the poster faces (ceramic too if there are not enough), the small one from the ceramic.
    const spare = ceramic.slice(small.length);
    const bigCubes = faces.length >= big.length ? faces : faces.concat(spare.slice(0, big.length - faces.length)).sort((a, b) => pos[a * 3] - pos[b * 3]);
    const xs = big.length ? [big[0].x, big[big.length - 1].x] : [0, 1];
    const wave = (x: number) => Math.floor(((x - xs[0]) / (xs[1] - xs[0] + 1e-6)) * 9);
    const assign = (group: Slot[], cubes: number[], delay: number, seconds: number) => {
      const n = Math.min(group.length, cubes.length);
      for (let k = 0; k < n; k++) {
        const i = cubes[Math.floor((k * cubes.length) / n)];
        const s = group[Math.floor((k * group.length) / n)];
        const w = wave(s.x);
        fly(i, [s.x, s.y, s.z], s.s, delay + w * 0.42 + Math.random() * 0.35, seconds + Math.random() * 0.5, PLACED);
        toPlace++;
      }
    };
    placed = 0;
    toPlace = 0;
    assign(big, bigCubes, 0, 1.3);
    assign(small, ceramic.slice(0, small.length), 9 * 0.42 + 0.4, 1.4);
    reheap();
  }

  // Everything back into the calendar: the plate and frame first, then the tiles, then the title, each part's mesh put
  // back once all its cubes are home.
  function gather() {
    if (stage === "standing" && whole.every((w) => w)) return;
    stage = "returning";
    pending.length = 0;
    homing.fill(0);
    v.parts.forEach((part, p) => {
      if (whole[p]) return;
      const base = p === v.plate || p === v.frame ? 0 : p === v.title || p === v.subtitle || p === v.corner ? 2.4 : 0.6 + Math.random() * 1.8;
      for (let i = part.start; i < part.start + part.count; i++) {
        const o = i * 3;
        homing[p]++;
        fly(i, [v.home[o], v.home[o + 1], v.home[o + 2]], v.size[i], base + Math.random() * 0.5, 1.2 + Math.random() * 0.5, HOME);
      }
    });
    heights.fill(FLOOR);
  }

  function arrive(i: number) {
    if (ending[i] === PLACED) {
      state[i] = PLACED;
      pop[i] = 1;
      placed++;
      snaps.push(placed / Math.max(1, toPlace));
      if (placed >= toPlace) stage = "spelt";
      return;
    }
    // Home: hidden again, and its part made whole once the last one is in.
    state[i] = HOME;
    write(i, 0);
    inList[i] = 0;
    const p = v.part[i];
    if (--homing[p] <= 0) {
      whole[p] = true;
      hits[p] = 0;
      shake[p] = 0;
      v.parts[p].meshes.forEach((m, k) => {
        m.visible = true;
        m.position.copy(rest[p][k]);
      });
      snaps.push(0.5);
      if (whole.every((w) => w)) {
        stage = "standing";
        dropAt = -1;
        allBrokenAt = -1;
      }
    }
    return true;
  }

  function update(dt: number, slots: () => Slot[]) {
    dt = Math.min(dt, 1 / 30);
    clock += dt;
    impacts.length = 0;
    snaps.length = 0;

    // Breaks that are due, then the plate and title once every tile is down.
    for (let k = pending.length - 1; k >= 0; k--) {
      if (pending[k].at > clock) continue;
      const { part, point } = pending[k];
      pending.splice(k, 1);
      if (stage === "standing") breakPart(part, point);
    }
    if (stage === "standing" && allBrokenAt < 0 && tileParts.every((p) => !whole[p])) allBrokenAt = clock;
    if (stage === "standing" && allBrokenAt >= 0) {
      if (clock > allBrokenAt + 0.7) [v.plate, v.frame, v.corner].forEach((p) => breakPart(p, null));
      if (clock > allBrokenAt + 1.3) [v.title, v.subtitle].forEach((p) => breakPart(p, null));
    }

    // Loose cubes in two steps a frame, flights on their curves.
    const half = dt / 2;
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
        if (step(i, half) || step(i, half)) keep = false;
        else write(i, v.size[i]);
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
        write(i, scale[i] * (1 + 0.22 * Math.sin(pop[i] * Math.PI)));
        if (pop[i] <= 0) keep = false;
      } else keep = false;
      if (keep) active[n++] = i;
      else inList[i] = 0;
    }
    activeCount = n;
    if (moving) mesh.instanceMatrix.needsUpdate = true;

    // The tiles shaking as they are struck, and settling.
    for (const p of tileParts) {
      if (shake[p] <= 0.001 || !whole[p]) continue;
      shake[p] *= Math.exp(-dt * 3);
      const a = shake[p] * 0.02;
      v.parts[p].meshes.forEach((m, k) => {
        m.position.copy(rest[p][k]);
        m.position.x += Math.sin(clock * 71 + p) * a;
        m.position.y += Math.sin(clock * 53 + p * 2) * a * 0.6;
      });
      if (shake[p] <= 0.002) v.parts[p].meshes.forEach((m, k) => m.position.copy(rest[p][k]));
    }

    // Once all is down and still, the letters.
    if (stage === "standing" && whole.every((w) => !w)) {
      calm = loose === 0 ? calm + dt : 0;
      if (calm > 0.8 || (allBrokenAt >= 0 && clock > allBrokenAt + 9)) spell(slots());
    }
    return { impacts, snaps, stage, loose };
  }

  return {
    update,
    breakPart,
    dropAll,
    gather,
    isWhole: (p: number) => whole[p],
    get stage() {
      return stage;
    },
    get started() {
      return whole.some((w) => !w) || dropAt >= 0;
    },
    tileParts
  };
}
