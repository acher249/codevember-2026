/* eslint-disable @typescript-eslint/no-explicit-any -- three's node graph is walked untyped. */
import * as THREE from "three/webgpu";
import { FACE, GAP, GRID, PLATE, TILE, type Calendar } from "../calendar/build";

// The calendar as cubes: every part of it cut into a block of small ones, each where it sat and coloured from what was
// there (a tile's front layer from its face, poster and date and all; the layers behind from the ceramic), and the
// places in the thank-you's letters they will fly to. Read off the calendar once it is built; nothing here draws.

// A tile is 16 cubes across and 20 down, three deep.
export const CUBE = TILE.w / 16;
const LAYERS = 3;
// The face's band and margins, as the calendar draws them, to read each cube's colour off the poster and the date.
const BAND = 0.27;
const MARGIN = 0.05;
const WINDOW = { w: FACE.w - MARGIN * 2, h: FACE.h - BAND - MARGIN, y: (MARGIN - BAND) / 2 };

// What a cube is: of a tile's face (poster coloured), of the ceramic behind it, or of anything else.
export const FACE_CUBE = 0;
export const CERAMIC_CUBE = 1;
export const OTHER_CUBE = 2;

// Each piece that comes away whole: a tile, the plate, the frame, the title, the line under it, the corner. Its cubes are
// a run of the list, from `start`.
export type Part = { meshes: THREE.Object3D[]; start: number; count: number; tile: number };

export type Voxels = {
  count: number;
  home: Float32Array;
  size: Float32Array;
  colour: Float32Array;
  kind: Uint8Array;
  part: Int16Array;
  // Each cube's row up from the bottom of its part, to let a block go from the bottom up.
  rise: Float32Array;
  parts: Part[];
  plate: number;
  frame: number;
  title: number;
  subtitle: number;
  corner: number;
};

const linear = new THREE.Color();
const srgb = (hex: string) => new THREE.Color(hex).convertLinearToSRGB();
const smooth = (a: number, b: number, x: number) => {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
};

// A picture's pixels, to read colours from on the CPU.
function pixels(image: CanvasImageSource, width: number, height: number) {
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d", { willReadFrequently: true }) as CanvasRenderingContext2D;
  ctx.drawImage(image, 0, 0, width, height);
  const data = ctx.getImageData(0, 0, width, height).data;
  canvas.width = canvas.height = 0;
  // uv as three samples it (flipped: v up), nearest pixel, 0..1 per channel.
  return (u: number, v: number, channel: number) => {
    const x = Math.min(width - 1, Math.max(0, Math.floor(u * width)));
    const y = Math.min(height - 1, Math.max(0, Math.floor((1 - v) * height)));
    return data[(y * width + x) * 4 + channel] / 255;
  };
}

export function buildVoxels(calendar: Calendar): Voxels {
  const home: number[] = [];
  const size: number[] = [];
  const colour: number[] = [];
  const kind: number[] = [];
  const part: number[] = [];
  const rise: number[] = [];
  const parts: Part[] = [];
  const add = (x: number, y: number, z: number, s: number, rgb: THREE.Color, k: number, r: number) => {
    home.push(x, y, z);
    size.push(s);
    colour.push(rgb.r, rgb.g, rgb.b);
    kind.push(k);
    part.push(parts.length);
    rise.push(r);
  };
  const begin = (meshes: THREE.Object3D[], tile = -1) => parts.push({ meshes, start: home.length / 3, count: 0, tile }) - 1;
  const end = (index: number) => (parts[index].count = home.length / 3 - parts[index].start);
  // A little of each block's colour varied, so a pile of one part never reads as one flat colour.
  const vary = (hex: string, amount: number) => {
    const c = new THREE.Color(hex);
    const f = 1 + (Math.random() - 0.5) * amount;
    return c.multiplyScalar(f);
  };

  // The tiles: the front layer coloured as the face is drawn there, three samples across each cube averaged, in sRGB and
  // then made linear; the two layers behind the ceramic's colour.
  const ink = srgb("#2a2758");
  const frost = srgb("#8f7dff").lerp(ink.clone(), 0.65);
  for (const tile of calendar.tiles) {
    const index = begin([tile.body, tile.face], tile.number - 1);
    const poster = tile.poster ? pixels(tile.poster.image as CanvasImageSource, 160, 200) : null;
    const words = pixels(tile.words.image as CanvasImageSource, 256, Math.round((256 * FACE.h) / FACE.w));
    const top = srgb("#f3f0fb");
    const bottom = srgb("#dcd6f0");
    const sample = (u: number, v: number, out: THREE.Color) => {
      const lx = (u - 0.5) * FACE.w;
      const ly = (v - 0.5) * FACE.h;
      out.copy(top).lerp(bottom, 1 - v);
      if (poster) {
        const rx = lx;
        const ry = ly - WINDOW.y;
        if (Math.abs(rx) < WINDOW.w / 2 && Math.abs(ry) < WINDOW.h / 2) {
          const qu = rx / (WINDOW.w * 1.15) + 0.5;
          const qv = ry / ((WINDOW.w / 0.8) * 1.15) + 0.5;
          const edge = Math.min(WINDOW.w / 2 - Math.abs(rx), WINDOW.h / 2 - Math.abs(ry));
          const shade = smooth(0, 0.08, edge) * 0.45 + 0.55;
          out.setRGB(poster(qu, qv, 0) * shade, poster(qu, qv, 1) * shade, poster(qu, qv, 2) * shade);
        }
      } else out.copy(srgb("#f1eefc")).lerp(srgb("#d6cdf5"), Math.pow(1 - v, 1.5));
      const a = words(u, v, 3) * 0.82;
      out.lerp(poster ? ink : frost, a);
      return out;
    };
    const sum = new THREE.Color();
    const one = new THREE.Color();
    const ceramic = tile.open ? "#ece8f6" : "#d9d0fa";
    for (let j = 0; j < 20; j++) {
      for (let i = 0; i < 16; i++) {
        const x = tile.centre.x - TILE.w / 2 + (i + 0.5) * CUBE;
        const y = tile.centre.y - TILE.h / 2 + (j + 0.5) * CUBE;
        sum.setRGB(0, 0, 0);
        for (let a = 0; a < 3; a++)
          for (let b = 0; b < 3; b++) {
            const u = ((x + ((a - 1) * CUBE) / 3 - tile.centre.x) / FACE.w) + 0.5;
            const v = ((y + ((b - 1) * CUBE) / 3 - tile.centre.y) / FACE.h) + 0.5;
            sample(Math.min(1, Math.max(0, u)), Math.min(1, Math.max(0, v)), one);
            sum.r += one.r / 9;
            sum.g += one.g / 9;
            sum.b += one.b / 9;
          }
        linear.setRGB(sum.r, sum.g, sum.b, THREE.SRGBColorSpace);
        add(x, y, TILE.d - CUBE / 2, CUBE, linear, FACE_CUBE, j);
        for (let k = 1; k < LAYERS; k++) add(x, y, TILE.d - (k + 0.5) * CUBE, CUBE, vary(ceramic, 0.06), CERAMIC_CUBE, j);
      }
    }
    end(index);
  }

  // The plate, in bigger blocks one deep, and its frame in bigger still round the edge.
  const plate = begin([calendar.plate]);
  {
    const across = 62;
    const s = PLATE.w / across;
    const down = Math.round(PLATE.h / s);
    const sy = PLATE.h / down;
    for (let j = 0; j < down; j++)
      for (let i = 0; i < across; i++) add(-PLATE.w / 2 + (i + 0.5) * s, -PLATE.h / 2 + (j + 0.5) * sy, -PLATE.d / 2, Math.min(s, sy) * 0.98, vary("#e9cfa6", 0.1), OTHER_CUBE, j);
  }
  end(plate);
  const frame = begin([calendar.frame]);
  {
    const s = 0.22;
    const hx = (PLATE.w + 0.09) / 2;
    const hy = (PLATE.h + 0.09) / 2;
    const nx = Math.round((hx * 2) / s);
    const ny = Math.round((hy * 2) / s);
    for (let i = 0; i <= nx; i++) {
      const x = -hx + (i * hx * 2) / nx;
      add(x, -hy, -0.07, s, vary("#c99a62", 0.12), OTHER_CUBE, 0);
      add(x, hy, -0.07, s, vary("#c99a62", 0.12), OTHER_CUBE, ny);
    }
    for (let j = 1; j < ny; j++) {
      const y = -hy + (j * hy * 2) / ny;
      add(-hx, y, -0.07, s, vary("#c99a62", 0.12), OTHER_CUBE, j);
      add(hx, y, -0.07, s, vary("#c99a62", 0.12), OTHER_CUBE, j);
    }
  }
  end(frame);

  // The title: its type's front faces rasterised onto a grid, a cube in every cell they cover.
  const title = begin([calendar.title]);
  {
    const s = 0.075;
    const geometry = calendar.title.geometry;
    geometry.computeBoundingBox();
    const box = geometry.boundingBox as THREE.Box3;
    const nx = Math.ceil((box.max.x - box.min.x) / s);
    const ny = Math.ceil((box.max.y - box.min.y) / s);
    const filled = new Uint8Array(nx * ny);
    const p = geometry.getAttribute("position");
    const idx = geometry.getIndex();
    const triangles = idx ? idx.count / 3 : p.count / 3;
    const a = new THREE.Vector3();
    const b = new THREE.Vector3();
    const c = new THREE.Vector3();
    const n = new THREE.Vector3();
    for (let t = 0; t < triangles; t++) {
      const at = (k: number) => (idx ? idx.getX(t * 3 + k) : t * 3 + k);
      a.fromBufferAttribute(p, at(0));
      b.fromBufferAttribute(p, at(1));
      c.fromBufferAttribute(p, at(2));
      n.subVectors(b, a).cross(c.clone().sub(a));
      if (n.z <= 0 || n.z < n.length() * 0.7) continue;
      const area = (b.x - a.x) * (c.y - a.y) - (c.x - a.x) * (b.y - a.y);
      if (Math.abs(area) < 1e-9) continue;
      const i0 = Math.max(0, Math.floor((Math.min(a.x, b.x, c.x) - box.min.x) / s));
      const i1 = Math.min(nx - 1, Math.floor((Math.max(a.x, b.x, c.x) - box.min.x) / s));
      const j0 = Math.max(0, Math.floor((Math.min(a.y, b.y, c.y) - box.min.y) / s));
      const j1 = Math.min(ny - 1, Math.floor((Math.max(a.y, b.y, c.y) - box.min.y) / s));
      for (let j = j0; j <= j1; j++)
        for (let i = i0; i <= i1; i++) {
          const x = box.min.x + (i + 0.5) * s;
          const y = box.min.y + (j + 0.5) * s;
          const w0 = ((b.x - x) * (c.y - y) - (c.x - x) * (b.y - y)) / area;
          const w1 = ((c.x - x) * (a.y - y) - (a.x - x) * (c.y - y)) / area;
          if (w0 >= 0 && w1 >= 0 && w0 + w1 <= 1) filled[j * nx + i] = 1;
        }
    }
    const o = calendar.title.position;
    for (let j = 0; j < ny; j++)
      for (let i = 0; i < nx; i++) if (filled[j * nx + i]) add(o.x + box.min.x + (i + 0.5) * s, o.y + box.min.y + (j + 0.5) * s, o.z + 0.05, s, vary("#efe7d6", 0.06), OTHER_CUBE, j);
  }
  end(title);

  // The flat type, the line under the title and the corner, cut from their canvases wherever the ink is.
  const flat = (mesh: THREE.Mesh, map: THREE.Texture, w: number, h: number, s: number, hex: string) => {
    const read = pixels(map.image as CanvasImageSource, Math.round(w / s) * 2, Math.round(h / s) * 2);
    const nx = Math.round(w / s);
    const ny = Math.round(h / s);
    for (let j = 0; j < ny; j++)
      for (let i = 0; i < nx; i++)
        if (read((i + 0.5) / nx, (j + 0.5) / ny, 3) > 0.45) add(mesh.position.x - w / 2 + (i + 0.5) * s, mesh.position.y - h / 2 + (j + 0.5) * s, mesh.position.z + s / 2, s, vary(hex, 0.05), OTHER_CUBE, j);
  };
  const subtitle = begin([calendar.subtitle]);
  flat(calendar.subtitle, findMap(calendar.subtitle), 7, 0.875, 0.026, "#a6a3ad");
  end(subtitle);
  const corner = begin([calendar.corner]);
  flat(calendar.corner, findMap(calendar.corner), 1.5, 1.5, 0.04, "#5a4a36");
  end(corner);

  return {
    count: home.length / 3,
    home: new Float32Array(home),
    size: new Float32Array(size),
    colour: new Float32Array(colour),
    kind: new Uint8Array(kind),
    part: new Int16Array(part),
    rise: new Float32Array(rise),
    parts,
    plate,
    frame,
    title,
    subtitle,
    corner
  };
}

// The canvas texture a flat sign was drawn from, found in its material's node graph.
function findMap(mesh: THREE.Mesh): THREE.Texture {
  let found: THREE.Texture | null = null;
  const seen = new Set<unknown>();
  const walk = (node: any) => {
    if (!node || typeof node !== "object" || seen.has(node) || found) return;
    seen.add(node);
    if (node.isTextureNode && node.value?.isTexture) {
      found = node.value;
      return;
    }
    for (const key of Object.keys(node)) {
      const v = node[key];
      if (Array.isArray(v)) v.forEach(walk);
      else if (v && typeof v === "object" && (v.isNode || key === "node" || key === "aNode" || key === "bNode")) walk(v);
    }
  };
  walk((mesh.material as any).colorNode);
  return found as unknown as THREE.Texture;
}

// Where the thank-you's cubes go: its two big lines in cubes as large as a tile's, two deep, and the small line under
// them in finer ones, read off the type drawn on a canvas a pixel to a cube. Sorted left to right.
export type Slot = { x: number; y: number; z: number; s: number; small: boolean };

const displayFont = () => getComputedStyle(document.documentElement).getPropertyValue("--font-display").trim() || "Arial, sans-serif";
const bodyFont = () => getComputedStyle(document.documentElement).getPropertyValue("--font-body").trim() || "Arial, sans-serif";

function cells(lines: string[], across: number, weight: number, family: string) {
  const canvas = document.createElement("canvas");
  const ctx = canvas.getContext("2d", { willReadFrequently: true }) as CanvasRenderingContext2D;
  ctx.font = `${weight} 100px ${family}`;
  const widest = Math.max(...lines.map((l) => ctx.measureText(l).width));
  const px = Math.floor((100 * across) / widest);
  const lineHeight = Math.round(px * 1.12);
  canvas.width = across + 8;
  canvas.height = lineHeight * lines.length + 8;
  ctx.font = `${weight} ${px}px ${family}`;
  ctx.fillStyle = "#fff";
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  lines.forEach((l, k) => ctx.fillText(l, canvas.width / 2, 4 + lineHeight * (k + 0.55)));
  const data = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
  const out: [number, number][] = [];
  for (let y = 0; y < canvas.height; y++) for (let x = 0; x < canvas.width; x++) if (data[(y * canvas.width + x) * 4 + 3] > 120) out.push([x - canvas.width / 2, canvas.height / 2 - y]);
  const h = canvas.height;
  canvas.width = canvas.height = 0;
  return { out, h };
}

export function letterSlots(): Slot[] {
  const slots: Slot[] = [];
  const big = cells(["Thanks for", "following along"], 176, 800, displayFont());
  const centreY = 2.0;
  for (const [x, y] of big.out)
    for (let k = 0; k < 2; k++) slots.push({ x: 0.2 + x * CUBE, y: centreY + y * CUBE, z: 0.7 - k * CUBE, s: CUBE, small: false });
  const s = 0.032;
  const small = cells(["30 days, 30 worlds. See you next November."], 330, 600, bodyFont());
  const smallY = centreY - (big.h / 2) * CUBE - 0.55;
  for (const [x, y] of small.out) slots.push({ x: 0.2 + x * s, y: smallY + y * s, z: 0.7, s, small: true });
  return slots.sort((a, b) => a.x - b.x);
}

export const CALENDAR_EDGES = { x0: -GRID.w / 2, y0: -GRID.h / 2, step: TILE.w + GAP, stepY: TILE.h + GAP };
