import * as THREE from "three/webgpu";
import type { Box } from "./world";

// The rooms' solid shapes as they are drawn (world.ts keeps them as the plain boxes you walk into and throw portals at):
// stone with its arrises worn round and chipped, brick piers laid course by course, and the lamps' iron. Every shape
// carries the same attributes (position, normal, uv as the world projection the room's textures use, and `aTop`, the
// height of the top of what it belongs to, for the stains that run down from there), so a room merges into a few meshes.

type V3 = THREE.Vector3;

// Value noise in 3D, from a hash of the lattice: smooth, 0 to 1, the same for the same point.
const hash3 = (x: number, y: number, z: number) => {
  const s = Math.sin(x * 127.1 + y * 311.7 + z * 74.7) * 43758.5453;
  return s - Math.floor(s);
};
export function noise3(x: number, y: number, z: number) {
  const ix = Math.floor(x);
  const iy = Math.floor(y);
  const iz = Math.floor(z);
  const fx = x - ix;
  const fy = y - iy;
  const fz = z - iz;
  const ux = fx * fx * (3 - 2 * fx);
  const uy = fy * fy * (3 - 2 * fy);
  const uz = fz * fz * (3 - 2 * fz);
  const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
  const c = (dx: number, dy: number, dz: number) => hash3(ix + dx, iy + dy, iz + dz);
  return lerp(lerp(lerp(c(0, 0, 0), c(1, 0, 0), ux), lerp(c(0, 1, 0), c(1, 1, 0), ux), uy), lerp(lerp(c(0, 0, 1), c(1, 0, 1), ux), lerp(c(0, 1, 1), c(1, 1, 1), ux), uy), uz);
}

// The world projection the room's materials sample with, by the way a face points.
const project = (p: V3, axis: number): [number, number] => (axis === 0 ? [p.z, p.y] : axis === 1 ? [p.x, p.z] : [p.x, p.y]);

function finish(position: number[], uvs: number[], index: number[] | null, top: number, normals?: number[]) {
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.Float32BufferAttribute(position, 3));
  g.setAttribute("uv", new THREE.Float32BufferAttribute(uvs, 2));
  g.setAttribute("aTop", new THREE.Float32BufferAttribute(new Array(position.length / 3).fill(top), 1));
  if (index) g.setIndex(index);
  if (normals) g.setAttribute("normal", new THREE.Float32BufferAttribute(normals, 3));
  return g;
}

// A plain box, with only the faces that can be seen.
export function plainBox(b: Box, seen: boolean[]) {
  const position: number[] = [];
  const uvs: number[] = [];
  const normals: number[] = [];
  const index: number[] = [];
  const p = new THREE.Vector3();
  for (let f = 0; f < 6; f++) {
    if (!seen[f]) continue;
    const axis = f >> 1;
    const sign = f & 1 ? 1 : -1;
    const [a, c] = [0, 1, 2].filter((x) => x !== axis);
    const base = position.length / 3;
    for (const [s, t] of [
      [0, 0],
      [1, 0],
      [1, 1],
      [0, 1]
    ]) {
      p.setComponent(axis, sign > 0 ? b.max.getComponent(axis) : b.min.getComponent(axis));
      p.setComponent(a, s ? b.max.getComponent(a) : b.min.getComponent(a));
      p.setComponent(c, t ? b.max.getComponent(c) : b.min.getComponent(c));
      position.push(p.x, p.y, p.z);
      uvs.push(...project(p, axis));
      normals.push(axis === 0 ? sign : 0, axis === 1 ? sign : 0, axis === 2 ? sign : 0);
    }
    // Wound to face outward: (a, c) is right-handed with the axis for +x (y, z), +y (x, z → needs flip), +z (x, y).
    const flip = (axis === 1 ? -sign : sign) < 0;
    if (!flip) index.push(base, base + 1, base + 2, base, base + 2, base + 3);
    else index.push(base, base + 2, base + 1, base, base + 3, base + 2);
  }
  return finish(position, uvs, index, b.max.y, normals);
}

// Which faces of a box can be seen (−x, +x, −y, +y, −z, +z): a face is hidden only when the room's other boxes cover all
// of it, tested just outside it on a grid of points out to its corners.
export function seenFaces(b: Box, all: Box[]) {
  const near = all.filter(
    (o) =>
      o !== b &&
      o.kind !== "hidden" &&
      o.min.x <= b.max.x + 0.05 &&
      o.max.x >= b.min.x - 0.05 &&
      o.min.y <= b.max.y + 0.05 &&
      o.max.y >= b.min.y - 0.05 &&
      o.min.z <= b.max.z + 0.05 &&
      o.max.z >= b.min.z - 0.05
  );
  const inside = (p: V3) => near.some((o) => p.x > o.min.x - 1e-4 && p.x < o.max.x + 1e-4 && p.y > o.min.y - 1e-4 && p.y < o.max.y + 1e-4 && p.z > o.min.z - 1e-4 && p.z < o.max.z + 1e-4);
  const seen: boolean[] = [];
  const p = new THREE.Vector3();
  const G = 9;
  for (let f = 0; f < 6; f++) {
    const axis = f >> 1;
    const [a, c] = [0, 1, 2].filter((x) => x !== axis);
    const at = (f & 1 ? b.max.getComponent(axis) + 0.02 : b.min.getComponent(axis) - 0.02) as number;
    let covered = true;
    for (let i = 0; i <= G && covered; i++)
      for (let j = 0; j <= G; j++) {
        p.setComponent(axis, at);
        p.setComponent(a, b.min.getComponent(a) + (b.max.getComponent(a) - b.min.getComponent(a)) * (0.01 + (0.98 * i) / G));
        p.setComponent(c, b.min.getComponent(c) + (b.max.getComponent(c) - b.min.getComponent(c)) * (0.01 + (0.98 * j) / G));
        if (!inside(p)) {
          covered = false;
          break;
        }
      }
    seen.push(!covered);
  }
  return seen;
}

// A block of stone with its arrises worn: every edge between two faces that can be seen is rounded, by a radius that
// wanders along it (from a third of `radius` to twice it, with now and then a deep bite out of it), so no edge is a ruled
// line. Each face is a fan over its flat middle and fine strips along its worn edges, so a long ledge costs little.
export function stoneBox(b: Box, seen: boolean[], radius: number, seed: number) {
  const ext = b.max.clone().sub(b.min);
  // The worn edges can take no more than a third of the thinnest side that is worn.
  const room = Math.min(...[0, 1, 2].map((a) => ext.getComponent(a))) * 0.32;
  const rMax = Math.min(radius * 2.4, room);
  const k = seed * 13.7;
  const wear = (p: V3) => {
    const n = 0.35 + 0.75 * noise3(p.x * 9 + k, p.y * 9, p.z * 9) + 0.2 * noise3(p.x * 31, p.y * 31 + k, p.z * 31);
    const bite = Math.max(0, noise3(p.x * 2.6 - k, p.y * 2.6, p.z * 2.6 + 5) - 0.6) / 0.4;
    return Math.min(rMax, radius * (n + bite * bite * 1.6));
  };
  const lo = [0, 1, 2].map((a) => (seen[a * 2] ? 1 : 0));
  const hi = [0, 1, 2].map((a) => (seen[a * 2 + 1] ? 1 : 0));
  // Stations across a worn edge, as fractions of the widest it can be.
  const across = [0, 0.16, 0.4, 0.7, 1].map((s) => s * rMax);
  // Along the edges: fine on blocks and piers you walk up to, coarser on the long ledges and cornices.
  const FINE = Math.max(ext.x, ext.y, ext.z) > 6 ? 0.11 : 0.06;
  const steps = (from: number, to: number) => {
    const n = Math.max(1, Math.ceil((to - from) / FINE));
    return Array.from({ length: n + 1 }, (_, i) => from + ((to - from) * i) / n);
  };
  const position: number[] = [];
  const uvs: number[] = [];
  const index: number[] = [];
  const p = new THREE.Vector3();
  const q = new THREE.Vector3();
  const d = new THREE.Vector3();
  // Points shared where the strips and the fan meet (to a tenth of a millimetre), welded as they are made, so the face is
  // lit smooth across them: welding the finished shape cost twice as long.
  const made = new Map<string, number>();
  for (let f = 0; f < 6; f++) {
    if (!seen[f]) continue;
    const axis = f >> 1;
    const sign = f & 1 ? 1 : -1;
    const [a, c] = [0, 1, 2].filter((x) => x !== axis);
    const A = ext.getComponent(a);
    const C = ext.getComponent(c);
    // Which of this face's four edges are worn: those it shares with another face that can be seen.
    const wa0 = lo[a] ? rMax : 0;
    const wa1 = hi[a] ? rMax : 0;
    const wc0 = lo[c] ? rMax : 0;
    const wc1 = hi[c] ? rMax : 0;
    const vertex = (s: number, t: number) => {
      p.setComponent(axis, sign > 0 ? b.max.getComponent(axis) : b.min.getComponent(axis));
      p.setComponent(a, b.min.getComponent(a) + s);
      p.setComponent(c, b.min.getComponent(c) + t);
      const r = wear(p);
      for (let x = 0; x < 3; x++) q.setComponent(x, Math.min(b.max.getComponent(x) - hi[x] * r, Math.max(b.min.getComponent(x) + lo[x] * r, p.getComponent(x))));
      d.subVectors(p, q);
      const len = d.length();
      if (len > 1e-7) p.copy(q).addScaledVector(d, r / len);
      const [u, v] = project(p, axis);
      const key = `${Math.round(p.x * 1e4)} ${Math.round(p.y * 1e4)} ${Math.round(p.z * 1e4)} ${Math.round(u * 1e4)} ${Math.round(v * 1e4)}`;
      const known = made.get(key);
      if (known !== undefined) return known;
      position.push(p.x, p.y, p.z);
      uvs.push(u, v);
      made.set(key, position.length / 3 - 1);
      return position.length / 3 - 1;
    };
    const flip = (axis === 1 ? -sign : sign) < 0;
    const tri = (i0: number, i1: number, i2: number) => (flip ? index.push(i0, i2, i1) : index.push(i0, i1, i2));
    const quad = (i00: number, i10: number, i11: number, i01: number) => {
      tri(i00, i10, i11);
      tri(i00, i11, i01);
    };
    // A grid over [s-list] × [t-list].
    const grid = (ss: number[], ts: number[]) => {
      const ids = ts.map((t) => ss.map((s) => vertex(s, t)));
      for (let j = 0; j < ts.length - 1; j++) for (let i = 0; i < ss.length - 1; i++) quad(ids[j][i], ids[j][i + 1], ids[j + 1][i + 1], ids[j + 1][i]);
    };
    const sMid = steps(wa0, A - wa1);
    const tMid = steps(wc0, C - wc1);
    const s0 = wa0 ? across : [];
    const s1 = wa1 ? across.map((x) => A - x).reverse() : [];
    const t0 = wc0 ? across : [];
    const t1 = wc1 ? across.map((x) => C - x).reverse() : [];
    const sAll = [...s0.slice(0, -1), ...sMid, ...s1.slice(1)];
    // Strips along the c-ends (full width), then along the a-ends (between them).
    if (wc0) grid(sAll, t0);
    if (wc1) grid(sAll, t1);
    if (wa0) grid(s0, tMid);
    if (wa1) grid(s1, tMid);
    // The flat middle: a fan from its centre to every point on its rim (the strips' inner rows), so nothing meets it
    // at a T.
    const rim: [number, number][] = [];
    const bottom = wc0 ? sMid : [sMid[0], sMid[sMid.length - 1]];
    const right = wa1 ? tMid : [tMid[0], tMid[tMid.length - 1]];
    const topRow = wc1 ? sMid : [sMid[0], sMid[sMid.length - 1]];
    const left = wa0 ? tMid : [tMid[0], tMid[tMid.length - 1]];
    for (const s of bottom) rim.push([s, wc0]);
    for (const t of right.slice(1)) rim.push([A - wa1, t]);
    for (const s of [...topRow].reverse().slice(1)) rim.push([s, C - wc1]);
    for (const t of [...left].reverse().slice(1, -1)) rim.push([wa0, t]);
    const centre = vertex((wa0 + A - wa1) / 2, (wc0 + C - wc1) / 2);
    const ids = rim.map(([s, t]) => vertex(s, t));
    for (let i = 0; i < ids.length; i++) tri(centre, ids[i], ids[(i + 1) % ids.length]);
  }
  const g = finish(position, uvs, index, b.max.y);
  g.computeVertexNormals();
  return g;
}

// A brick pier laid course by course (75 mm a course, as the brick scan the room is drawn with), every course its own
// size by a few millimetres, its four corners knocked off by a different amount (now and then a real chip), and the
// mortar raked back between the courses. The courses line up with the scan's own joints, so the drawn bricks sit on the
// shape's ledges. `scale` is the scan's repeats a metre; `joint` where its joints fall (a fraction of a repeat).
export function brickPier(b: Box, from: number, to: number, scale: number, joint: number, seed: number) {
  const course = 1 / (14 * scale);
  const half = [(b.max.x - b.min.x) / 2, (b.max.z - b.min.z) / 2];
  const cx = (b.min.x + b.max.x) / 2;
  const cz = (b.min.z + b.max.z) / 2;
  let x = seed * 7919 + 1;
  const rand = () => {
    x = (x * 16807) % 2147483647;
    return x / 2147483647;
  };
  // The outline of one course: eight points (two at each corner, where it is knocked off), anticlockwise from above,
  // each face pushed out or in by its own few millimetres.
  const outline = (inset: number, faces: number[], chips: number[]) => {
    const pts: [number, number][] = [];
    const ex = [half[0] + faces[1] - inset, half[1] + faces[2] - inset, half[0] + faces[3] - inset, half[1] + faces[0] - inset];
    // Corners: (+x,+z), (−x,+z), (−x,−z), (+x,−z), which runs clockwise seen from above (+y).
    const corners: [number, number, number, number][] = [
      [1, 1, ex[0], ex[1]],
      [-1, 1, ex[2], ex[1]],
      [-1, -1, ex[2], ex[3]],
      [1, -1, ex[0], ex[3]]
    ];
    corners.forEach(([sx, sz, hx, hz], i) => {
      const c = chips[i] + inset * 0.4;
      // Leaving the corner along the face before it and arriving along the face after it.
      const p1: [number, number] = i % 2 === 0 ? [sx * hx, sz * (hz - c)] : [sx * (hx - c), sz * hz];
      const p2: [number, number] = i % 2 === 0 ? [sx * (hx - c), sz * hz] : [sx * hx, sz * (hz - c)];
      pts.push(p1, p2);
    });
    // Built clockwise from above; turned anticlockwise, so (along) × (up) points out.
    return pts.reverse();
  };
  const position: number[] = [];
  const uvs: number[] = [];
  const normals: number[] = [];
  const a = new THREE.Vector3();
  const bb = new THREE.Vector3();
  const cc = new THREE.Vector3();
  const n = new THREE.Vector3();
  const push = (p: V3, nn: V3) => {
    position.push(p.x, p.y, p.z);
    normals.push(nn.x, nn.y, nn.z);
    const ax = Math.abs(nn.x) > Math.abs(nn.z) ? (Math.abs(nn.x) > Math.abs(nn.y) ? 0 : 1) : Math.abs(nn.z) > Math.abs(nn.y) ? 2 : 1;
    uvs.push(...project(p, ax));
  };
  // A band between two rings, each side flat.
  const band = (r0: [number, number][], y0: number, r1: [number, number][], y1: number) => {
    for (let i = 0; i < r0.length; i++) {
      const j = (i + 1) % r0.length;
      const p00 = new THREE.Vector3(cx + r0[i][0], y0, cz + r0[i][1]);
      const p10 = new THREE.Vector3(cx + r0[j][0], y0, cz + r0[j][1]);
      const p11 = new THREE.Vector3(cx + r1[j][0], y1, cz + r1[j][1]);
      const p01 = new THREE.Vector3(cx + r1[i][0], y1, cz + r1[i][1]);
      a.subVectors(p10, p00);
      bb.subVectors(p01, p00);
      cc.subVectors(p11, p10);
      // Outward: the ring runs anticlockwise from above, so (along) × (up) points out.
      n.crossVectors(a, bb.lengthSq() > 1e-12 ? bb : cc).normalize();
      if (!Number.isFinite(n.x)) continue;
      for (const p of [p00, p10, p11, p00, p11, p01]) push(p, n);
    }
  };
  // The first joint at or below `from`, then course by course to `to`.
  let y = Math.floor((from * scale - joint) * 14) / (14 * scale) + joint / scale;
  const mortar = course * 0.24;
  let below = outline(0.009, [0, 0, 0, 0], [0.01, 0.01, 0.01, 0.01]);
  for (let i = 0; y < to; i++, y += course) {
    const faces = [0, 1, 2, 3].map(() => (rand() - 0.4) * 0.012);
    // Alternate courses show a header's end or a stretcher's side at each corner: the header's end stands a little
    // proud of the face it ends on.
    const proud = i % 2 ? [0.005, 0, 0.005, 0] : [0, 0.005, 0, 0.005];
    for (let k = 0; k < 4; k++) faces[k] += proud[k];
    const chips = [0, 1, 2, 3].map(() => (rand() < 0.1 ? 0.025 + rand() * 0.04 : 0.004 + rand() * rand() * 0.018));
    const y0 = Math.max(from, y + mortar / 2);
    const y1 = Math.min(to, y + course - mortar / 2);
    if (y1 <= y0) continue;
    const face = outline(0, faces, chips);
    const soft = outline(0.003, faces, chips);
    const joint = outline(
      0.014,
      [0, 0, 0, 0],
      chips.map((c) => Math.min(c, 0.012))
    );
    // The joint below, the brick's lower arris, its face, its upper arris, up to the joint above.
    band(below, Math.max(from, y), soft, y0);
    band(soft, y0, face, y0 + 0.004);
    band(face, y0 + 0.004, face, y1 - 0.004);
    band(face, y1 - 0.004, soft, y1);
    band(soft, y1, joint, Math.min(to, y + course));
    below = joint;
  }
  return finish(
    position,
    uvs,
    Array.from({ length: position.length / 3 }, (_, i) => i),
    to,
    normals
  );
}

// A wall lantern on an iron bracket, against a face at `at` facing `out`: the iron (frame, cap, arm, back plate) and the
// glass, as two lists of boxes for the trim and the glow.
export function lantern(at: V3, out: V3, top: number) {
  const iron: THREE.BufferGeometry[] = [];
  const glass: THREE.BufferGeometry[] = [];
  const side = new THREE.Vector3(out.z, 0, -out.x);
  const piece = (list: THREE.BufferGeometry[], o: number, y: number, s: number, w: [number, number, number]) => {
    // w: across (side), height, out from the wall.
    const g = new THREE.BoxGeometry(Math.abs(side.x) * w[0] + Math.abs(out.x) * w[2], w[1], Math.abs(side.z) * w[0] + Math.abs(out.z) * w[2]);
    const c = at.clone().addScaledVector(out, o).addScaledVector(side, s);
    g.translate(c.x, c.y + y, c.z);
    // The world projection, and the attribute every room shape carries.
    const pos = g.getAttribute("position");
    const nor = g.getAttribute("normal");
    const uv = g.getAttribute("uv");
    for (let i = 0; i < pos.count; i++) {
      const ax = Math.abs(nor.getX(i)) > 0.5 ? 0 : Math.abs(nor.getY(i)) > 0.5 ? 1 : 2;
      const [u, v] = project(new THREE.Vector3(pos.getX(i), pos.getY(i), pos.getZ(i)), ax);
      uv.setXY(i, u, v);
    }
    g.setAttribute("aTop", new THREE.Float32BufferAttribute(new Array(pos.count).fill(top), 1));
    list.push(g);
  };
  piece(iron, 0.01, 0, 0, [0.12, 0.22, 0.02]);
  piece(iron, 0.14, 0.16, 0, [0.025, 0.025, 0.26]);
  piece(iron, 0.27, 0.12, 0, [0.02, 0.1, 0.02]);
  // The lantern: a glass box in four corner posts, a cap and a foot.
  const L = 0.27;
  piece(glass, L, -0.1, 0, [0.15, 0.2, 0.15]);
  for (const [o, s] of [
    [-0.08, -0.08],
    [-0.08, 0.08],
    [0.08, -0.08],
    [0.08, 0.08]
  ])
    piece(iron, L + o, -0.1, s, [0.018, 0.22, 0.018]);
  piece(iron, L, 0.015, 0, [0.21, 0.03, 0.21]);
  piece(iron, L, 0.045, 0, [0.13, 0.04, 0.13]);
  piece(iron, L, -0.215, 0, [0.19, 0.03, 0.19]);
  return { iron, glass };
}
