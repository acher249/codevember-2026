import * as THREE from "three/webgpu";
import type { Room } from "./world";

// Where dirt gathers in a room, baked once at load into a small map laid flat over it (8 cm a texel): grime where the
// floor (or any top) meets something standing on it, thickest in the inside corners where two meet; the height of the
// ground under each point, so a wall knows where its foot is; earth trodden out round the plants; and the wet.
//
//   r: how hemmed in a point of ground is by things standing up from it (0 in the open, ~0.45 at a wall's foot, more in
//      a corner), like the occlusion a dirt line follows;
//   g: the ground's height there, over `top` (the lowest ground within 16 cm, so a sample at a face's foot reads the
//      ground in front of it, not the face's own top);
//   b: loose earth stamped round the plants' roots (by plants.ts, before the map is sent);
//   a: standing wet.

export type Ground = ReturnType<typeof bakeGround>;

// Standing water as a wet map for `bakeGround`: blobs at (x, z) of radius r, each with a wavering edge of its own,
// summed (1 in the middle of each, falling to 0 at its edge); the room's materials make a puddle of the deep part and a
// darkened damp rim of the rest.
export function puddles(list: [number, number, number][]) {
  return (x: number, z: number) => {
    let sum = 0;
    list.forEach(([px, pz, r], i) => {
      const dx = x - px;
      const dz = z - pz;
      // Its edge wavers out to at most 1.2 r.
      if (Math.abs(dx) > r * 1.2 || Math.abs(dz) > r * 1.2) return;
      const a = Math.atan2(dz, dx);
      const edge = r * (0.8 + 0.22 * Math.sin(a * 3 + i * 1.7) + 0.12 * Math.sin(a * 5 + i * 3.1) + 0.06 * Math.sin(a * 9 + i));
      sum += Math.max(0, 1 - Math.hypot(dx, dz) / edge);
    });
    return Math.min(1, sum * 1.6);
  };
}

const CELL = 0.08;

export function bakeGround(r: Room, wet?: (x: number, z: number) => number) {
  const x0 = r.inside.min.x - 0.4;
  const z0 = r.inside.min.z - 0.4;
  const nx = Math.ceil((r.inside.max.x - r.inside.min.x + 0.8) / CELL);
  const nz = Math.ceil((r.inside.max.z - r.inside.min.z + 0.8) / CELL);
  const top = Math.min(16, r.inside.max.y + 1);
  const H = new Float32Array(nx * nz);
  // Boxes from the lowest up: each one raises the ground only where it rests on it (so a lintel over an aisle leaves the
  // aisle's floor alone, while a column's base under it raises its own).
  const boxes = r.boxes.filter((b) => b.kind !== "floor" && b.kind !== "hidden" && b.kind !== "glow").sort((a, b) => a.min.y - b.min.y);
  for (const b of boxes) {
    const i0 = Math.max(0, Math.ceil((b.min.x - x0) / CELL - 0.5));
    const i1 = Math.min(nx - 1, Math.floor((b.max.x - x0) / CELL - 0.5));
    const j0 = Math.max(0, Math.ceil((b.min.z - z0) / CELL - 0.5));
    const j1 = Math.min(nz - 1, Math.floor((b.max.z - z0) / CELL - 0.5));
    for (let j = j0; j <= j1; j++)
      for (let i = i0; i <= i1; i++) {
        const k = j * nx + i;
        if (b.min.y <= H[k] + 0.03) H[k] = Math.max(H[k], b.max.y);
      }
  }
  // How hemmed in: the share of the ground within 56 cm, weighted toward the near, that stands above this point.
  const R = new Float32Array(nx * nz);
  const W = 7;
  const weights: [number, number, number][] = [];
  let total = 0;
  for (let dj = -W; dj <= W; dj++)
    for (let di = -W; di <= W; di++) {
      const d = Math.hypot(di, dj) * CELL;
      if (d > W * CELL || (di === 0 && dj === 0)) continue;
      const w = Math.exp(-d / 0.2);
      weights.push([di, dj, w]);
      total += w;
    }
  // The highest ground in the square round each point (off the map counts as high): where nothing near stands above a
  // point, it is open, and the weighed sum is skipped, as it is over most of a floor.
  const OFF = 99;
  const across = new Float32Array(nx * nz);
  const near = new Float32Array(nx * nz);
  for (let j = 0; j < nz; j++)
    for (let i = 0; i < nx; i++) {
      let m = i - W < 0 || i + W >= nx ? OFF : -Infinity;
      for (let ii = Math.max(0, i - W); ii <= Math.min(nx - 1, i + W); ii++) m = Math.max(m, H[j * nx + ii]);
      across[j * nx + i] = m;
    }
  for (let j = 0; j < nz; j++)
    for (let i = 0; i < nx; i++) {
      let m = j - W < 0 || j + W >= nz ? OFF : -Infinity;
      for (let jj = Math.max(0, j - W); jj <= Math.min(nz - 1, j + W); jj++) m = Math.max(m, across[jj * nx + i]);
      near[j * nx + i] = m;
    }
  // The weights flat, with each one's step through the map, for the inner loop.
  const count = weights.length;
  const dis = Int32Array.from(weights, (x) => x[0]);
  const djs = Int32Array.from(weights, (x) => x[1]);
  const ws = Float64Array.from(weights, (x) => x[2]);
  const offsets = Int32Array.from(weights, (x) => x[1] * nx + x[0]);
  for (let j = 0; j < nz; j++)
    for (let i = 0; i < nx; i++) {
      const h = H[j * nx + i];
      if (near[j * nx + i] <= h + 0.08) continue;
      const lim = h + 0.08;
      const k = j * nx + i;
      let sum = 0;
      if (i >= W && j >= W && i < nx - W && j < nz - W) {
        for (let n = 0; n < count; n++) if (H[k + offsets[n]] > lim) sum += ws[n];
      } else
        for (let n = 0; n < count; n++) {
          const ii = i + dis[n];
          const jj = j + djs[n];
          const other = ii < 0 || jj < 0 || ii >= nx || jj >= nz ? OFF : H[jj * nx + ii];
          if (other > lim) sum += ws[n];
        }
      R[k] = sum / total;
    }
  const data = new Uint8Array(nx * nz * 4);
  for (let j = 0; j < nz; j++)
    for (let i = 0; i < nx; i++) {
      let low = Infinity;
      for (let dj = -2; dj <= 2; dj++)
        for (let di = -2; di <= 2; di++) {
          const ii = Math.min(nx - 1, Math.max(0, i + di));
          const jj = Math.min(nz - 1, Math.max(0, j + dj));
          low = Math.min(low, H[jj * nx + ii]);
        }
      const k = (j * nx + i) * 4;
      data[k] = Math.round(Math.min(1, R[j * nx + i] * 1.4) * 255);
      data[k + 1] = Math.round(Math.min(1, low / top) * 255);
      data[k + 3] = wet && H[j * nx + i] < 0.02 ? Math.round(Math.max(0, Math.min(1, wet(x0 + (i + 0.5) * CELL, z0 + (j + 0.5) * CELL))) * 255) : 0;
    }
  const texture = new THREE.DataTexture(data, nx, nz, THREE.RGBAFormat);
  texture.magFilter = THREE.LinearFilter;
  texture.minFilter = THREE.LinearFilter;
  texture.wrapS = texture.wrapT = THREE.ClampToEdgeWrapping;
  texture.needsUpdate = true;
  const cell = (x: number, z: number) => {
    const i = Math.floor((x - x0) / CELL);
    const j = Math.floor((z - z0) / CELL);
    return i < 0 || j < 0 || i >= nx || j >= nz ? -1 : j * nx + i;
  };
  return {
    texture,
    origin: new THREE.Vector2(x0, z0),
    size: new THREE.Vector2(nx * CELL, nz * CELL),
    top,
    // Joints of the room's pipes that have wept for years (pipes.ts): a stain runs down the wall behind each and spreads
    // on the floor under it.
    drips: [] as { wall: THREE.Vector3; floor: THREE.Vector3 }[],
    // What the room's puddles reflect (room.tsx): the room's box, its walls drawn from `wall` tinted by `tint`, the sky
    // through its openings (and over its walls up to `wallTop`, for a court open to the sky), and its lamps as glows; drops
    // fall into the puddles at `ripples` (and as rain, where `rain` says).
    reflection: null as null | {
      min: THREE.Vector3;
      max: THREE.Vector3;
      wall: THREE.Texture;
      scale: number;
      tint: [number, number, number];
      wallTop: number;
      lamps: { at: THREE.Vector3; colour: [number, number, number]; size: number }[];
      ripples: THREE.Vector3[];
      rain?: (x: any, z: any) => any;
    },
    // How hemmed in the ground is at a point (0 to ~0.7).
    hemmed: (x: number, z: number) => {
      const k = cell(x, z);
      return k < 0 ? 0 : R[k];
    },
    // The way out from whatever hems a point in (down the slope of `hemmed`), as an angle about y from +z; NaN in the open.
    away: (x: number, z: number) => {
      const at = (px: number, pz: number) => {
        const k = cell(px, pz);
        return k < 0 ? 1 : R[k];
      };
      const gx = at(x - 0.12, z) - at(x + 0.12, z);
      const gz = at(x, z - 0.12) - at(x, z + 0.12);
      return Math.hypot(gx, gz) < 1e-4 ? NaN : Math.atan2(gx, gz);
    },
    height: (x: number, z: number) => {
      const k = cell(x, z);
      return k < 0 ? 0 : H[k];
    },
    // Loose earth round a root: a soft disc, ragged by its own random.
    stamp: (x: number, z: number, radius: number, amount: number) => {
      const n = Math.ceil(radius / CELL);
      const ci = Math.floor((x - x0) / CELL);
      const cj = Math.floor((z - z0) / CELL);
      for (let dj = -n; dj <= n; dj++)
        for (let di = -n; di <= n; di++) {
          const i = ci + di;
          const j = cj + dj;
          if (i < 0 || j < 0 || i >= nx || j >= nz) continue;
          const d = Math.hypot(x0 + (i + 0.5) * CELL - x, z0 + (j + 0.5) * CELL - z) / radius;
          if (d >= 1) continue;
          const k = (j * nx + i) * 4 + 2;
          const v = amount * (1 - d * d) * 255;
          data[k] = Math.min(255, data[k] + v);
        }
    },
    // Sends the stamps.
    finish: () => {
      texture.needsUpdate = true;
    }
  };
}
