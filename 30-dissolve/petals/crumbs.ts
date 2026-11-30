import * as THREE from "three/webgpu";
import type { Tile } from "../../shared/hub/spaces/calendar";

// A tile's body crumbling once its face has flown: the ceramic cracks into a few dozen chunks, which drop away one after
// another, tumbling, and are gone below. Every chunk of every tile in one draw. Each chunk's fall is worked out from its
// tile's own clock alone (where it was, how fast it left, gravity), so running the clock backwards brings it back up into
// place exactly, which is how the tiles are put back together.

const TILE = { w: 1, h: 1.25, d: 0.3 };
const CHUNKS = { columns: 4, rows: 5 };
const PER_TILE = CHUNKS.columns * CHUNKS.rows;
// On a tile's clock: when it cracks (the body swapped for its chunks), and the last a chunk waits before dropping.
export const CRACK = 1.5;
const STAGGER = 0.8;
const GRAVITY = 9;
// How long a chunk is seen falling before it has shrunk away.
const FALL = 1.7;
export const CRUMBLED = CRACK + STAGGER + FALL;

let seed = 7;
const random = () => ((seed = (seed * 16807) % 2147483647) - 1) / 2147483646;

export function buildCrumbs(tiles: Tile[]) {
  seed = 7;
  const count = tiles.length * PER_TILE;
  const geometry = new THREE.BoxGeometry(1, 1, 1);
  const material = new THREE.MeshStandardNodeMaterial({ color: "#ebe7f6", roughness: 0.38, metalness: 0 });
  const mesh = new THREE.InstancedMesh(geometry, material, count);
  mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
  mesh.frustumCulled = false;

  // Each chunk: where it sits in its tile, its size, when it lets go, how it leaves, and how it turns.
  const at = new Float32Array(count * 3);
  const size = new Float32Array(count * 3);
  const start = new Float32Array(count);
  const away = new Float32Array(count * 3);
  const spin = new Float32Array(count * 4);
  const cw = TILE.w / CHUNKS.columns;
  const ch = TILE.h / CHUNKS.rows;
  for (let t = 0; t < tiles.length; t++)
    for (let r = 0; r < CHUNKS.rows; r++)
      for (let c = 0; c < CHUNKS.columns; c++) {
        const i = t * PER_TILE + r * CHUNKS.columns + c;
        const x = -TILE.w / 2 + (c + 0.5) * cw;
        const y = TILE.h / 2 - (r + 0.5) * ch;
        at.set([x, y, 0], i * 3);
        // A little smaller than its cell, so the cracks show between them.
        size.set([cw * (0.9 + random() * 0.07), ch * (0.9 + random() * 0.07), TILE.d * (0.86 + random() * 0.12)], i * 3);
        // The bottom row first, then up, unevenly.
        start[i] = CRACK + ((CHUNKS.rows - 1 - r) / (CHUNKS.rows - 1)) * STAGGER * 0.6 + random() * STAGGER * 0.4;
        away.set([x * 0.8 + (random() - 0.5) * 0.5, random() * 0.5, random() * 0.3], i * 3);
        const axis = new THREE.Vector3(random() - 0.5, random() - 0.5, random() - 0.5).normalize();
        spin.set([axis.x, axis.y, axis.z, (random() < 0.5 ? -1 : 1) * (2 + random() * 5)], i * 4);
      }

  // Where each tile stood as it cracked, in the calendar's frame.
  const poses = tiles.map(() => new THREE.Matrix4());
  const m = new THREE.Matrix4();
  const q = new THREE.Quaternion();
  const p = new THREE.Vector3();
  const s = new THREE.Vector3();
  const axis = new THREE.Vector3();
  const ZERO = new THREE.Matrix4().makeScale(0, 0, 0);

  // `clock` each tile's time since its face flew (0 whole); chunks show once it has cracked.
  const update = (clock: Float32Array) => {
    for (let t = 0; t < tiles.length; t++) {
      const k = clock[t];
      for (let n = 0; n < PER_TILE; n++) {
        const i = t * PER_TILE + n;
        const age = Math.max(0, k - start[i]);
        if (k < CRACK || age > FALL) {
          mesh.setMatrixAt(i, ZERO);
          continue;
        }
        p.set(at[i * 3] + away[i * 3] * age, at[i * 3 + 1] + away[i * 3 + 1] * age - 0.5 * GRAVITY * age * age, at[i * 3 + 2] + away[i * 3 + 2] * age);
        q.setFromAxisAngle(axis.set(spin[i * 4], spin[i * 4 + 1], spin[i * 4 + 2]), spin[i * 4 + 3] * age);
        const shrink = 1 - THREE.MathUtils.smoothstep(age, FALL * 0.35, FALL);
        s.set(size[i * 3] * shrink, size[i * 3 + 1] * shrink, size[i * 3 + 2] * shrink);
        m.compose(p, q, s).premultiply(poses[t]);
        mesh.setMatrixAt(i, m);
      }
    }
    mesh.instanceMatrix.needsUpdate = true;
  };
  update(new Float32Array(tiles.length));
  return { mesh, poses, update, geometry, material };
}

export type Crumbs = ReturnType<typeof buildCrumbs>;
