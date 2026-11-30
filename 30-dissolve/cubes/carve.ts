import * as THREE from "three/webgpu";
import type { CalendarBuilt } from "../../shared/hub/spaces/calendar";
import { lightHub } from "../../shared/hub/budget";
import { loadFonts } from "../calendar/build";

// The hub's own calendar as cubes: every piece of it cut into a block of small ones, each where it sits in its piece and
// coloured from what is there (a tile's front layer from its face as the hub draws it, poster and date and all; its edge
// and the layers behind from the ceramic; the slab, its frame, the title and the badges in bigger blocks). Each piece's
// cubes are kept in the piece's own frame, so that wherever the calendar has put the piece (hovered, turned, laid out for
// a narrow window) they let go from exactly there, and fly back to exactly there.

// A tile is 16 cubes across and 20 down, in two layers: its face, and its back.
export const CUBE = 1 / 16;
const TILE = { w: 1, h: 1.25, d: 0.3 };
const ACROSS = 16;
const DOWN = 20;
// The face, its band and its window, as the calendar draws them (calendar.tsx).
const FACE = { w: 0.97, h: 1.22 };
const BAND = 0.27;
const MARGIN = 0.05;
const WINDOW = { w: FACE.w - MARGIN * 2, h: FACE.h - BAND - MARGIN, y: (MARGIN - BAND) / 2 };
const BEYOND = 1.65;

// What a cube is: of a tile's face (poster coloured), of the ceramic, or of the rest.
export const FACE_CUBE = 0;
export const CERAMIC_CUBE = 1;
export const OTHER_CUBE = 2;

export type PieceKind = "tile" | "title" | "badge" | "slab";
// A piece comes away whole; its cubes are a run of the list, from `start`.
export type Piece = { kind: PieceKind; index: number; start: number; count: number };

export type Carving = {
  count: number;
  // In the piece's own frame.
  local: Float32Array;
  size: Float32Array;
  colour: Float32Array;
  kind: Uint8Array;
  piece: Int16Array;
  // How far up its piece, 0 to 1, to let a block go from the bottom up.
  rise: Float32Array;
  // The day a face cube came from, for laying the month out in order across the message; -1 for the rest.
  day: Int16Array;
  pieces: Piece[];
  title: number;
  slab: number;
  // What it was cut to fit: carved again if the calendar has been laid out afresh since.
  key: string;
};

// What each tile's front shows, worked out once: 16 by 20 colours, linear.
export type Faces = Float32Array[];

const linear = (hex: string) => new THREE.Color(hex);

// A picture's pixels, read on the CPU: uv as three samples it (v up), nearest pixel, sRGB 0 to 1.
function pixels(image: CanvasImageSource, width: number, height: number) {
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d", { willReadFrequently: true }) as CanvasRenderingContext2D;
  ctx.drawImage(image, 0, 0, width, height);
  const data = ctx.getImageData(0, 0, width, height).data;
  canvas.width = canvas.height = 0;
  return (u: number, v: number, channel: number) => {
    const x = Math.min(width - 1, Math.max(0, Math.floor(u * width)));
    const y = Math.min(height - 1, Math.max(0, Math.floor((1 - v) * height)));
    return data[(y * width + x) * 4 + channel] / 255;
  };
}

// The date and word as the calendar engraves them (its faceText), read back as how much ink there is.
function engraving(number: number, word: string, plain: boolean, fonts: { display: string; body: string }) {
  const W = 320;
  const H = Math.round((W * FACE.h) / FACE.w);
  const px = W / FACE.w;
  const canvas = document.createElement("canvas");
  canvas.width = W;
  canvas.height = H;
  const ctx = canvas.getContext("2d") as CanvasRenderingContext2D;
  const band = BAND * px;
  const inset = MARGIN * px * 1.2;
  ctx.fillStyle = "#fff";
  ctx.textBaseline = "middle";
  ctx.font = `800 ${Math.round(band * 0.72)}px ${fonts.display}`;
  ctx.fillText(String(number), inset, band * 0.56);
  const numeral = ctx.measureText(String(number)).width;
  const room = W - inset * 2 - numeral - band * 0.25;
  let size = Math.round(band * 0.4);
  ctx.textAlign = "right";
  ctx.font = `700 ${size}px ${fonts.body}`;
  const wide = ctx.measureText(word.toUpperCase()).width;
  if (wide > room) size = Math.floor((size * room) / wide);
  ctx.font = `700 ${size}px ${fonts.body}`;
  ctx.globalAlpha = 0.78;
  ctx.fillText(word.toUpperCase(), W - inset, band * 0.58);
  ctx.globalAlpha = 1;
  if (plain) {
    ctx.textAlign = "center";
    ctx.font = `800 ${Math.round(H * 0.42)}px ${fonts.display}`;
    ctx.shadowColor = "#fff";
    ctx.shadowBlur = 20;
    ctx.globalAlpha = 0.55;
    ctx.fillText(String(number), W / 2, H * 0.6);
  }
  return pixels(canvas, W, H);
}

const smooth = (a: number, b: number, x: number) => {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
};

// Each tile's face, sampled nine times a cube and averaged, as the hub's face shader draws it seen square on.
export async function readFaces(built: CalendarBuilt): Promise<Faces> {
  const fonts = await loadFonts();
  const top = linear("#f3f0fb");
  const bottom = linear("#dcd6f0");
  const frostTop = linear("#f1eefc");
  const frostBottom = linear("#d6cdf5");
  const ink = linear("#2a2758");
  const one = new THREE.Color();
  const view = new THREE.Color();
  return built.tiles.map((tile) => {
    const { day } = tile;
    const shown = day.open && day.poster ? day.poster : null;
    const poster = shown ? pixels(shown.image as CanvasImageSource, 128, 160) : null;
    const words = engraving(day.number, day.day.word, !poster, fonts);
    const tint = day.open ? day.tint : linear("#8f7dff");
    const inkColour = poster ? ink : ink.clone().lerp(tint, 0.35);
    const sample = (u: number, v: number) => {
      if (poster) {
        one.copy(top).lerp(bottom, 1 - v).multiply(view.setRGB(1, 1, 1).lerp(tint, 0.08));
        const rx = (u - 0.5) * FACE.w;
        const ry = (v - 0.5) * FACE.h - WINDOW.y;
        if (Math.abs(rx) < WINDOW.w / 2 && Math.abs(ry) < WINDOW.h / 2) {
          const qu = rx / (WINDOW.w * BEYOND) + 0.5;
          const qv = ry / ((WINDOW.w / 0.8) * BEYOND) + 0.5;
          const edge = Math.min(WINDOW.w / 2 - Math.abs(rx), WINDOW.h / 2 - Math.abs(ry));
          const shade = smooth(0, 0.11, edge) * 0.5 + 0.5;
          one.setRGB(poster(qu, qv, 0), poster(qu, qv, 1), poster(qu, qv, 2), THREE.SRGBColorSpace).multiplyScalar(shade);
          one.lerp(view.copy(tint).multiplyScalar(0.55).addScalar(0.25), 0.031);
        }
      } else one.copy(frostTop).lerp(frostBottom, Math.pow(1 - v, 1.5));
      return one.lerp(inkColour, words(u, v, 3) * 0.82);
    };
    const out = new Float32Array(ACROSS * DOWN * 3);
    for (let j = 0; j < DOWN; j++)
      for (let i = 0; i < ACROSS; i++) {
        let r = 0;
        let g = 0;
        let b = 0;
        for (let a = 0; a < 3; a++)
          for (let c = 0; c < 3; c++) {
            const x = -TILE.w / 2 + (i + (a + 0.5) / 3) * CUBE;
            const y = -TILE.h / 2 + (j + (c + 0.5) / 3) * CUBE;
            const s = sample(Math.min(1, Math.max(0, x / FACE.w + 0.5)), Math.min(1, Math.max(0, y / FACE.h + 0.5)));
            r += s.r / 9;
            g += s.g / 9;
            b += s.b / 9;
          }
        out.set([r, g, b], (j * ACROSS + i) * 3);
      }
    return out;
  });
}

export const carvingKey = (built: CalendarBuilt) => {
  const span = built.place.slabSpan.value;
  const at = built.place.slab.position;
  return [span.x, span.y, at.x, at.y, built.place.titleScale].map((n) => n.toFixed(2)).join(":");
};

export function carve(built: CalendarBuilt, faces: Faces): Carving {
  const local: number[] = [];
  const size: number[] = [];
  const colour: number[] = [];
  const kind: number[] = [];
  const piece: number[] = [];
  const rise: number[] = [];
  const day: number[] = [];
  const pieces: Piece[] = [];
  const c = new THREE.Color();
  const add = (x: number, y: number, z: number, s: number, rgb: THREE.Color, k: number, r: number, d = -1) => {
    local.push(x, y, z);
    size.push(s);
    colour.push(rgb.r, rgb.g, rgb.b);
    kind.push(k);
    piece.push(pieces.length - 1);
    rise.push(r);
    day.push(d);
  };
  const begin = (k: PieceKind, index: number) => pieces.push({ kind: k, index, start: local.length / 3, count: 0 }) - 1;
  const end = (p: number) => (pieces[p].count = local.length / 3 - pieces[p].start);
  // Each block's colour varied a touch, so that a heap of one piece never reads as one flat colour.
  const vary = (hex: string, amount: number) => c.set(hex).multiplyScalar(1 + (Math.random() - 0.5) * amount);

  // The tiles: the front layer the face, its outermost ring the ceramic's own pearl; the back, ceramic.
  const light = lightHub();
  built.tiles.forEach((tile, t) => {
    const p = begin("tile", t);
    const face = faces[t];
    const ceramic = tile.day.open ? "#ebe7f6" : "#ddd6fa";
    for (let j = 0; j < DOWN; j++)
      for (let i = 0; i < ACROSS; i++) {
        const x = -TILE.w / 2 + (i + 0.5) * CUBE;
        const y = -TILE.h / 2 + (j + 0.5) * CUBE;
        const r = j / (DOWN - 1);
        const edge = i === 0 || i === ACROSS - 1 || j === 0 || j === DOWN - 1;
        if (edge) add(x, y, TILE.d / 2 - CUBE / 2, CUBE, vary(ceramic, 0.05), CERAMIC_CUBE, r);
        else add(x, y, TILE.d / 2 - CUBE / 2, CUBE, c.fromArray(face, (j * ACROSS + i) * 3), FACE_CUBE, r, tile.day.number);
        // On a light hub (a phone), the face alone: half the cubes, and the back is never seen as they fall.
        if (!light) add(x, y, -TILE.d / 2 + CUBE / 2, CUBE, vary(ceramic, 0.05), CERAMIC_CUBE, r);
      }
    end(p);
  });

  // The title: its type's front faces rasterised onto a grid in its own units (a unit is a letter's height), a block
  // about 0.08 m across in every cell they cover.
  const title = begin("title", 0);
  {
    const s = 0.08 / Math.max(0.05, built.place.titleScale);
    const geometry = built.title.geometry;
    geometry.computeBoundingBox();
    const box = geometry.boundingBox as THREE.Box3;
    const nx = Math.ceil((box.max.x - box.min.x) / s);
    const ny = Math.ceil((box.max.y - box.min.y) / s);
    const filled = new Uint8Array(nx * ny);
    const position = geometry.getAttribute("position");
    const index = geometry.getIndex();
    const triangles = (index ? index.count : position.count) / 3;
    const a = new THREE.Vector3();
    const b = new THREE.Vector3();
    const d = new THREE.Vector3();
    const n = new THREE.Vector3();
    const e = new THREE.Vector3();
    for (let t = 0; t < triangles; t++) {
      const at = (k: number) => (index ? index.getX(t * 3 + k) : t * 3 + k);
      a.fromBufferAttribute(position, at(0));
      b.fromBufferAttribute(position, at(1));
      d.fromBufferAttribute(position, at(2));
      n.subVectors(b, a).cross(e.subVectors(d, a));
      if (n.z <= 0 || n.z < n.length() * 0.7) continue;
      const area = (b.x - a.x) * (d.y - a.y) - (d.x - a.x) * (b.y - a.y);
      if (Math.abs(area) < 1e-9) continue;
      const i0 = Math.max(0, Math.floor((Math.min(a.x, b.x, d.x) - box.min.x) / s));
      const i1 = Math.min(nx - 1, Math.floor((Math.max(a.x, b.x, d.x) - box.min.x) / s));
      const j0 = Math.max(0, Math.floor((Math.min(a.y, b.y, d.y) - box.min.y) / s));
      const j1 = Math.min(ny - 1, Math.floor((Math.max(a.y, b.y, d.y) - box.min.y) / s));
      for (let j = j0; j <= j1; j++)
        for (let i = i0; i <= i1; i++) {
          const x = box.min.x + (i + 0.5) * s;
          const y = box.min.y + (j + 0.5) * s;
          const w0 = ((b.x - x) * (d.y - y) - (d.x - x) * (b.y - y)) / area;
          const w1 = ((d.x - x) * (a.y - y) - (a.x - x) * (d.y - y)) / area;
          if (w0 >= 0 && w1 >= 0 && w0 + w1 <= 1) filled[j * nx + i] = 1;
        }
    }
    for (let j = 0; j < ny; j++)
      for (let i = 0; i < nx; i++)
        if (filled[j * nx + i]) add(box.min.x + (i + 0.5) * s, box.min.y + (j + 0.5) * s, (box.min.z + box.max.z) / 2, s, vary("#f2efe9", 0.05), OTHER_CUBE, j / ny);
  }
  end(title);

  // The badges: each a five by five block of pearl, its mark a knot of the ink in the middle.
  built.badges.forEach((_, k) => {
    const p = begin("badge", k);
    const n = 5;
    const s = 0.62 / n;
    for (let j = 0; j < n; j++)
      for (let i = 0; i < n; i++) {
        const x = (i - (n - 1) / 2) * s;
        const y = (j - (n - 1) / 2) * s;
        const mark = Math.hypot(x, y) < 0.16;
        add(x, y, 0, s, mark ? c.set("#221e52") : vary(j > 2 ? "#f3f0fb" : "#e2dcf4", 0.04), OTHER_CUBE, j / (n - 1));
      }
    end(p);
  });

  // The slab in blocks of about 0.16, cream deepening to the bottom right; round it, its tan frame in blocks of 0.15.
  const slab = begin("slab", 0);
  {
    const { x: w, y: h } = built.place.slabSpan.value;
    const nx = Math.max(2, Math.round(w / 0.16));
    const ny = Math.max(2, Math.round(h / 0.16));
    const sx = w / nx;
    const sy = h / ny;
    const cream = linear("#f2ece2");
    const deep = linear("#d8cdbb");
    for (let j = 0; j < ny; j++)
      for (let i = 0; i < nx; i++) {
        const x = -w / 2 + (i + 0.5) * sx;
        const y = -h / 2 + (j + 0.5) * sy;
        const across = Math.min(1, Math.max(0, x / w - y / h + 0.5));
        add(x, y, 0, Math.min(sx, sy) * 0.98, c.copy(cream).lerp(deep, across).multiplyScalar(1 + (Math.random() - 0.5) * 0.05), OTHER_CUBE, j / ny);
      }
    const s = 0.15;
    const hx = w / 2 + 0.045;
    const hy = h / 2 + 0.045;
    const fx = Math.round((hx * 2) / s);
    const fy = Math.round((hy * 2) / s);
    for (let i = 0; i <= fx; i++) {
      const x = -hx + (i * hx * 2) / fx;
      add(x, -hy, 0.05, s, vary("#c2a77f", 0.12), OTHER_CUBE, 0);
      add(x, hy, 0.05, s, vary("#c2a77f", 0.12), OTHER_CUBE, 1);
    }
    for (let j = 1; j < fy; j++) {
      const y = -hy + (j * hy * 2) / fy;
      add(-hx, y, 0.05, s, vary("#c2a77f", 0.12), OTHER_CUBE, j / fy);
      add(hx, y, 0.05, s, vary("#c2a77f", 0.12), OTHER_CUBE, j / fy);
    }
  }
  end(slab);

  return {
    count: local.length / 3,
    local: new Float32Array(local),
    size: new Float32Array(size),
    colour: new Float32Array(colour),
    kind: new Uint8Array(kind),
    piece: new Int16Array(piece),
    rise: new Float32Array(rise),
    day: new Int16Array(day),
    pieces,
    title,
    slab,
    key: carvingKey(built)
  };
}

// Where the thank-you's cubes go, in the calendar's frame: its big lines in cubes two deep (the front layer for the
// poster cubes, the one behind for the ceramic), and the small line under them in finer ones; as many lines as the
// calendar's shape asks for, as wide as it was. Read off the type drawn on a canvas a pixel to a cube.
export type Slot = { x: number; y: number; z: number; s: number; layer: number; small: boolean };

const fontOf = (name: string) => getComputedStyle(document.documentElement).getPropertyValue(name).trim() || "Arial, sans-serif";

function cells(lines: string[], across: number, weight: number, family: string, leading = 1.08) {
  const canvas = document.createElement("canvas");
  const ctx = canvas.getContext("2d", { willReadFrequently: true }) as CanvasRenderingContext2D;
  ctx.font = `${weight} 100px ${family}`;
  const widest = Math.max(...lines.map((l) => ctx.measureText(l).width));
  const px = Math.floor((100 * across) / widest);
  const lineHeight = Math.round(px * leading);
  canvas.width = across + 8;
  canvas.height = lineHeight * lines.length + 8;
  ctx.font = `${weight} ${px}px ${family}`;
  ctx.fillStyle = "#fff";
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  lines.forEach((l, k) => ctx.fillText(l, canvas.width / 2, 4 + lineHeight * (k + 0.5)));
  const data = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
  const out: [number, number][] = [];
  for (let y = 0; y < canvas.height; y++) for (let x = 0; x < canvas.width; x++) if (data[(y * canvas.width + x) * 4 + 3] > 120) out.push([x - canvas.width / 2, canvas.height / 2 - y]);
  const h = canvas.height;
  canvas.width = canvas.height = 0;
  return { out, h };
}

export function letterSlots(centre: THREE.Vector3, width: number, height: number, fine: number): Slot[] {
  const wide = width > height * 0.9;
  const lines = wide ? ["Thanks for", "following along"] : ["Thanks", "for following", "along"];
  const small = wide ? ["30 days, 30 worlds. See you next November."] : ["30 days, 30 worlds.", "See you next November."];
  // As many cells across as there are poster cubes for the front layer (about half of them, so the cubes are chunky).
  // At least 90 across, so that even on a narrow screen (a phone held upright) each letter is a dozen cubes or more high
  // and reads; the cubes shrink to fit as they fly in.
  let across = Math.max(90, Math.round(width / CUBE));
  let big = cells(lines, across, 800, fontOf("--font-display"), wide ? 1.0 : 0.95);
  while (big.out.length > fine * 0.5 && across > 40) {
    across = Math.round(across * 0.9);
    big = cells(lines, across, 800, fontOf("--font-display"), wide ? 1.0 : 0.95);
  }
  const fineAcross = Math.round(across * 2.4);
  const below = cells(small, Math.round(fineAcross * (wide ? 0.6 : 0.8)), 600, fontOf("--font-body"), 1.3);
  // Cube sizes to fill the width, or less if that would be too tall for the height.
  let s = width / across;
  const gap = () => s * 3.5;
  const tall = () => big.h * s + gap() + (below.h * s) / 2.4;
  if (tall() > height) s *= height / tall();
  const fs = s / 2.4;
  const total = tall();
  const slots: Slot[] = [];
  const bigY = centre.y + total / 2 - (big.h * s) / 2;
  for (const [x, y] of big.out) for (let k = 0; k < 2; k++) slots.push({ x: centre.x + x * s, y: bigY + y * s, z: centre.z - k * s * 0.98, s, layer: k, small: false });
  const smallY = bigY - (big.h * s) / 2 - gap() - (below.h * fs) / 2;
  for (const [x, y] of below.out) slots.push({ x: centre.x + x * fs, y: smallY + y * fs, z: centre.z, s: fs, layer: 0, small: true });
  return slots;
}
