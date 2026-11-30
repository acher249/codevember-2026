/* eslint-disable @typescript-eslint/no-explicit-any -- TSL's node types do not model every operator. */
import * as THREE from "three/webgpu";
import { Fn, color, float, length, mx_noise_float, positionWorld, select, smoothstep, uniform, uv, vec3, vec4 } from "three/tsl";
import { insideFace, PLATE, TILE, type Calendar } from "../calendar/build";

// Where the calendar has turned to sand. The calendar is cut into pieces that each crumble on their own: the thirty
// tiles, the plate with its frame and the corner's numeral, and the heading (the title and the line under it). A piece
// starts going at a point and a moment, and from then on its edge eats outward from that point at the piece's own speed,
// ragged with noise, a thin bright rim on what is left. The same sum decides where each grain comes free (grains.ts), so
// a grain leaves exactly as the surface it sat in goes. Run backward, the same front lays the calendar down again.

export const TILES = 30;
export const PLATE_PIECE = 30;
export const HEADING_PIECE = 31;
export const PIECES = 32;
// A start this far ahead means a piece is untouched; this far behind, while rebuilding, means it never went.
export const NEVER = 1e7;
// The body of a tile goes a hair after its face, so for a moment its broken face shows as a ledge of ceramic.
export const BODY_LAG = 0.05;

// The clock every front runs on (the scene's own seconds), and whether the fronts are running backward.
export const clock = uniform(0);
export const rebuilding = uniform(0);

// The ragged line of a breaking edge: broad bays, then crumbs along it.
export const crumble = (xy: any) =>
  mx_noise_float(vec3(xy.mul(2.6), 0))
    .mul(0.28)
    .add(mx_noise_float(vec3(xy.mul(11), 1.7)).mul(0.09))
    .add(mx_noise_float(vec3(xy.mul(37), 4.1)).mul(0.035)) as any;

// How far a point (calendar x, y) lies past a piece's front: above 0 it still stands, the amount how far from the edge.
// `row` is the piece's (origin x, origin y, start, speed).
export const standing = (row: any, xy: any, lag = 0) => {
  const d = length(xy.sub(row.xy)).add(crumble(xy)).add(lag) as any;
  const front = clock.sub(row.z).mul(row.w) as any;
  return select(rebuilding.greaterThan(0.5), front.sub(d), d.sub(front)) as any;
};

export type Piece = {
  index: number;
  // Its extent in the calendar's frame, as a box (centre and half sizes).
  centre: THREE.Vector2;
  half: THREE.Vector2;
  speed: number;
  // When it was set going (NEVER while it stands), from where, and the furthest any of it is from there.
  start: number;
  origin: THREE.Vector2;
  reach: number;
  row: THREE.Vector4;
  uniform: any;
};

export function makePieces(calendar: Calendar): Piece[] {
  const pieces: Piece[] = [];
  const add = (centre: THREE.Vector2, half: THREE.Vector2, speed: number) => {
    const row = new THREE.Vector4(0, 0, NEVER, speed);
    pieces.push({ index: pieces.length, centre, half, speed, start: NEVER, origin: new THREE.Vector2(), reach: 0, row, uniform: uniform(row) });
  };
  for (const t of calendar.tiles) add(new THREE.Vector2(t.centre.x, t.centre.y), new THREE.Vector2(TILE.w / 2, TILE.h / 2), 0.95);
  add(new THREE.Vector2(0, 0), new THREE.Vector2(PLATE.w / 2 + 0.18, PLATE.h / 2 + 0.18), 2.6);
  const box = heading(calendar);
  add(box.getCenter(new THREE.Vector2()), box.getSize(new THREE.Vector2()).multiplyScalar(0.5), 2.4);
  return pieces;
}

// The title and the line under it, as one box in the calendar's frame.
export function heading(calendar: Calendar) {
  const g = calendar.title.geometry.boundingBox as THREE.Box3;
  const p = calendar.title.position;
  const s = calendar.subtitle.position;
  return new THREE.Box2(new THREE.Vector2(Math.min(p.x + g.min.x, s.x - 3.5), s.y - 0.3), new THREE.Vector2(Math.max(p.x + g.max.x, s.x + 3.5), p.y + g.max.y));
}

// Sets a piece going from a point at a moment (or, rebuilding, coming back from it); the furthest corner of its box from
// there, plus the most the noise can add, is how far its front has to travel.
export function setPiece(piece: Piece, start: number, origin?: THREE.Vector2) {
  piece.start = start;
  if (origin) piece.origin.copy(origin);
  let far = 0;
  for (const sx of [-1, 1]) for (const sy of [-1, 1]) far = Math.max(far, Math.hypot(piece.centre.x + sx * piece.half.x - piece.origin.x, piece.centre.y + sy * piece.half.y - piece.origin.y));
  piece.reach = far + 0.45 + BODY_LAG;
  piece.row.set(piece.origin.x, piece.origin.y, start, piece.speed);
}

// When a piece's front has crossed all of it.
export const pieceEnds = (piece: Piece) => piece.start + piece.reach / piece.speed;

// The rim's light: the warm white of sun on sand, bright enough for the bloom to take.
const RIM = color("#ffe7c2");

// Every part of the calendar given a crumbling copy of its material. Made once; put on and taken off by `wear`.
export function makeMaterials(calendar: Calendar, pieces: Piece[]) {
  const swaps: { mesh: THREE.Mesh; material: THREE.Material; original: THREE.Material }[] = [];
  const swap = (mesh: THREE.Mesh, material: THREE.Material) => swaps.push({ mesh, material, original: mesh.material as THREE.Material });
  const xy = positionWorld.xy as any;
  // The rim, and a fringe behind it where the surface is already loose: speckled darker, as sand about to go.
  const rim = (past: any) => float(1).sub(smoothstep(0, 0.04, past)) as any;
  const fringe = (past: any) => float(1).sub(smoothstep(0, 0.16, past)).mul(mx_noise_float(vec3(xy.mul(60), 2.3)).mul(0.5).add(0.5)) as any;

  // A lit material (the tile's body, the plate, the frame, the title): cut away where its piece has gone, the rim glowing.
  const lit = (mesh: THREE.Mesh, row: any, lag = 0) => {
    const m = (mesh.material as THREE.MeshStandardNodeMaterial).clone();
    const past = standing(row, xy, lag);
    m.maskNode = past.greaterThan(0) as any;
    m.emissiveNode = RIM.mul(rim(past).mul(2.2)) as any;
    m.colorNode = vec4(color(m.color).mul(float(1).sub(fringe(past).mul(0.3))), 1) as any;
    swap(mesh, m);
  };

  calendar.tiles.forEach((tile, i) => {
    const row = pieces[i].uniform;
    lit(tile.body, row, BODY_LAG);
    // The face as the calendar draws it, the same colour on every pixel until its piece goes.
    const face = new THREE.MeshBasicNodeMaterial({ alphaTest: 0.5 });
    face.colorNode = Fn(() => {
      const past = standing(row, xy);
      const rgb = tile.faceColour(uv()).mul(float(1).sub(fringe(past).mul(0.35))).add(RIM.mul(rim(past).mul(2.4))) as any;
      return vec4(rgb, 1);
    })() as any;
    face.opacityNode = insideFace(uv()).select(float(1), float(0)) as any;
    face.maskNode = standing(row, xy).greaterThan(0) as any;
    swap(tile.face, face);
  });

  const plate = pieces[PLATE_PIECE].uniform;
  lit(calendar.plate, plate);
  lit(calendar.frame, plate);
  lit(calendar.title, pieces[HEADING_PIECE].uniform);
  // The flat signs keep their own colour and alpha, cut away the same way.
  for (const [mesh, row] of [
    [calendar.subtitle, pieces[HEADING_PIECE].uniform],
    [calendar.corner, plate]
  ] as const) {
    const m = (mesh.material as THREE.MeshBasicNodeMaterial).clone();
    const before = m.colorNode as any;
    m.colorNode = vec4(before.rgb, before.a.mul(standing(row, xy).greaterThan(0).select(float(1), float(0)))) as any;
    swap(mesh, m);
  }

  return {
    materials: swaps.map((s) => s.material),
    wear: (on: boolean) => swaps.forEach((s) => (s.mesh.material = on ? s.material : s.original))
  };
}

// The point of a segment nearest a box, and how far from it: for finding what a sweep touched and where.
export function touch(a: THREE.Vector2, b: THREE.Vector2, piece: Piece, out: THREE.Vector2) {
  const ab = b.clone().sub(a);
  const l2 = Math.max(1e-9, ab.lengthSq());
  // A few steps along the segment are plenty at a sweep's pace.
  let best = Infinity;
  for (let k = 0; k <= 8; k++) {
    const p = a.clone().addScaledVector(ab, Math.min(1, k / 8));
    const dx = Math.max(0, Math.abs(p.x - piece.centre.x) - piece.half.x);
    const dy = Math.max(0, Math.abs(p.y - piece.centre.y) - piece.half.y);
    const d = Math.hypot(dx, dy);
    if (d < best) {
      best = d;
      out.set(THREE.MathUtils.clamp(p.x, piece.centre.x - piece.half.x, piece.centre.x + piece.half.x), THREE.MathUtils.clamp(p.y, piece.centre.y - piece.half.y, piece.centre.y + piece.half.y));
    }
    if (l2 < 1e-6) break;
  }
  return best;
}
