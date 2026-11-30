/* eslint-disable @typescript-eslint/no-explicit-any -- TSL's node types do not model every operator. */
import * as THREE from "three/webgpu";
import { Fn, If, PI, clamp, color, cos, exp, float, instanceIndex, instancedArray, int, length, max, mix, normalize, positionGeometry, pow, sin, smoothstep, step, texture, uniform, uv, varying, vec2, vec3, vec4 } from "three/tsl";
import { lehmer } from "../../shared/engine/random";
import { FACE, GRID, PLATE, TILE, textPoints, type Calendar } from "../calendar/build";
import { BODY_LAG, clock, crumble, PIECES, rebuilding, type Piece } from "./field";

// The sand. Every grain has a home somewhere in the calendar (on a tile's face, deep in its body, on the plate, in the
// frame, in the letters of the title) and a place in the thank-you. A compute pass each frame frees the grains the
// fronts have reached, carries the free ones on a slow swirling wind, gathers them into the message, or flies them home
// to be laid down again. They are drawn as tiny round flecks square to the eye, each the colour of where it came from:
// a tile's grains take its poster, baked once into an atlas and read back per grain.

export const MESSAGE = [
  { text: "Thanks for following along", size: 0.165, weight: 800 },
  { text: "30 days, 30 worlds. See you next November.", size: 0.075, weight: 600, family: "body" as const }
];
// Where the message hangs: over where the calendar was, a little toward the eye.
const MESSAGE_AT = new THREE.Vector3(0.2, 1.1, 0.6);
const MESSAGE_WIDTH = 12.6;
// The air the dust is kept in, a soft ellipsoid round the calendar reaching toward the lens.
const AIR_CENTRE = vec3(0.6, 0.9, 1.6);
const AIR_RADII = vec3(11, 6.2, 5.2);

const PER_TILE = 2800;
const ON_PLATE = 50000;
const ON_FRAME = 10000;
const ON_TITLE = 14000;
const ON_SUBTITLE = 5000;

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

export type Grains = ReturnType<typeof createGrains>;

export function createGrains(calendar: Calendar, pieces: Piece[]) {
  const random = lehmer(30030);
  const count = calendar.tiles.length * PER_TILE + ON_PLATE + ON_FRAME + ON_TITLE + ON_SUBTITLE;
  const home = new Float32Array(count * 4);
  const look = new Float32Array(count * 4);
  const goal = new Float32Array(count * 4);
  let n = 0;
  const linear = (hex: string) => new THREE.Color(hex);
  // A grain at a point: its piece (and whether it lies in a tile's body, a little behind the face), and its colour, or
  // -1 to be read from the poster atlas.
  const put = (x: number, y: number, z: number, piece: number, body: boolean, rgb: THREE.Color | null) => {
    home.set([x, y, z, piece + (body ? 0.5 : 0)], n * 4);
    const j = 0.88 + random() * 0.2;
    if (rgb) look.set([rgb.r * j, rgb.g * j, rgb.b * j, random()], n * 4);
    else look.set([-1, j, 0, random()], n * 4);
    n++;
  };

  calendar.tiles.forEach((tile, i) => {
    const body = linear(tile.open ? "#ece8f6" : "#d9d0fa");
    for (let k = 0; k < PER_TILE; k++) {
      if (k < PER_TILE * 0.78) put(tile.centre.x + (random() - 0.5) * FACE.w * 0.98, tile.centre.y + (random() - 0.5) * FACE.h * 0.98, TILE.d - random() * 0.03, i, false, null);
      else put(tile.centre.x + (random() - 0.5) * TILE.w, tile.centre.y + (random() - 0.5) * TILE.h, TILE.d * (1 - random() ** 2), i, true, body);
    }
  });
  const plate = linear("#e9cfa6");
  for (let k = 0; k < ON_PLATE; k++) put((random() - 0.5) * PLATE.w, (random() - 0.5) * PLATE.h, -random() * 0.05, 30, false, plate);
  const frame = linear("#c99a62");
  for (let k = 0; k < ON_FRAME; ) {
    const x = (random() - 0.5) * (PLATE.w + 0.34);
    const y = (random() - 0.5) * (PLATE.h + 0.34);
    if (Math.abs(x) < PLATE.w / 2 - 0.06 && Math.abs(y) < PLATE.h / 2 - 0.06) continue;
    put(x, y, -0.15 + random() * 0.2, 30, false, frame);
    k++;
  }
  // The title's grains over its letters, fitted to the box its real type fills; the line under it at the size it is drawn.
  const g = calendar.title.geometry.boundingBox as THREE.Box3;
  const tp = calendar.title.position;
  const letters = textPoints([{ text: "Codevember", size: 0.62, weight: 800 }], ON_TITLE, 1);
  let x0 = Infinity;
  let x1 = -Infinity;
  let y0 = Infinity;
  let y1 = -Infinity;
  for (let k = 0; k < ON_TITLE; k++) {
    x0 = Math.min(x0, letters[k * 2]);
    x1 = Math.max(x1, letters[k * 2]);
    y0 = Math.min(y0, letters[k * 2 + 1]);
    y1 = Math.max(y1, letters[k * 2 + 1]);
  }
  const title = linear("#efe7d6");
  for (let k = 0; k < ON_TITLE; k++) {
    const x = tp.x + g.min.x + ((letters[k * 2] - x0) / (x1 - x0)) * (g.max.x - g.min.x);
    const y = tp.y + g.min.y + ((letters[k * 2 + 1] - y0) / (y1 - y0)) * (g.max.y - g.min.y);
    put(x, y, tp.z + random() * 0.1, 31, false, title);
  }
  const line = textPoints(
    [
      { text: "One word, one real-time 3D experience, every day of November 2026.", size: 0.1, weight: 500, family: "body" },
      { text: "WebGPU, shaders, light you can grab.", size: 0.1, weight: 500, family: "body" }
    ],
    ON_SUBTITLE,
    7
  );
  const grey = linear("#a6a3ad");
  const sp = calendar.subtitle.position;
  for (let k = 0; k < ON_SUBTITLE; k++) put(sp.x + line[k * 2], sp.y + line[k * 2 + 1], sp.z, 31, false, grey);

  // Each grain's place in the thank-you, and its size: most fine, a few crumbs.
  const words = textPoints(MESSAGE, count, MESSAGE_WIDTH);
  for (let k = 0; k < count; k++) {
    const crumb = random() < 0.05;
    const size = crumb ? 0.024 + random() * 0.02 : 0.011 + 0.009 * random() ** 2;
    goal.set([MESSAGE_AT.x + words[k * 2], MESSAGE_AT.y + words[k * 2 + 1], MESSAGE_AT.z + (random() - 0.5) * 0.08, size], k * 4);
  }

  const homes = instancedArray(home, "vec4") as any;
  const looks = instancedArray(look, "vec4") as any;
  const goals = instancedArray(goal, "vec4") as any;
  // Where each grain is (w: 1 once free) and how it moves (w: when it came free); where a flight home set out from.
  const start = new Float32Array(home);
  for (let k = 3; k < start.length; k += 4) start[k] = 0;
  const pos = instancedArray(start, "vec4") as any;
  const vel = instancedArray(count, "vec4") as any;
  const from = instancedArray(new Float32Array(count * 4).fill(-1e9), "vec4") as any;
  const rows = instancedArray(new Float32Array(PIECES * 4), "vec4") as any;

  const u = {
    dt: uniform(0),
    gust: uniform(new THREE.Vector3(1.1, 0.45, 0.8)),
    swirl: uniform(0.75),
    pointer: uniform(new THREE.Vector3(0, 0, -100)),
    eye: uniform(new THREE.Vector3(0, 0, 15)),
    pointerVel: uniform(new THREE.Vector3()),
    stirring: uniform(0),
    gather: uniform(0),
    rebuildStart: uniform(0),
    camRight: uniform(new THREE.Vector3(1, 0, 0)),
    camUp: uniform(new THREE.Vector3(0, 1, 0)),
    glint: uniform(0.6)
  };

  const update = Fn(() => {
    const i = instanceIndex;
    const h = homes.element(i) as any;
    const k = looks.element(i) as any;
    const p = pos.element(i) as any;
    const v = vel.element(i) as any;
    const f = from.element(i) as any;
    const row = rows.element(int(h.w)).toVar() as any;
    const seed = k.w.toVar() as any;
    const lag = h.w.fract().mul(BODY_LAG * 2) as any;
    const d = length(h.xy.sub(row.xy)).add(crumble(h.xy)).add(lag).toVar() as any;
    const front = clock.sub(row.z).mul(row.w).toVar() as any;
    const r1 = seed.mul(91.7).fract().toVar() as any;
    const r2 = seed.mul(57.3).fract().toVar() as any;

    If(rebuilding.lessThan(0.5), () => {
      If(p.w.lessThan(0.5), () => {
        // Freed as the front passes: lifted off the surface and thrown a little outward from where the piece broke.
        If(d.lessThan(front), () => {
          const out = normalize(h.xy.sub(row.xy).add(vec2(1e-4, 0))) as any;
          const kick = vec3(out.mul(0.35), mix(float(0.3), float(1.3), r1)).mul(mix(float(0.5), float(1.2), r2)).add(u.pointerVel.mul(0.22)) as any;
          p.assign(vec4(h.xyz, 1));
          v.assign(vec4(kick, clock));
        });
      }).Else(() => {
        const q = p.xyz.toVar() as any;
        const age = clock.sub(v.w) as any;
        // Gathered into the letters a grain at a time, the spring stiffening as each is taken.
        const taken = smoothstep(seed.mul(0.55), seed.mul(0.55).add(0.45), u.gather).toVar() as any;
        const loose = float(1).sub(taken) as any;
        // The wind: the swirl everywhere, the gust that blew it off fading as it rises, the hand stirring it.
        const wind = curl(q.mul(0.9), clock)
          .mul(u.swirl)
          .add(u.gust.mul(exp(age.div(-2.4))).mul(mix(float(0.6), float(1.3), r2))) as any;
        // The hand stirs whatever lies along its line of sight, near or far.
        const toGrain = q.sub(u.eye) as any;
        const along = toGrain.dot(normalize(u.pointer.sub(u.eye))) as any;
        const off = toGrain.dot(toGrain).sub(along.mul(along)) as any;
        const stir = u.pointerVel.mul(exp(off.div(-0.3))).mul(u.stirring) as any;
        // Fine grains ride the air; crumbs lag and fall a little at first.
        const drag = mix(float(0.7), float(2.2), r1) as any;
        const fall = step(0.95, r2).mul(exp(age.div(-1.5))).mul(1.2).mul(loose) as any;
        const acc = wind.sub(v.xyz).mul(drag).mul(loose).add(stir.mul(4)).sub(vec3(0, fall, 0)).toVar() as any;
        // Kept in the air round the calendar, pushed back softly past its edge.
        const rel = q.sub(AIR_CENTRE).div(AIR_RADII) as any;
        acc.subAssign(q.sub(AIR_CENTRE).mul(max(length(rel).sub(1), 0)).mul(1.4).mul(loose));
        // Into its letter on a critically damped spring, with a breath of wind left in it so the letters shimmer.
        const g = goals.element(i).xyz as any;
        const stiff = taken.mul(taken).mul(10) as any;
        acc.addAssign(g.sub(q).mul(stiff).sub(v.xyz.mul(stiff.sqrt().mul(2))).add(curl(q.mul(3), clock.mul(2)).mul(0.03).mul(taken)));
        const nv = v.xyz.add(acc.mul(u.dt)) as any;
        p.assign(vec4(q.add(nv.mul(u.dt)), 1));
        v.assign(vec4(nv, v.w));
      });
    }).Else(() => {
      // Flown home, landing just as the front coming back reaches its spot, which hides it in the surface again.
      If(p.w.greaterThan(0.5), () => {
        If(f.w.lessThan(u.rebuildStart), () => {
          f.assign(vec4(p.xyz, clock));
        });
        const lands = row.z.add(d.div(row.w)) as any;
        const t = clamp(clock.sub(f.w).div(max(lands.sub(f.w), 0.3)), 0, 1) as any;
        const e = t.mul(t).mul(float(3).sub(t.mul(2))) as any;
        const arc = sin(e.mul(PI)) as any;
        const swirl = curl(f.xyz.mul(0.7).add(seed.mul(9)), seed.mul(20)).mul(arc.mul(0.9)).add(vec3(0, 0, arc.mul(0.6))) as any;
        const at = mix(f.xyz, h.xyz, e).add(swirl) as any;
        p.assign(vec4(at, clock.lessThan(lands).select(float(1), float(0))));
        v.assign(vec4(0, 0, 0, v.w));
      });
    });
  })().compute(count);

  // The tiles' faces drawn flat and unlit into an atlas over the grid, once, for their grains to take their colours from.
  const atlas = new THREE.RenderTarget(1024, Math.round((1024 * GRID.h) / GRID.w), { type: THREE.HalfFloatType });
  const bakeScene = new THREE.Scene();
  const bakeMaterials = calendar.tiles.map((tile) => {
    const m = new THREE.MeshBasicNodeMaterial();
    m.colorNode = Fn(() => vec4(tile.faceColour(uv()), 1))() as any;
    const mesh = new THREE.Mesh(tile.face.geometry, m);
    mesh.position.set(tile.centre.x, tile.centre.y, 0);
    bakeScene.add(mesh);
    return m;
  });
  const bakeCamera = new THREE.OrthographicCamera(-GRID.w / 2, GRID.w / 2, GRID.h / 2, -GRID.h / 2, 0.1, 10);
  bakeCamera.position.z = 5;
  const paint = Fn(() => {
    const k = looks.element(instanceIndex) as any;
    const h = homes.element(instanceIndex) as any;
    If(k.x.lessThan(0), () => {
      const at = h.xy.add(vec2(GRID.w / 2, GRID.h / 2)).div(vec2(GRID.w, GRID.h)) as any;
      k.assign(vec4((texture(atlas.texture, at) as any).level(float(0)).rgb.mul(k.y), k.w));
    });
  })().compute(count);
  let baked = false;
  const bake = (renderer: THREE.WebGPURenderer) => {
    if (baked) return;
    baked = true;
    const was = renderer.getRenderTarget();
    renderer.setRenderTarget(atlas);
    renderer.render(bakeScene, bakeCamera);
    renderer.setRenderTarget(was);
    renderer.compute(paint);
  };

  // Every grain in one draw: a quad square to the eye, nothing while it still sits in the calendar. Opaque and written
  // into depth, so the lens blurs the near and far ones like everything else.
  const geometry = new THREE.PlaneGeometry(1, 1);
  const material = new THREE.MeshBasicNodeMaterial();
  const P = pos.element(instanceIndex) as any;
  const K = looks.element(instanceIndex) as any;
  const size = goals.element(instanceIndex).w.mul(step(0.5, P.w)) as any;
  material.positionNode = P.xyz.add(u.camRight.mul(positionGeometry.x.mul(size))).add(u.camUp.mul(positionGeometry.y.mul(size))) as any;
  // Each grain a facet tumbling in the key light: mostly its own colour a shade lighter or darker, now and then a glint.
  const seed = K.w as any;
  const tumble = sin(clock.mul(mix(float(1.5), float(5), seed.mul(13.1).fract())).add(seed.mul(80))) as any;
  const glint = pow(max(tumble, 0), 28).mul(u.glint).mul(step(0.6, seed.mul(7.7).fract())) as any;
  const shade = varying(K.rgb.mul(mix(float(0.72), float(1.12), seed.mul(31.3).fract())).add(color("#fff1dc").mul(glint.mul(3))).mul(u.gather.mul(0.25).add(1))) as any;
  material.colorNode = vec4(shade, 1) as any;
  material.maskNode = uv().sub(0.5).length().lessThan(0.5) as any;
  const mesh = new THREE.Mesh(geometry, material);
  mesh.count = count;
  mesh.frustumCulled = false;

  // The pieces' fronts, copied up for the compute pass to read.
  const sync = () => {
    const a = rows.value.array as Float32Array;
    pieces.forEach((piece, k) => a.set([piece.row.x, piece.row.y, piece.row.z, piece.row.w], k * 4));
    rows.value.needsUpdate = true;
  };

  return {
    count,
    u,
    update,
    bake,
    sync,
    mesh,
    dispose: () => {
      geometry.dispose();
      material.dispose();
      atlas.dispose();
      bakeMaterials.forEach((m) => m.dispose());
    }
  };
}
