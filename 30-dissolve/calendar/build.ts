/* eslint-disable @typescript-eslint/no-explicit-any -- TSL's node types do not model every operator. */
import * as THREE from "three/webgpu";
import { Fn, abs, color, exp, float, length, max, min, mix, pow, smoothstep, texture, uv, vec2, vec3, vec4 } from "three/tsl";
import { RoundedBoxGeometry } from "three/addons/geometries/RoundedBoxGeometry.js";
import { TextGeometry } from "three/addons/geometries/TextGeometry.js";
import { FontLoader } from "three/addons/loaders/FontLoader.js";
import { days } from "../../shared/days";
import TYPE from "../../shared/hub/spaces/codevember-type.json";

// The Codevember calendar as it stands in the hub's 3D view, rebuilt here as a thing of its own so it can come apart: a
// tan plate in a rounded frame, thirty ceramic tiles over it in rows of eight (each with its date and word across the top
// and the day's poster through a window), the title in real type above, and the days left in its corner. Every version of
// Dissolve builds this and then takes it to pieces its own way. Units: a tile is 1 across.

export const TILE = { w: 1, h: 1.25, d: 0.3, radius: 0.08 };
export const GAP = 0.14;
export const COLUMNS = 8;
export const ROWS = 4;
export const GRID = { w: COLUMNS * TILE.w + (COLUMNS - 1) * GAP, h: ROWS * TILE.h + (ROWS - 1) * GAP };
export const PLATE = { w: GRID.w + 0.9, h: GRID.h + 0.7, d: 0.16 };
// The face, a little inside the tile; the band across its top for the date; the window under it.
export const FACE = { w: TILE.w - 0.03, h: TILE.h - 0.03, corner: 0.065 };
const BAND = 0.27;
const MARGIN = 0.05;
const WINDOW = { w: FACE.w - MARGIN * 2, h: FACE.h - BAND - MARGIN, y: (MARGIN - BAND) / 2 };
const INK = "#2a2758";
const UNOPENED = "#8f7dff";

export type CalendarTile = {
  number: number;
  word: string;
  open: boolean;
  column: number;
  row: number;
  // Where the tile's face is, in the calendar's own frame (the group's), and the tile's body and face.
  centre: THREE.Vector3;
  body: THREE.Mesh;
  face: THREE.Mesh;
  poster: THREE.Texture | null;
  words: THREE.Texture;
  // The face's colour at a point on it (uv 0..1), for anything that wants to carry the tile's picture away with it.
  faceColour: (p: any) => any;
};

export type Calendar = {
  group: THREE.Group;
  plate: THREE.Mesh;
  frame: THREE.Mesh;
  title: THREE.Mesh;
  subtitle: THREE.Mesh;
  corner: THREE.Mesh;
  tiles: CalendarTile[];
  // Every material and geometry made here, to let go of.
  dispose: () => void;
};

const fontFamilies = () => {
  const style = getComputedStyle(document.documentElement);
  return { display: style.getPropertyValue("--font-display").trim() || "Arial, sans-serif", body: style.getPropertyValue("--font-body").trim() || "Arial, sans-serif" };
};

export async function loadFonts() {
  const f = fontFamilies();
  await Promise.all([document.fonts.load(`800 100px ${f.display}`, "Thanks 0123456789"), document.fonts.load(`700 20px ${f.body}`, "FOLD MELT")]).catch(() => {});
  return f;
}

export function canvasTexture(width: number, height: number, draw: (ctx: CanvasRenderingContext2D) => void) {
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d");
  if (ctx) draw(ctx);
  const map = new THREE.CanvasTexture(canvas);
  map.colorSpace = THREE.SRGBColorSpace;
  map.anisotropy = 8;
  return map;
}

// The date and word across a tile's top band, and for a day without a poster its numeral large and soft in the middle;
// white on clear, read as how much ink.
function wordsTexture(number: number, word: string, open: boolean, fonts: { display: string; body: string }) {
  const W = 512;
  const H = Math.round((W * FACE.h) / FACE.w);
  const px = W / FACE.w;
  return canvasTexture(W, H, (ctx) => {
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
    ctx.letterSpacing = `${Math.round(band * 0.02)}px`;
    ctx.font = `700 ${size}px ${fonts.body}`;
    const wide = ctx.measureText(word.toUpperCase()).width;
    if (wide > room) size = Math.floor((size * room) / wide);
    ctx.font = `700 ${size}px ${fonts.body}`;
    ctx.globalAlpha = 0.78;
    ctx.fillText(word.toUpperCase(), W - inset, band * 0.58);
    ctx.globalAlpha = 1;
    if (!open) {
      ctx.textAlign = "center";
      ctx.letterSpacing = "0px";
      ctx.font = `800 ${Math.round(H * 0.42)}px ${fonts.display}`;
      ctx.shadowColor = "#fff";
      ctx.shadowBlur = 28;
      ctx.globalAlpha = 0.55;
      ctx.fillText(String(number), W / 2, H * 0.6);
    }
  });
}

// Lines of text on a clear ground, for a flat sign: `lines` each with its size (a share of the canvas height) and weight.
export function textTexture(lines: { text: string; size: number; weight?: number; family?: "display" | "body"; alpha?: number }[], width = 2048, height = 512, fonts = fontFamilies()) {
  return canvasTexture(width, height, (ctx) => {
    ctx.fillStyle = "#fff";
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    const total = lines.reduce((a, l) => a + l.size * 1.15, 0);
    let y = (height - total * height) / 2;
    for (const l of lines) {
      const px = l.size * height;
      ctx.font = `${l.weight ?? 800} ${Math.round(px)}px ${l.family === "body" ? fonts.body : fonts.display}`;
      ctx.globalAlpha = l.alpha ?? 1;
      ctx.fillText(l.text, width / 2, y + px * 0.575);
      y += px * 1.15;
    }
  });
}

// Points spread over drawn text, as many as asked, each with where it is (x, y in the given `width` across, centred) for
// particles to gather into. Read from a canvas's alpha, so any line of type will do.
export function textPoints(lines: { text: string; size: number; weight?: number; family?: "display" | "body" }[], count: number, width: number, fonts = fontFamilies()) {
  const W = 1024;
  const H = 256;
  const canvas = document.createElement("canvas");
  canvas.width = W;
  canvas.height = H;
  const ctx = canvas.getContext("2d", { willReadFrequently: true }) as CanvasRenderingContext2D;
  ctx.fillStyle = "#fff";
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  const total = lines.reduce((a, l) => a + l.size * 1.15, 0);
  let y = (H - total * H) / 2;
  for (const l of lines) {
    const px = l.size * H;
    ctx.font = `${l.weight ?? 800} ${Math.round(px)}px ${l.family === "body" ? fonts.body : fonts.display}`;
    ctx.fillText(l.text, W / 2, y + px * 0.575);
    y += px * 1.15;
  }
  const data = ctx.getImageData(0, 0, W, H).data;
  const inked: number[] = [];
  for (let i = 0; i < W * H; i++) if (data[i * 4 + 3] > 128) inked.push(i);
  canvas.width = canvas.height = 0;
  const out = new Float32Array(count * 2);
  const scale = width / W;
  for (let k = 0; k < count; k++) {
    const i = inked.length ? inked[Math.floor(Math.random() * inked.length)] : 0;
    out[k * 2] = ((i % W) + Math.random() - W / 2) * scale;
    out[k * 2 + 1] = (H / 2 - Math.floor(i / W) - Math.random()) * scale;
  }
  return out;
}

const roundRect = (p: any, half: any, radius: number) => {
  const q = abs(p).sub(half).add(radius) as any;
  return length(max(q, 0)).add(min(max(q.x, q.y), 0)).sub(radius) as any;
};

// A tile's face as the hub draws it, simplified: a pearly ceramic frame round a window onto the poster (a day still to
// come frosted all over), the date engraved in ink with a lit lip, the edge faintly in the day's colour.
function faceColourOf(poster: THREE.Texture | null, words: THREE.Texture, open: boolean, tintHex: string) {
  const tint = color(tintHex) as any;
  return (p: any) => {
    const local = p.sub(0.5).mul(vec2(FACE.w, FACE.h)) as any;
    const frame = mix(color("#f3f0fb"), color("#dcd6f0"), p.y.oneMinus()).mul(mix(vec3(1), tint, 0.08)) as any;
    const rel = local.sub(vec2(0, WINDOW.y)) as any;
    const half = vec2(WINDOW.w / 2, WINDOW.h / 2);
    let rgb: any = frame;
    if (open && poster) {
      const inWindow = abs(rel.x).lessThan(half.x).and(abs(rel.y).lessThan(half.y)) as any;
      // The poster (4:5) a little larger than the window, so the frame crops it as the hub's does.
      const q = rel.div(vec2(WINDOW.w, WINDOW.w / 0.8).mul(1.15)).add(0.5) as any;
      let view: any = texture(poster, q).rgb;
      const edge = min(half.x.sub(abs(rel.x)), half.y.sub(abs(rel.y))) as any;
      view = view.mul(smoothstep(float(0), float(0.08), edge).mul(0.45).add(0.55));
      const streak = exp(pow(p.x.mul(0.8).add(p.y.mul(0.45)).sub(0.62), 2).div(-0.006)) as any;
      view = view.add(vec3(1, 0.98, 0.95).mul(streak.mul(0.08)));
      rgb = inWindow.select(view, frame);
    } else rgb = mix(color("#f1eefc"), color("#d6cdf5"), p.y.oneMinus().pow(1.5));
    const nudge = vec2(0.0025, -0.002);
    const ink = texture(words, p).a as any;
    const lip = texture(words, p.add(nudge)).a.sub(texture(words, p.sub(nudge)).a) as any;
    const inkColour = open ? color(INK) : mix(color(INK), color(UNOPENED), 0.35);
    rgb = mix(rgb, inkColour, ink.mul(0.82)).add(lip.mul(0.12));
    const fromEdge = min(min(p.x, p.x.oneMinus()).mul(FACE.w), min(p.y, p.y.oneMinus()).mul(FACE.h)) as any;
    return rgb.add(tint.mul(exp(fromEdge.div(-0.022)).mul(0.12))) as any;
  };
}

// The inside of a face's rounded corners, for cutting it out: 1 inside.
export const insideFace = (p: any) => roundRect(p.sub(0.5).mul(vec2(FACE.w, FACE.h)), vec2(FACE.w / 2, FACE.h / 2), FACE.corner).lessThan(0) as any;

// Each day's colour, for the edge of its tile and anything made of it.
const TINTS = ["#7fb24a", "#8fb3d9", "#9a6cff", "#d9463f", "#5c8a3a", "#c9a24a", "#f08a3c", "#c9a86a", "#9aa0b0", "#d9a440", "#b4532a", "#c8b49a", "#6b8a4a", "#d0b060", "#d9a066", "#58c08a", "#3fa0a0", "#d94a4a", "#b08a6a", "#5a80c8", "#c060ff", "#5ac0b0", "#ff7a3a", "#d0b080", "#a0a0a8", "#4ab0e0", "#8a8070", "#e0a030", "#8f7dff", "#8f7dff"];

export async function buildCalendar(): Promise<Calendar> {
  const fonts = await loadFonts();
  const loader = new THREE.TextureLoader();
  const geometries: THREE.BufferGeometry[] = [];
  const materials: THREE.Material[] = [];
  const textures: THREE.Texture[] = [];
  const group = new THREE.Group();

  const list = days.slice(0, 30);
  // In development every built day has a poster on disk even if not yet launched; a day without one shows frosted.
  const posters = await Promise.all(
    list.map(
      (d) =>
        new Promise<THREE.Texture | null>((resolve) => {
          if (d.day >= 29) return resolve(null);
          loader.load(
            `/codevember/${String(d.day).padStart(2, "0")}-${d.word.toLowerCase()}.jpg`,
            (t) => {
              t.colorSpace = THREE.SRGBColorSpace;
              t.anisotropy = 8;
              textures.push(t);
              resolve(t);
            },
            undefined,
            () => resolve(null)
          );
        })
    )
  );

  // The plate and its frame.
  const plateMaterial = new THREE.MeshStandardNodeMaterial({ color: "#e9cfa6", roughness: 0.7 });
  const plateGeometry = new RoundedBoxGeometry(PLATE.w, PLATE.h, PLATE.d, 4, 0.08);
  const plate = new THREE.Mesh(plateGeometry, plateMaterial);
  plate.position.z = -PLATE.d / 2;
  plate.receiveShadow = true;
  const frameShape = new THREE.Shape();
  const rounded = (path: THREE.Path, w: number, h: number, r: number) => {
    path.moveTo(-w / 2 + r, -h / 2);
    path.lineTo(w / 2 - r, -h / 2);
    path.quadraticCurveTo(w / 2, -h / 2, w / 2, -h / 2 + r);
    path.lineTo(w / 2, h / 2 - r);
    path.quadraticCurveTo(w / 2, h / 2, w / 2 - r, h / 2);
    path.lineTo(-w / 2 + r, h / 2);
    path.quadraticCurveTo(-w / 2, h / 2, -w / 2, h / 2 - r);
    path.lineTo(-w / 2, -h / 2 + r);
    path.quadraticCurveTo(-w / 2, -h / 2, -w / 2 + r, -h / 2);
    return path;
  };
  rounded(frameShape, PLATE.w + 0.3, PLATE.h + 0.3, 0.22);
  frameShape.holes.push(rounded(new THREE.Path(), PLATE.w - 0.12, PLATE.h - 0.12, 0.08));
  const frameGeometry = new THREE.ExtrudeGeometry(frameShape, { depth: 0.2, bevelEnabled: true, bevelThickness: 0.03, bevelSize: 0.03, bevelSegments: 3, curveSegments: 12 });
  frameGeometry.translate(0, 0, -0.18);
  const frameMaterial = new THREE.MeshStandardNodeMaterial({ color: "#c99a62", roughness: 0.55 });
  const frame = new THREE.Mesh(frameGeometry, frameMaterial);
  frame.castShadow = frame.receiveShadow = true;
  group.add(plate, frame);
  geometries.push(plateGeometry, frameGeometry);
  materials.push(plateMaterial, frameMaterial);

  // The tiles.
  const bodyGeometry = new RoundedBoxGeometry(TILE.w, TILE.h, TILE.d, 4, TILE.radius);
  const faceGeometry = new THREE.PlaneGeometry(FACE.w, FACE.h);
  geometries.push(bodyGeometry, faceGeometry);
  const bodyMaterial = new THREE.MeshPhysicalNodeMaterial({ color: "#ece8f6", roughness: 0.35, clearcoat: 0.6, clearcoatRoughness: 0.2 });
  const frostMaterial = new THREE.MeshPhysicalNodeMaterial({ color: "#d9d0fa", roughness: 0.3, clearcoat: 0.6, clearcoatRoughness: 0.2 });
  materials.push(bodyMaterial, frostMaterial);
  const tiles: CalendarTile[] = list.map((d, index) => {
    const column = index % COLUMNS;
    const row = Math.floor(index / COLUMNS);
    const open = !!posters[index];
    const words = wordsTexture(d.day, d.word, open, fonts);
    textures.push(words);
    const centre = new THREE.Vector3(-GRID.w / 2 + TILE.w / 2 + column * (TILE.w + GAP), GRID.h / 2 - TILE.h / 2 - row * (TILE.h + GAP), TILE.d + 0.002);
    const body = new THREE.Mesh(bodyGeometry, open ? bodyMaterial : frostMaterial);
    body.position.set(centre.x, centre.y, TILE.d / 2);
    body.castShadow = body.receiveShadow = true;
    const faceColour = faceColourOf(posters[index], words, open, TINTS[index]);
    const faceMaterial = new THREE.MeshBasicNodeMaterial({ alphaTest: 0.5 });
    faceMaterial.colorNode = Fn(() => vec4(faceColour(uv()), 1))() as any;
    faceMaterial.opacityNode = insideFace(uv()).select(float(1), float(0)) as any;
    materials.push(faceMaterial);
    const face = new THREE.Mesh(faceGeometry, faceMaterial);
    face.position.copy(centre);
    group.add(body, face);
    return { number: d.day, word: d.word, open, column, row, centre, body, face, poster: posters[index], words, faceColour };
  });

  // The title, in the site's display face with depth, and the line under it.
  const font = new FontLoader().parse(TYPE as any);
  const titleGeometry = new TextGeometry("Codevember", { font, size: 1.5, depth: 0.09, curveSegments: 6, bevelEnabled: true, bevelThickness: 0.012, bevelSize: 0.01, bevelSegments: 2 });
  titleGeometry.computeBoundingBox();
  const titleMaterial = new THREE.MeshStandardNodeMaterial({ color: "#efe7d6", roughness: 0.45 });
  const title = new THREE.Mesh(titleGeometry, titleMaterial);
  title.position.set(-GRID.w / 2 + 0.05, PLATE.h / 2 + 0.95, 0.1);
  title.castShadow = true;
  geometries.push(titleGeometry);
  materials.push(titleMaterial);
  const sub = textTexture(
    [
      { text: "One word, one real-time 3D experience, every day of November 2026.", size: 0.2, weight: 500, family: "body" },
      { text: "WebGPU, shaders, light you can grab.", size: 0.2, weight: 500, family: "body" }
    ],
    2048,
    256,
    fonts
  );
  sub.colorSpace = THREE.SRGBColorSpace;
  const subMaterial = new THREE.MeshBasicNodeMaterial({ transparent: true, depthWrite: false });
  subMaterial.colorNode = vec4(color("#a6a3ad"), texture(sub, uv()).a.mul(0.9)) as any;
  const subGeometry = new THREE.PlaneGeometry(7, 0.875);
  const subtitle = new THREE.Mesh(subGeometry, subMaterial);
  // Left-aligned under the title: the text is centred on its canvas, so the plane sits right of the title's start.
  subtitle.position.set(-GRID.w / 2 + 0.05 + 3.5 - 0.3, PLATE.h / 2 + 0.5, 0.05);
  textures.push(sub);
  geometries.push(subGeometry);
  materials.push(subMaterial);

  // The corner: today is the last day.
  const cornerTexture = textTexture(
    [
      { text: "30", size: 0.62, weight: 800 },
      { text: "THE LAST DAY", size: 0.16, weight: 700, family: "body", alpha: 0.75 }
    ],
    512,
    512,
    fonts
  );
  const cornerMaterial = new THREE.MeshBasicNodeMaterial({ transparent: true, depthWrite: false });
  cornerMaterial.colorNode = vec4(color("#5a4a36"), texture(cornerTexture, uv()).a.mul(0.85)) as any;
  const cornerGeometry = new THREE.PlaneGeometry(1.5, 1.5);
  const corner = new THREE.Mesh(cornerGeometry, cornerMaterial);
  corner.position.set(GRID.w / 2 - 0.65, -GRID.h / 2 + 0.7, 0.01);
  textures.push(cornerTexture);
  geometries.push(cornerGeometry);
  materials.push(cornerMaterial);
  group.add(title, subtitle, corner);

  return {
    group,
    plate,
    frame,
    title,
    subtitle,
    corner,
    tiles,
    dispose: () => {
      geometries.forEach((g) => g.dispose());
      materials.forEach((m) => m.dispose());
      textures.forEach((t) => t.dispose());
    }
  };
}
