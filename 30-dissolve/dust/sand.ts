/* eslint-disable @typescript-eslint/no-explicit-any -- TSL's node types do not model every operator. */
import * as THREE from "three/webgpu";
import { Fn, If, PI, clamp, color, cos, cross, dot, exp, float, instanceIndex, instancedArray, int, length, max, min, mix, mx_noise_float, normalize, positionGeometry, positionWorld, pow, sin, smoothstep, step, texture, uniform, uv, varying, vec2, vec3, vec4 } from "three/tsl";
import { lehmer } from "../../shared/engine/random";
import type { CalendarBuilt } from "../../shared/hub/spaces/calendar";
import { textPoints } from "../calendar/build";
import { lightHub } from "../../shared/hub/budget";

// The real calendar turned to sand. It is cut into pieces that each crumble on their own: the thirty tiles, the title,
// each badge, and the slab with its frame and the weekdays on it. A piece starts going from a point on its edge, and from
// then on its front eats across it, ragged with noise, a thin bright rim on what is left. Each piece's front is measured
// in its own frame (a tile's pivot, the title's type, the month itself for the slab), so a tile can rise and tip under the
// pointer and still break where it should. The same sum frees each grain in a compute pass, so a grain leaves exactly as
// the surface it sat in goes, then rides a soft curl-noise wind, gathers into the thank-you, or flies home to be laid
// down again as the front runs backward.

// Sizes as the hub has them (calendar.tsx), in the month's own units: a tile is 1 across.
const TILE = { w: 1, h: 1.25, d: 0.3 };
const FACE = { w: TILE.w - 0.03, h: TILE.h - 0.03 };
const BADGE = 0.62;

export const TITLE_PIECE = 30;
export const BADGE_PIECE = 31;
export const SLAB_PIECE = 34;
export const PIECES = 35;
// The body of a tile goes a hair after its face, so for a moment its broken face shows as a ledge of ceramic.
export const BODY_LAG = 0.05;

// Fewer on a phone or a small machine (the hub's own test, budget.ts): about 70k rather than 157k.
const LIGHT = lightHub();
const SHARE = LIGHT ? 0.45 : 1;
const PER_TILE = Math.round(3200 * SHARE);
const ON_TITLE = Math.round(6000 * SHARE);
const PER_BADGE = Math.round(1800 * SHARE);
const ON_SLAB = Math.round(48000 * SHARE);
const ON_FRAME = Math.round(9000 * SHARE);

export const MESSAGE_WIDTH = 7.6;
type Line = { text: string; size: number; weight: number; family: "display" | "body"; share: number };
// The thank-you laid out two ways: in two lines for a wide screen, and in five for a tall one, so its letters can be
// larger there. Each line's size is a share of the canvas's height, and its share of the grains is set rather than left
// to its ink, so the small lines get enough to read.
const WIDE: Line[] = [
  { text: "Thanks for following along", size: 0.2, weight: 800, family: "display", share: 0.7 },
  { text: "30 days, 30 worlds. See you next November.", size: 0.09, weight: 700, family: "body", share: 0.3 }
];
const TALL: Line[] = [
  { text: "Thanks", size: 0.15, weight: 800, family: "display", share: 0.19 },
  { text: "for following", size: 0.15, weight: 800, family: "display", share: 0.3 },
  { text: "along", size: 0.15, weight: 800, family: "display", share: 0.19 },
  { text: "30 days, 30 worlds.", size: 0.07, weight: 700, family: "body", share: 0.14 },
  { text: "See you next November.", size: 0.07, weight: 700, family: "body", share: 0.18 }
];

// Points over the message's letters, MESSAGE_WIDTH across the canvas and centred, read from type drawn large enough that
// each stroke is sampled finely. Also how far its ink reaches, half across and half high.
function messagePoints(lines: Line[], W: number, H: number, count: number) {
  const canvas = document.createElement("canvas");
  canvas.width = W;
  canvas.height = H;
  const ctx = canvas.getContext("2d", { willReadFrequently: true }) as CanvasRenderingContext2D;
  const style = getComputedStyle(document.documentElement);
  const families: Record<string, string> = { display: style.getPropertyValue("--font-display").trim() || "Arial, sans-serif", body: style.getPropertyValue("--font-body").trim() || "Arial, sans-serif" };
  ctx.fillStyle = "#fff";
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  const total = lines.reduce((a, l) => a + l.size * 1.2, 0);
  let y = (H - total * H) / 2;
  const bands: number[] = [];
  for (const l of lines) {
    const px = l.size * H;
    ctx.font = `${l.weight} ${Math.round(px)}px ${families[l.family]}`;
    ctx.fillText(l.text, W / 2, y + px * 0.6);
    y += px * 1.2;
    bands.push(y);
  }
  const data = ctx.getImageData(0, 0, W, H).data;
  canvas.width = canvas.height = 0;
  const inked: number[][] = lines.map(() => []);
  for (let i = 0; i < W * H; i++) if (data[i * 4 + 3] > 140) inked[bands.findIndex((b) => Math.floor(i / W) < b)]?.push(i);
  const scale = MESSAGE_WIDTH / W;
  const out = new Float32Array(count * 2);
  const half = { x: 0, y: 0 };
  for (let k = 0; k < count; k++) {
    let pick = Math.random();
    let n = 0;
    while (n < lines.length - 1 && pick > lines[n].share) pick -= lines[n++].share;
    const line = inked[n];
    const i = line.length ? line[Math.floor(Math.random() * line.length)] : 0;
    out[k * 2] = ((i % W) + Math.random() - W / 2) * scale;
    out[k * 2 + 1] = (H / 2 - Math.floor(i / W) - Math.random()) * scale;
    half.x = Math.max(half.x, Math.abs(out[k * 2]));
    half.y = Math.max(half.y, Math.abs(out[k * 2 + 1]));
  }
  return { points: out, half };
}

// The ragged line of a breaking edge: broad bays, then crumbs along it.
const crumble = (xy: any) =>
  mx_noise_float(vec3(xy.mul(2.6), 0))
    .mul(0.28)
    .add(mx_noise_float(vec3(xy.mul(11), 1.7)).mul(0.09))
    .add(mx_noise_float(vec3(xy.mul(37), 4.1)).mul(0.035)) as any;

// How far a point (in its piece's frame) still stands past the piece's front: above 0 it stands. `row` is the piece's
// (origin x, origin y, front, unit), the unit taking its frame to the month's metres so the noise is the same grain
// everywhere.
const standing = (row: any, local: any, lag = 0) => {
  const xy = local.mul(row.w) as any;
  return length(xy.sub(row.xy)).add(crumble(xy)).add(lag).sub(row.z) as any;
};

// A slow wind with no sources or sinks: the curl of a few crossed sine fields, drifting in time. Cheap, and it swirls.
const octave = (p: any, a: number, b: number, t: any) =>
  vec3(
    sin(p.x.mul(a).add(t)).mul(sin(p.y.mul(b))).mul(-b).sub(cos(p.z.mul(a).add(t)).mul(cos(p.x.mul(b))).mul(a)),
    sin(p.y.mul(a).add(t)).mul(sin(p.z.mul(b))).mul(-b).sub(cos(p.x.mul(a).add(t)).mul(cos(p.y.mul(b))).mul(a)),
    sin(p.z.mul(a).add(t)).mul(sin(p.x.mul(b))).mul(-b).sub(cos(p.y.mul(a).add(t)).mul(cos(p.z.mul(b))).mul(a))
  ).div(a + b) as any;
const curl = (p: any, t: any) =>
  octave(p, 0.42, 0.31, t.mul(0.19))
    .add(octave(p.add(vec3(3.1, 7.7, 1.3)), 1.05, 0.83, t.mul(-0.31)).mul(0.45))
    .add(octave(p.add(vec3(-5.3, 2.2, 9.1)), 2.6, 1.9, t.mul(0.53)).mul(0.18)) as any;

// The breaking edge's light: a white-hot core, and a wider amber glow on the sand about to go.
const RIM = color("#fff4e0");
const HALO = color("#ffb35c");

// When a grain is taken into the letters, 0 to 1 as the gathering runs: the message written left to right, each grain
// with a little of its own delay, a few never taken and left drifting. `x` is its place across the message, 0 to 1.
const takenOf = (seed: any, x: any, gather: any) => {
  const at = x.mul(0.45).add(seed.mul(0.2)) as any;
  return smoothstep(at, at.add(0.35), gather).mul(step(0.08, seed.mul(23.9).fract())) as any;
};
// When a clicked message lets a grain go: later the further it sits from where it was clicked, so the letters blow apart
// outward from there. `goal` is its place in the message as laid out; never, until a click.
const letGoOf = (goal: any, u: any) => u.burstAt.add(length(goal.xy.sub(u.burstXY)).mul(u.messageScale).mul(0.22)) as any;

export type Sand = ReturnType<typeof createSand>;

export function createSand(built: CalendarBuilt) {
  const random = lehmer(30030);
  const tiles = built.tiles;
  const count = tiles.length * PER_TILE + ON_TITLE + PER_BADGE * 3 + ON_SLAB + ON_FRAME;
  const home = new Float32Array(count * 4);
  const look = new Float32Array(count * 4);
  const goal = new Float32Array(count * 4);
  let n = 0;
  // A grain at a point in its piece's frame (and whether it lies in a tile's body, a little behind the face), and its
  // colour, or none to be read from the posters' atlas.
  const put = (x: number, y: number, z: number, piece: number, body: boolean, rgb: THREE.Color | null) => {
    home.set([x, y, z, piece + (body ? 0.5 : 0)], n * 4);
    const j = 0.88 + random() * 0.2;
    if (rgb) look.set([rgb.r * j, rgb.g * j, rgb.b * j, random()], n * 4);
    else look.set([-1, j, 0, random()], n * 4);
    n++;
  };

  tiles.forEach((tile, i) => {
    const body = new THREE.Color("#ebe7f6").lerp(tile.day.tint, 0.12);
    for (let k = 0; k < PER_TILE; k++) {
      if (k < PER_TILE * 0.8) put((random() - 0.5) * FACE.w * 0.98, (random() - 0.5) * FACE.h * 0.98, TILE.d / 2 + 0.002, i, false, null);
      else put((random() - 0.5) * TILE.w, (random() - 0.5) * TILE.h, TILE.d / 2 - TILE.d * random() ** 2, i, true, body);
    }
  });
  // The title's grains over its letters, fitted to the box its real type fills.
  const box = built.place.box;
  const letters = textPoints([{ text: "Codevember", size: 0.62, weight: 800 }], ON_TITLE, 1);
  let [x0, x1, y0, y1] = [Infinity, -Infinity, Infinity, -Infinity];
  for (let k = 0; k < ON_TITLE; k++) {
    x0 = Math.min(x0, letters[k * 2]);
    x1 = Math.max(x1, letters[k * 2]);
    y0 = Math.min(y0, letters[k * 2 + 1]);
    y1 = Math.max(y1, letters[k * 2 + 1]);
  }
  const titleWhite = new THREE.Color("#f2efe9");
  const titleGrey = new THREE.Color("#c4bdb2");
  for (let k = 0; k < ON_TITLE; k++) {
    const x = box.min.x + ((letters[k * 2] - x0) / (x1 - x0)) * (box.max.x - box.min.x);
    const y = box.min.y + ((letters[k * 2 + 1] - y0) / (y1 - y0)) * (box.max.y - box.min.y);
    const front = random() < 0.7;
    put(x, y, front ? -0.004 : -random() * 0.08, TITLE_PIECE, false, front ? titleWhite : titleGrey);
  }
  // The badges: pearly ceramic, the mark in ink at the middle.
  const pearl = new THREE.Color("#f3f0fb");
  const ink = new THREE.Color("#221e52");
  for (let b = 0; b < 3; b++)
    for (let k = 0; k < PER_BADGE; k++) {
      const mark = k < PER_BADGE * 0.25;
      const a = random() * Math.PI * 2;
      const r = Math.sqrt(random()) * 0.16;
      if (mark) put(Math.cos(a) * r, Math.sin(a) * r, 0.1, BADGE_PIECE + b, false, ink);
      else put((random() - 0.5) * BADGE * 0.96, (random() - 0.5) * BADGE * 0.96, 0.08 - random() * 0.1, BADGE_PIECE + b, false, pearl);
    }
  // The slab's grains are laid out as the slab stands, when it first goes (`lay`); the rest of the buffer is theirs.
  const slabFrom = n;
  const cream = [new THREE.Color("#f2ece2"), new THREE.Color("#d8cdbb")];
  const tan = new THREE.Color("#c2a77f");
  const slabLaid = new THREE.Vector4(NaN, 0, 0, 0);
  const lay = () => {
    const { slab, slabSpan } = built.place;
    const { x: w, y: h } = slabSpan.value;
    if (slabLaid.x === slab.position.x && slabLaid.y === slab.position.y && slabLaid.z === w && slabLaid.w === h) return false;
    slabLaid.set(slab.position.x, slab.position.y, w, h);
    n = slabFrom;
    const at = slab.position;
    const shade = new THREE.Color();
    for (let k = 0; k < ON_SLAB; k++) {
      const u = random() - 0.5;
      const v = random() - 0.5;
      shade.copy(cream[0]).lerp(cream[1], THREE.MathUtils.clamp(u - v + 0.5, 0, 1));
      put(at.x + u * w, at.y + v * h, at.z + 0.06, SLAB_PIECE, false, shade);
    }
    const outer = { w: w + 0.24, h: h + 0.24 };
    for (let k = 0; k < ON_FRAME; ) {
      const x = (random() - 0.5) * outer.w;
      const y = (random() - 0.5) * outer.h;
      if (Math.abs(x) < w / 2 - 0.03 && Math.abs(y) < h / 2 - 0.03) continue;
      put(at.x + x, at.y + y, at.z + 0.02 + random() * 0.11, SLAB_PIECE, false, tan);
      k++;
    }
    homes.value.needsUpdate = looks.value.needsUpdate = true;
    return true;
  };

  // Each grain's place in the thank-you (about where the month's middle is, added in the pass), and its size: most fine, a
  // few crumbs.
  // Both layouts kept, the wide one sent up to begin with; `layout` sends the other when the screen asks for it.
  const layouts = [messagePoints(WIDE, 2048, 512, count), messagePoints(TALL, 1024, 1024, count)];
  const sizes = new Float32Array(count);
  const depths = new Float32Array(count);
  for (let k = 0; k < count; k++) {
    const crumb = random() < 0.05;
    sizes[k] = crumb ? 0.026 + random() * 0.02 : 0.012 + 0.01 * random() ** 2;
    depths[k] = (random() - 0.5) * 0.012;
  }
  const messageHalf = { x: 0, y: 0 };
  let laidTall = -1;
  const fill = (tall: boolean) => {
    const { points, half } = layouts[tall ? 1 : 0];
    for (let k = 0; k < count; k++) {
      goal[k * 4] = points[k * 2];
      goal[k * 4 + 1] = points[k * 2 + 1];
      goal[k * 4 + 2] = depths[k];
      goal[k * 4 + 3] = sizes[k];
    }
    messageHalf.x = half.x;
    messageHalf.y = half.y;
    laidTall = tall ? 1 : 0;
  };
  fill(false);

  const homes = instancedArray(home, "vec4") as any;
  const looks = instancedArray(look, "vec4") as any;
  const goals = instancedArray(goal, "vec4") as any;
  // The message in five lines (a tall screen) or two, sent up only when that changes.
  const layout = (tall: boolean) => {
    if (laidTall === (tall ? 1 : 0)) return;
    fill(tall);
    u.messageHalf.value.set(messageHalf.x, messageHalf.y);
    goals.value.needsUpdate = true;
  };
  // Where each grain is (w: 1 once free) and how it moves (w: when it came free); where a flight home set out from.
  const pos = instancedArray(count, "vec4") as any;
  const vel = instancedArray(count, "vec4") as any;
  const from = instancedArray(new Float32Array(count * 4).fill(-1e9), "vec4") as any;
  // Each piece's front (origin x, origin y, front, unit) and its timing (start, speed, front it came back from, mode:
  // 0 standing, 1 going, 2 coming back); and its frame in the world, four columns.
  // All in one buffer, six rows a piece (a compute stage may bind only eight).
  const table = instancedArray(new Float32Array(PIECES * 24), "vec4") as any;
  const ROW = 6;

  const u = {
    clock: uniform(0),
    dt: uniform(0),
    gust: uniform(new THREE.Vector3(1.1, 0.45, 0.6)),
    swirl: uniform(0.8),
    air: uniform(new THREE.Vector3()),
    airRadii: uniform(new THREE.Vector3(6, 4, 3.5)),
    pointer: uniform(new THREE.Vector3(0, 0, -100)),
    // Whether there is a hand to stir with: a mouse always; a finger only while it is down.
    hand: uniform(1),
    eye: uniform(new THREE.Vector3(0, 0, 15)),
    pointerVel: uniform(new THREE.Vector3()),
    gather: uniform(0),
    rebuildStart: uniform(-1),
    camRight: uniform(new THREE.Vector3(1, 0, 0)),
    camUp: uniform(new THREE.Vector3(0, 1, 0)),
    glint: uniform(0.6),
    // How far off the month hangs from the eye, for hazing the dust behind it.
    focus: uniform(10),
    // From the world into the month's frame, for the slab's field.
    toMonth: uniform(new THREE.Matrix4()),
    // The message's own frame in the world, square to the eye, and back.
    frame: uniform(new THREE.Matrix4()),
    toFrame: uniform(new THREE.Matrix4()),
    // How much larger than as laid out (MESSAGE_WIDTH across) the message is written, to fill the view.
    messageScale: uniform(1),
    messageHalf: uniform(new THREE.Vector2()),
    // A click on the message: when, and where in it as laid out; and how hard loose dust is kept off the standing letters.
    burstAt: uniform(1e9),
    burstXY: uniform(new THREE.Vector2()),
    burstPoint: uniform(new THREE.Vector3()),
    clear: uniform(0),
    // How much of the world one pixel covers where the message hangs, for the letters' grains to be a pixel or two.
    pixel: uniform(0.01)
  };
  u.messageHalf.value.set(messageHalf.x, messageHalf.y);
  const clock = u.clock as any;

  const update = Fn(() => {
    const i = instanceIndex;
    const h = homes.element(i) as any;
    const k = looks.element(i) as any;
    const p = pos.element(i) as any;
    const v = vel.element(i) as any;
    const f = from.element(i) as any;
    const piece = int(h.w).toVar() as any;
    const A = table.element(piece.mul(ROW)).toVar() as any;
    const B = table.element(piece.mul(ROW).add(1)).toVar() as any;
    const seed = k.w.toVar() as any;
    // Where the front stands for this grain, and where its home is in the world now: worked out only in the branches that
    // need them (a grain still home on a piece that is going, or one flying home), not for every grain drifting in the air,
    // as the front's noise is the dearest thing here.
    const lag = h.w.fract().mul(BODY_LAG * 2) as any;
    const xy = h.xy.mul(A.w) as any;
    const far = () => length(xy.sub(A.xy)).add(crumble(xy)).add(lag).toVar() as any;
    const column = (n: number) => table.element(piece.mul(ROW).add(n)).xyz as any;
    const home = () => column(2).mul(h.x).add(column(3).mul(h.y)).add(column(4).mul(h.z)).add(column(5)).toVar() as any;
    const r1 = seed.mul(91.7).fract().toVar() as any;
    const r2 = seed.mul(57.3).fract().toVar() as any;

    If(p.w.lessThan(0.5), () => {
      // Freed as the front passes: lifted off the surface toward the eye and thrown a little outward from where it broke.
      // Nothing to work out on a piece that stands, or before its front has set off.
      If(B.w.greaterThan(0.5).and(B.w.lessThan(1.5)).and(A.z.greaterThan(-5)), () => {
        const d = far();
        // Past `cut` (kept in the frame's spare corner) a piece was out of view when it went: its grains stay parked.
        If(d.lessThan(min(A.z, table.element(piece.mul(ROW).add(2)).w)), () => {
        const world = home();
        const out = normalize(xy.sub(A.xy).add(vec2(1e-4, 0))) as any;
        const outWorld = normalize(column(2).mul(out.x).add(column(3).mul(out.y)).add(vec3(0, 1e-5, 0))) as any;
        const forward = normalize(column(4)) as any;
        const kick = outWorld
          .mul(0.6)
          .add(forward.mul(mix(float(0.3), float(1.5), r1)))
          .add(vec3(0, 0.35, 0))
          .add(curl(world.mul(2.3), clock).mul(0.6))
          .mul(mix(float(0.5), float(1.25), r2)) as any;
        p.assign(vec4(world, 1));
        v.assign(vec4(kick, clock));
        });
      });
    }).Else(() => {
      If(B.w.greaterThan(1.5), () => {
        // Flown home, landing just as the front coming back reaches its spot, which hides it in the surface again.
        If(f.w.lessThan(u.rebuildStart), () => {
          f.assign(vec4(p.xyz, clock));
        });
        const lands = B.x.add(B.z.sub(far()).div(B.y)) as any;
        const t = clamp(clock.sub(f.w).div(max(lands.sub(f.w), 0.4)), 0, 1) as any;
        const e = t.mul(t).mul(float(3).sub(t.mul(2))) as any;
        const arc = sin(e.mul(PI)) as any;
        const swirl = curl(f.xyz.mul(0.7).add(seed.mul(9)), seed.mul(20))
          .mul(arc.mul(0.8))
          .add(normalize(u.eye.sub(f.xyz)).mul(arc.mul(0.5))) as any;
        p.assign(vec4(mix(f.xyz, home(), e).add(swirl), clock.lessThan(lands).select(float(1), float(0))));
        v.assign(vec4(0, 0, 0, v.w));
      }).Else(() => {
        const q = p.xyz.toVar() as any;
        const age = clock.sub(v.w) as any;
        // Gathered into the letters a grain at a time, the spring stiffening as each is taken; a few always left drifting.
        const goal = goals.element(i) as any;
        const letGo = letGoOf(goal, u).toVar() as any;
        const held = takenOf(seed, goal.x.div(MESSAGE_WIDTH).add(0.5), u.gather).toVar() as any;
        const taken = held.mul(float(1).sub(step(letGo, clock))).toVar() as any;
        const loose = float(1).sub(taken) as any;
        // The wind: the swirl everywhere, and the gust that blew it off fading as it rises.
        const wind = curl(q.mul(0.9), clock)
          .mul(u.swirl)
          .add(u.gust.mul(exp(age.div(-2.4))).mul(mix(float(0.6), float(1.3), r2))) as any;
        // The hand stirs whatever lies along its line of sight, near or far: dragging it along the way it moves, and shoving
        // it aside, harder the faster the hand goes and a little even when it is still.
        const toGrain = q.sub(u.eye) as any;
        const sight = normalize(u.pointer.sub(u.eye)) as any;
        const along = toGrain.dot(sight) as any;
        const off = toGrain.dot(toGrain).sub(along.mul(along)) as any;
        const near = exp(off.div(-0.7)) as any;
        const aside = normalize(toGrain.sub(sight.mul(along)).add(vec3(0, 1e-4, 0))) as any;
        const speed = length(u.pointerVel) as any;
        // Behind a moving hand the air turns in two eddies, one each side of its path, turning opposite ways.
        const across = cross(sight, u.pointerVel.add(vec3(1e-4, 0, 0))) as any;
        const side = dot(aside, across).sign() as any;
        const eddy = cross(sight, aside).mul(side).mul(exp(off.div(-1.2))).mul(speed.mul(0.6)) as any;
        // A third gentler than the reach and strength the owner first tried (the eddies kept, close in): still a clear wake,
        // without throwing everything off the screen.
        const stir = u.pointerVel
          .mul(near)
          .mul(3)
          .add(aside.mul(near).mul(speed.mul(1.6).add(0.8)))
          .add(eddy)
          .mul(0.67)
          .mul(u.hand) as any;
        // Fine grains ride the air; crumbs lag and fall a little at first.
        const drag = mix(float(0.7), float(2.2), r1) as any;
        const fall = step(0.95, r2).mul(exp(age.div(-1.5))).mul(1.2).mul(loose).sub(r1.oneMinus().mul(0.12).mul(loose)) as any;
        const acc = wind.sub(v.xyz).mul(drag).mul(loose).add(stir.mul(3)).sub(vec3(0, fall, 0)).toVar() as any;
        // Kept in the air round the calendar, pushed back softly past its edge.
        const rel = q.sub(u.air).div(u.airRadii) as any;
        acc.subAssign(q.sub(u.air).mul(max(length(rel).sub(1), 0)).mul(1.4).mul(loose));
        // The loose dust kept off the standing letters: pushed back or forward out of a slab round them, so nothing drifts
        // across the words.
        const fromWords = (u.toFrame as any).mul(vec4(q, 1)).xyz as any;
        const half = u.messageHalf.mul(u.messageScale).add(0.25) as any;
        const over = float(1).sub(smoothstep(half.x.mul(0.85), half.x, fromWords.x.abs())).mul(float(1).sub(smoothstep(half.y.mul(0.85), half.y, fromWords.y.abs()))) as any;
        const depth = float(1).sub(smoothstep(0.3, 0.9, fromWords.z.abs())) as any;
        const facing = normalize((u.frame as any).mul(vec4(0, 0, 1, 0)).xyz) as any;
        acc.addAssign(facing.mul(fromWords.z.sign().add(0.001)).mul(over.mul(depth).mul(loose).mul(u.clear).mul(6)));
        // Into its letter on a firm, critically damped spring, so the letters hold their shape, with only a breath of wind.
        const g = (u.frame as any).mul(vec4(goal.xyz.mul(vec3(u.messageScale, u.messageScale, 1)), 1)).xyz as any;
        const stiff = taken.mul(taken).mul(40) as any;
        acc.addAssign(g.sub(q).mul(stiff).sub(v.xyz.mul(stiff.sqrt().mul(2))));
        // Let go by a click: blown out from where the message was touched, toward the eye a little, once.
        const now = step(letGo, clock).mul(float(1).sub(step(letGo, clock.sub(u.dt)))).mul(held) as any;
        If(now.greaterThan(0.5), () => {
          const away = normalize(q.sub(u.burstPoint).add(vec3(0, 1e-4, 0))) as any;
          const blast = away
            .mul(mix(float(1.2), float(3.2), r1))
            .add(normalize(u.eye.sub(q)).mul(mix(float(0.2), float(1.2), r2)))
            .add(curl(q.mul(2.1), clock).mul(1.2)) as any;
          acc.addAssign(blast.div(max(u.dt, 1e-4)));
        });
        const nv = v.xyz.add(acc.mul(u.dt)) as any;
        p.assign(vec4(q.add(nv.mul(u.dt)), 1));
        v.assign(vec4(nv, v.w));
      });
    });
  })().compute(count);

  // Every grain put back home at once, as if it had never come free: for handing the calendar on mid-dissolve.
  const settle = Fn(() => {
    pos.element(instanceIndex).w.assign(0);
    from.element(instanceIndex).w.assign(-1e9);
  })().compute(count);

  // The tiles' faces drawn flat into an atlas, once, with their own (hub) materials, for their grains' colours.
  const columns = 6;
  const rows = Math.ceil(tiles.length / columns);
  // On a phone a quarter the pixels, a byte a channel and no depth: 1.4 MB rather than 17 (grains read only a colour each).
  const cell = LIGHT ? 96 : 192;
  const atlas = new THREE.RenderTarget(columns * cell, rows * Math.round((cell * FACE.h) / FACE.w), LIGHT ? { type: THREE.UnsignedByteType, depthBuffer: false } : { type: THREE.HalfFloatType });
  const bakeScene = new THREE.Scene();
  bakeScene.background = new THREE.Color("#ebe7f6");
  const bakeCamera = new THREE.OrthographicCamera(0, columns * FACE.w, rows * FACE.h, 0, 0.1, 10);
  bakeCamera.position.z = 5;
  const paint = Fn(() => {
    const k = looks.element(instanceIndex) as any;
    const h = homes.element(instanceIndex) as any;
    // A day's face grain (not its body's), whatever colour it was painted last.
    If(h.w.lessThan(30).and(h.w.fract().lessThan(0.25)), () => {
      const piece = h.w.floor() as any;
      const row = piece.div(columns).floor() as any;
      const column = piece.sub(row.mul(columns)) as any;
      const face = h.xy.div(vec2(FACE.w, FACE.h)).add(0.5) as any;
      const at = vec2(column.add(face.x).div(columns), float(rows).sub(row).sub(1).add(face.y).div(rows)) as any;
      const jitter = k.w.mul(17.3).fract().mul(0.2).add(0.88) as any;
      k.assign(vec4((texture(atlas.texture, at) as any).level(float(0)).rgb.mul(jitter), k.w));
    });
  })().compute(count);
  tiles.forEach((tile, i) => {
    const face = new THREE.Mesh(tile.face.geometry);
    face.position.set(((i % columns) + 0.5) * FACE.w, (rows - Math.floor(i / columns) - 0.5) * FACE.h, 0);
    bakeScene.add(face);
  });
  // The atlas drawn and every face grain painted from it (done ahead, in `warm`, and again whenever the slab's grains are
  // laid afresh, as sending their looks up overwrites the paint).
  const bake = (renderer: THREE.WebGPURenderer, faces: THREE.Material[]) => {
    bakeScene.children.forEach((face, i) => ((face as THREE.Mesh).material = faces[i]));
    const was = renderer.getRenderTarget();
    renderer.setRenderTarget(atlas);
    renderer.render(bakeScene, bakeCamera);
    renderer.setRenderTarget(was);
    renderer.compute(paint);
  };

  // Every grain in one draw: a round fleck square to the eye, nothing while it still sits in the calendar.
  const geometry = new THREE.PlaneGeometry(1, 1);
  const material = new THREE.MeshBasicNodeMaterial();
  const P = pos.element(instanceIndex) as any;
  const K = looks.element(instanceIndex) as any;
  const G = goals.element(instanceIndex) as any;
  const seed = K.w as any;
  // Each grain a facet tumbling in the light, now and then turning its face to it and flashing.
  const tumble = sin(clock.mul(mix(float(1.5), float(5), seed.mul(13.1).fract())).add(seed.mul(80))) as any;
  const glint = pow(max(tumble, 0), 28).mul(u.glint).mul(step(0.55, seed.mul(7.7).fract())) as any;
  const lettered = takenOf(seed, G.x.div(MESSAGE_WIDTH).add(0.5), u.gather).mul(float(1).sub(step(letGoOf(G, u), clock))) as any;
  // Once the message stands, a slow sheen runs along it, left to right, again and again.
  const behind = G.x.div(MESSAGE_WIDTH).add(0.5).sub(clock.mul(0.16).fract().mul(1.8).sub(0.4)) as any;
  const sheen = exp(behind.mul(behind).div(-0.006)).mul(lettered) as any;
  // In the letters: fine, all of a size and hardly glinting, so the words read crisp rather than glow.
  const inLetters = glint.mul(float(1).sub(lettered.mul(0.85))) as any;
  const size = mix(G.w.mul(inLetters.mul(0.6).add(1)), u.pixel.mul(1.5), lettered.mul(0.9)).mul(step(0.5, P.w)) as any;
  material.positionNode = P.xyz.add(u.camRight.mul(positionGeometry.x.mul(size))).add(u.camUp.mul(positionGeometry.y.mul(size))) as any;
  // Its own colour, a little richer than the poster's and a shade lighter or darker; warmed toward the letters' cream as
  // it is taken, and hazed toward the air the further it lies behind the month, so the cloud has depth.
  const base = K.rgb as any;
  const grey = dot(base, vec3(0.299, 0.587, 0.114)) as any;
  const own = mix(vec3(grey), base, 1.3).max(0).mul(mix(float(0.75), float(1.18), seed.mul(31.3).fract())) as any;
  const far = smoothstep(1.5, 7, length(P.xyz.sub(u.eye)).sub(u.focus)) as any;
  // The letters a soft even cream with a hint of each grain's own colour: below full white, so nothing in them blooms.
  const lit = mix(own, own.mul(0.18).add(color("#efe6d6").mul(0.72)), lettered.mul(0.9)) as any;
  const shade = varying(mix(lit, color("#9a9aa2"), far.mul(0.45).mul(float(1).sub(lettered))).add(color("#fff3e0").mul(inLetters.mul(2.4).add(sheen.mul(0.12))))) as any;
  // A rounded fleck: brightest in its middle, like a bead of glass.
  const r = uv().sub(0.5).length() as any;
  material.colorNode = vec4(shade.mul(float(1.12).sub(r.mul(0.5)).min(1)), 1) as any;
  material.maskNode = r.lessThan(0.5) as any;
  const mesh = new THREE.Mesh(geometry, material);
  mesh.count = count;
  mesh.frustumCulled = false;
  mesh.visible = false;

  // The glints' light, added over everything: a soft round bloom round each grain as it flashes in the air. Hardly any in
  // the letters, packed as they are: there it would wash them out. Drawn for every grain, at no size unless it is shining.
  const haloMaterial = new THREE.MeshBasicNodeMaterial({ transparent: true, depthWrite: false, blending: THREE.AdditiveBlending });
  const shine = glint.mul(0.9).mul(float(1).sub(lettered)) as any;
  const haloSize = G.w.mul(step(0.5, P.w)).mul(step(0.02, shine)).mul(shine.min(1).mul(9).add(3)) as any;
  haloMaterial.positionNode = P.xyz.add(u.camRight.mul(positionGeometry.x.mul(haloSize))).add(u.camUp.mul(positionGeometry.y.mul(haloSize))) as any;
  const light = varying(mix(own, color("#fff2dc"), 0.6).mul(shine.min(1.5))) as any;
  const fall = exp(uv().sub(0.5).length().mul(2).pow(2).mul(-5)) as any;
  haloMaterial.colorNode = vec4(light.mul(fall).mul(0.5), 1) as any;
  const halo = new THREE.Mesh(geometry, haloMaterial);
  halo.count = count;
  halo.frustumCulled = false;
  halo.renderOrder = 2;
  // Not on a phone: a second draw of every grain is more than its glints are worth there.
  if (!LIGHT) mesh.add(halo);

  // The calendar's own materials, each given a crumbling copy: identical while its piece stands, cut away behind the front
  // with a bright rim and a speckled loose fringe once it goes. Put on as the finale comes in, taken off as it leaves.
  const swaps: { mesh: THREE.Mesh; original: THREE.Material | THREE.Material[]; material: THREE.Material | THREE.Material[] }[] = [];
  const made: THREE.Material[] = [];
  const crumbling = (source: THREE.Material, row: any, local: any, lag = 0) => {
    const m = source.clone() as THREE.MeshStandardNodeMaterial;
    const past = standing(row, local, lag);
    const grit = mx_noise_float(vec3(local.mul(row.w).mul(60), 2.3)).mul(0.5).add(0.5) as any;
    // Just ahead of the edge the surface is already loose sand: it goes grain by grain, speckled, not as a clean cut.
    const loose = float(1).sub(smoothstep(0, 0.07, past)) as any;
    const core = float(1).sub(smoothstep(0, 0.02, past)) as any;
    const glow = float(1).sub(smoothstep(0, 0.13, past)).pow(2) as any;
    const rim = core.mul(1.4).add(glow.mul(0.6)) as any;
    const tone = RIM.mul(core).add(HALO.mul(glow.mul(0.9))) as any;
    const fringe = float(1).sub(smoothstep(0, 0.22, past)).mul(grit) as any;
    m.maskNode = past.greaterThan(loose.mul(grit).mul(0.05)) as any;
    const before = (source as any).colorNode;
    if ((m as any).isMeshStandardNodeMaterial) {
      const own = (source as any).emissiveNode ?? color((m as any).emissive);
      m.emissiveNode = own.add(tone.mul(rim.mul(1.6))) as any;
      m.colorNode = (before ?? color(m.color)).mul(float(1).sub(fringe.mul(0.3))) as any;
    } else if (before) {
      m.colorNode = vec4(before.rgb.mul(float(1).sub(fringe.mul(0.35))).add(tone.mul(rim.mul(1.8))), before.a) as any;
    } else m.colorNode = vec4(color(m.color).mul(float(1).sub(fringe.mul(0.35))).add(tone.mul(rim.mul(1.8))), 1) as any;
    made.push(m);
    return m;
  };
  // Which piece's row as a uniform rather than written into the shader, so the thirty faces (and the badges) share one
  // shader and one pipeline: thirty to build behind the loader would be thirty times the wait.
  const rowOf = (piece: number) => varying(table.element(int(uniform(piece * ROW)))) as any;
  const swap = (mesh: THREE.Mesh, make: (m: THREE.Material) => THREE.Material) => {
    const original = mesh.material;
    swaps.push({ mesh, original, material: Array.isArray(original) ? original.map(make) : make(original) });
  };
  const faceLocal = uv().sub(0.5).mul(vec2(FACE.w, FACE.h)) as any;
  const geometryLocal = varying(positionGeometry.xy) as any;
  tiles.forEach((tile, i) => swap(tile.face, (m) => crumbling(m, rowOf(i), faceLocal)));
  swap(built.bodies, (m) => crumbling(m, varying(table.element(int(instanceIndex).mul(ROW))), geometryLocal, BODY_LAG));
  swap(built.title, (m) => crumbling(m, rowOf(TITLE_PIECE), geometryLocal));
  built.badges.forEach((badge, b) => {
    for (const child of badge.pivot.children) if ((child as THREE.Mesh).isMesh) swap(child as THREE.Mesh, (m) => crumbling(m, rowOf(BADGE_PIECE + b), geometryLocal));
  });
  // The slab and all on it measured in the month's own frame, so one front crosses them all.
  const inMonth = varying((u.toMonth as any).mul(vec4(positionWorld, 1)).xy) as any;
  for (const mesh of [built.place.slab, built.place.frame, built.place.header, built.place.next] as THREE.Mesh[]) swap(mesh, (m) => crumbling(m, rowOf(SLAB_PIECE), inMonth));
  const faces = swaps.slice(0, tiles.length).map((s) => s.original as THREE.Material);
  const wear = (on: boolean) => swaps.forEach((s) => (s.mesh.material = on ? s.material : s.original));

  // The pieces' fronts and frames, copied up for the passes to read.
  const sync = (a: Float32Array, b: Float32Array, frame: Float32Array) => {
    // Copied by hand, element by element: no views or arrays made each frame for the collector to clear up.
    const out = table.value.array as Float32Array;
    for (let k = 0; k < PIECES; k++) {
      const at = k * 24;
      for (let j = 0; j < 4; j++) {
        out[at + j] = a[k * 4 + j];
        out[at + 4 + j] = b[k * 4 + j];
      }
      for (let j = 0; j < 16; j++) out[at + 8 + j] = frame[k * 16 + j];
    }
    table.value.needsUpdate = true;
  };

  // Everything the first press would otherwise build or send on the spot, done now: the slab's grains laid and sent up,
  // the atlas drawn and the grains painted from it, and the pass that moves them run. The grains' own draws are built by
  // drawing them for real for a few frames (the caller's), every grain still in the calendar and so at no size:
  // compileAsync, outside the frame, has no depth target to build them against.
  const warm = (renderer: THREE.WebGPURenderer) => {
    rest();
    lay();
    bake(renderer, faces);
    renderer.compute(update);
    renderer.compute(settle);
    mesh.visible = true;
  };
  // Every piece standing, nothing going: what the crumbling copies and the pass read until a version of Dust sets it going.
  const rest = () => {
    const out = table.value.array as Float32Array;
    out.fill(0);
    for (let k = 0; k < PIECES; k++) out.set([0, 0, -10, 1, 0, 1, 0, 0], k * 24);
    table.value.needsUpdate = true;
  };

  return {
    count,
    u,
    messageHalf,
    layout,
    update,
    warm,
    rest,
    settle: (renderer: THREE.WebGPURenderer) => renderer.compute(settle),
    bake: (renderer: THREE.WebGPURenderer) => bake(renderer, faces),
    lay,
    sync,
    wear,
    mesh,
    dispose: () => {
      geometry.dispose();
      material.dispose();
      haloMaterial.dispose();
      atlas.dispose();
      made.forEach((m) => m.dispose());
    }
  };
}
