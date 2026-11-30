/* eslint-disable @typescript-eslint/no-explicit-any -- TSL's node types do not model every operator. */
import * as THREE from "three/webgpu";
import { Fn, If, cos, exp, float, instanceIndex, instancedArray, int, length, max, mix, mod, mx_noise_vec3, positionGeometry, sin, smoothstep, texture, uniform, uniformArray, uv, varying, vec2, vec3, vec4 } from "three/tsl";
import { lehmer } from "../../shared/engine/random";
import { FACE, GRID, PLATE, type Calendar } from "../calendar/build";
import { WINDOW } from "./melt";

// The ink: every puff of colour that leaves the calendar, on the GPU. Each puff belongs to a tile (or to the melting plate,
// or to the message) and is let go at its own moment after that one starts; from then a compute pass carries it through
// a slow curling flow (the curl of a noise field, so it swirls without bunching), drags it toward that flow and lets it
// sink a little, as ink does in still water, swelling and thinning as it goes. At the end a vortex gathers the lot round
// the middle while it clears. Drawn as soft billows (a few hand-made puffs, lit from above), coloured from the poster
// under the point the puff left.

export const MESSAGE = {
  lines: [
    { text: "Thanks so much for following along", size: 0.17, weight: 800, family: "display" as const },
    { text: " ", size: 0.05 },
    { text: "30 days, 30 worlds. See you next November.", size: 0.075, weight: 500, family: "body" as const }
  ],
  width: 12,
  at: new THREE.Vector3(0.25, 1.05, 1.1)
};
// Which start a puff counts from: a tile's own (0 to 29), the melt's, or the message's.
export const SUGAR = 30;
export const WISPS = 31;
export const WISP_LIFE = 7;
const PER_TILE = 440;
const SUGAR_PUFFS = 2200;
const WISP_PUFFS = 2600;
// The middle the last of the ink turns round.
const EYE_OF_IT = new THREE.Vector3(0.2, 0.8, 1.6);

// Four puffs, each a heap of soft round billows, in the alpha; how lit each point of it is from the upper left in red.
function puffAtlas() {
  const random = lehmer(4242);
  const S = 128;
  const data = new Uint8Array(S * 2 * S * 2 * 4);
  for (let cell = 0; cell < 4; cell++) {
    const ox = (cell % 2) * S;
    const oy = Math.floor(cell / 2) * S;
    const billows = Array.from({ length: 22 }, () => {
      const a = random() * Math.PI * 2;
      const r = Math.sqrt(random()) * 0.42;
      return { x: Math.cos(a) * r, y: Math.sin(a) * r, s: 0.08 + random() * 0.16, w: 0.5 + random() * 0.5 };
    });
    for (let j = 0; j < S; j++)
      for (let i = 0; i < S; i++) {
        const x = (i + 0.5) / S - 0.5;
        const y = (j + 0.5) / S - 0.5;
        let density = 0;
        let lit = 0;
        for (const b of billows) {
          const dx = (x - b.x) / b.s;
          const dy = (y - b.y) / b.s;
          const d2 = dx * dx + dy * dy;
          if (d2 > 9) continue;
          const g = Math.exp(-d2 * 1.4) * b.w;
          // The billow as a sphere lit from above and to the left.
          const dz = Math.sqrt(Math.max(0, 1 - Math.min(1, d2)));
          lit += g * Math.max(0, -dx * 0.45 + dy * 0.6 + dz * 0.66);
          density += g;
        }
        const r = Math.hypot(x, y) * 2;
        const edge = Math.max(0, 1 - r * r);
        const a = Math.min(1, density * 0.55) * edge;
        const o = ((oy + j) * S * 2 + ox + i) * 4;
        data[o] = Math.round(255 * Math.min(1, density > 0 ? lit / density : 0));
        data[o + 1] = data[o + 2] = 0;
        data[o + 3] = Math.round(255 * a);
      }
  }
  const map = new THREE.DataTexture(data, S * 2, S * 2, THREE.RGBAFormat);
  map.colorSpace = THREE.NoColorSpace;
  map.magFilter = THREE.LinearFilter;
  map.minFilter = THREE.LinearMipmapLinearFilter;
  map.generateMipmaps = true;
  map.flipY = false;
  map.needsUpdate = true;
  return map;
}

// A poster read on the processor, to colour the ink by: its colour at a point on it (0 to 1, up the picture), made a
// little more vivid and kept from the very dark and very light, as dye in water is.
function posterReader(poster: THREE.Texture | null) {
  const image = poster?.image as CanvasImageSource | undefined;
  if (!image) return null;
  const W = 48;
  const H = 60;
  const canvas = document.createElement("canvas");
  canvas.width = W;
  canvas.height = H;
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  if (!ctx) return null;
  ctx.drawImage(image, 0, 0, W, H);
  const px = ctx.getImageData(0, 0, W, H).data;
  canvas.width = canvas.height = 0;
  const c = new THREE.Color();
  const hsl = { h: 0, s: 0, l: 0 };
  return (u: number, v: number, out: THREE.Color) => {
    const i = Math.min(W - 1, Math.max(0, Math.floor(u * W)));
    const j = Math.min(H - 1, Math.max(0, Math.floor((1 - v) * H)));
    const o = (j * W + i) * 4;
    c.setRGB(px[o] / 255, px[o + 1] / 255, px[o + 2] / 255, THREE.SRGBColorSpace);
    c.getHSL(hsl, THREE.SRGBColorSpace);
    out.setHSL(hsl.h, Math.min(1, hsl.s * 1.45 + 0.12), Math.min(0.7, Math.max(0.24, hsl.l)), THREE.SRGBColorSpace);
    return out;
  };
}

export type Ink = ReturnType<typeof buildInk>;

export function buildInk(calendar: Calendar, wisps: Float32Array) {
  const random = lehmer(30030);
  const count = calendar.tiles.length * PER_TILE + SUGAR_PUFFS + WISP_PUFFS;
  // Where a puff starts and of what kind; its start (which, how long after), seed and size; its first push; its colour.
  const spawn = new Float32Array(count * 4);
  const info = new Float32Array(count * 4);
  const kick = new Float32Array(count * 4);
  const tint = new Float32Array(count * 4);
  const c = new THREE.Color();
  let n = 0;
  const put = (x: number, y: number, z: number, kind: number, start: number, after: number, size: number, vx: number, vy: number, vz: number, col: THREE.Color) => {
    spawn.set([x, y, z, kind], n * 4);
    info.set([start, after, random(), size], n * 4);
    kick.set([vx, vy, vz, 0], n * 4);
    tint.set([col.r, col.g, col.b, 0], n * 4);
    n++;
  };

  const lavender = new THREE.Color("#cdc3f2");
  const unopened = [new THREE.Color("#8f7dff"), new THREE.Color("#b6a6ff"), new THREE.Color("#6f5cf0")];
  calendar.tiles.forEach((tile, t) => {
    const read = posterReader(tile.open ? tile.poster : null);
    for (let k = 0; k < PER_TILE; k++) {
      let x: number;
      let y: number;
      // Most from the window, the colour of the poster there; some from the pale frame round it.
      const fromPoster = read && random() < 0.86;
      if (fromPoster) {
        x = (random() - 0.5) * WINDOW.w;
        y = (random() - 0.5) * WINDOW.h;
        read(x / (WINDOW.w * 1.15) + 0.5, y / ((WINDOW.w / 0.8) * 1.15) + 0.5, c);
        y += WINDOW.y;
      } else {
        x = (random() - 0.5) * FACE.w;
        y = (random() - 0.5) * FACE.h;
        if (read) c.copy(lavender);
        else c.copy(unopened[k % 3]);
      }
      // Let go over three and a half seconds, most of it early.
      const after = 3.5 * random() ** 1.7;
      const out = 0.25 + random() * 0.6;
      put(tile.centre.x + x, tile.centre.y + y, tile.centre.z + 0.02, 0, t, after, 0.05 + 0.11 * random() ** 2, x * 0.35 + (random() - 0.5) * 0.14, y * 0.25 + (random() - 0.5) * 0.14, out, c);
    }
  });

  // The plate, the frame and the title giving up their sugar, from the outside in as they melt.
  const plate = new THREE.Color("#efd8b0");
  const wood = new THREE.Color("#d6a872");
  const cream = new THREE.Color("#f3ecdc");
  for (let k = 0; k < SUGAR_PUFFS; k++) {
    const pick = random();
    let x: number;
    let y: number;
    let z = 0.04;
    if (pick < 0.7) {
      x = (random() - 0.5) * PLATE.w;
      y = (random() - 0.5) * PLATE.h;
      c.copy(plate);
    } else if (pick < 0.86) {
      const side = random() * 2 * (PLATE.w + PLATE.h);
      const along = side % (PLATE.w + PLATE.h);
      const sign = side > PLATE.w + PLATE.h ? 1 : -1;
      if (along < PLATE.w) {
        x = along - PLATE.w / 2;
        y = sign * (PLATE.h / 2 + 0.06);
      } else {
        x = sign * (PLATE.w / 2 + 0.06);
        y = along - PLATE.w - PLATE.h / 2;
      }
      z = 0.06;
      c.copy(wood);
    } else {
      x = -GRID.w / 2 + random() * 10;
      y = PLATE.h / 2 + 1 + random() * 1.1;
      z = 0.15;
      c.copy(cream);
    }
    const out = Math.max(Math.abs(x) / 7.6, Math.abs(y - 0.7) / 5.6);
    const after = (1 - Math.min(1, out)) * 3.6 + random() * 2.2;
    put(x, y, z, 1, SUGAR, after, 0.08 + 0.14 * random() ** 2, (random() - 0.5) * 0.1, (random() - 0.5) * 0.1, 0.1 + random() * 0.25, c);
  }

  // The wisps that curl off the message as it is written, from its own strokes, left to right, the second line after.
  const pale = new THREE.Color("#e6f1f8");
  const wispCount = wisps.length / 2;
  for (let k = 0; k < WISP_PUFFS; k++) {
    const w = k % wispCount;
    const x = wisps[w * 2];
    const y = wisps[w * 2 + 1];
    const second = y < -0.1;
    const after = (x / MESSAGE.width + 0.5) * 3.2 + (second ? 2.4 : 0) + random() * 0.8;
    put(MESSAGE.at.x + x, MESSAGE.at.y + y, MESSAGE.at.z + (random() - 0.5) * 0.2, 2, WISPS, after, 0.03 + 0.05 * random(), 0, 0.02, 0.02, pale);
  }

  const spawns = instancedArray(spawn, "vec4") as any;
  const infos = instancedArray(info, "vec4") as any;
  const kicks = instancedArray(kick, "vec4") as any;
  const tints = instancedArray(tint, "vec4") as any;
  const start = new Float32Array(count * 4);
  for (let i = 0; i < count; i++) start.set([spawn[i * 4], spawn[i * 4 + 1], spawn[i * 4 + 2], -1], i * 4);
  const pos = instancedArray(start, "vec4") as any;
  const vel = instancedArray(count, "vec4") as any;

  const u = {
    now: uniform(0),
    dt: uniform(0),
    // When each tile starts, then the melt, then the message.
    starts: uniformArray(new Array(32).fill(1e4), "float") as any,
    swirl: uniform(0),
    clear: uniform(0),
    message: uniform(0),
    melt: uniform(0),
    fade: uniform(1),
    eye: uniform(new THREE.Vector3()),
    camRight: uniform(new THREE.Vector3(1, 0, 0)),
    camUp: uniform(new THREE.Vector3(0, 1, 0))
  };

  // The flow: the curl of two layers of noise, slowly changing.
  const potential = (q: any) => mx_noise_vec3(q).add(mx_noise_vec3(q.mul(2.3).add(vec3(7.1, 3.3, 1.9))).mul(0.35)) as any;
  const curl = (q: any) => {
    const e = 0.15;
    const x1 = potential(q.add(vec3(e, 0, 0)));
    const x0 = potential(q.sub(vec3(e, 0, 0)));
    const y1 = potential(q.add(vec3(0, e, 0)));
    const y0 = potential(q.sub(vec3(0, e, 0)));
    const z1 = potential(q.add(vec3(0, 0, e)));
    const z0 = potential(q.sub(vec3(0, 0, e)));
    return vec3(y1.z.sub(y0.z).sub(z1.y.sub(z0.y)), z1.x.sub(z0.x).sub(x1.z.sub(x0.z)), x1.y.sub(x0.y).sub(y1.x.sub(y0.x))).div(2 * e) as any;
  };

  const update = Fn(() => {
    const i = instanceIndex;
    const s = spawns.element(i) as any;
    const f = infos.element(i) as any;
    const p = pos.element(i) as any;
    const v = vel.element(i) as any;
    const kind = s.w as any;
    const wisp = kind.greaterThan(1.5) as any;
    const raw = u.now.sub(u.starts.element(int(f.x)).add(f.y)) as any;
    const age = wisp.select(mod(max(raw, 0), WISP_LIFE), raw) as any;
    If(raw.lessThan(0), () => {
      p.assign(vec4(s.xyz, -1));
      v.assign(vec4(0));
    }).Else(() => {
      // Just let go, or a wisp come round again.
      const fresh = p.w.lessThan(0).or(wisp.and(age.lessThan(v.w.sub(1)))) as any;
      const P = fresh.select(s.xyz, p.xyz).toVar() as any;
      const V = fresh.select(kicks.element(i).xyz, v.xyz).toVar() as any;
      const flow = curl(P.mul(0.42).add(vec3(f.z.mul(0.6), u.now.mul(0.035), 0))) as any;
      const ink = kind.lessThan(0.5) as any;
      const turb = ink.select(mix(float(0.12), float(0.5), smoothstep(0, 2.5, age)), wisp.select(float(0.1), float(0.3))) as any;
      const sink = ink.select(float(-0.045), wisp.select(float(0.025), float(-0.06))) as any;
      const rel = P.sub(EYE_OF_IT) as any;
      const vortex = vec3(rel.y.negate(), rel.x, rel.z.mul(-0.6)).mul(0.42).sub(rel.mul(vec3(0.14, 0.14, 0.2))) as any;
      const want = flow.mul(turb).add(vec3(0, sink, 0)).add(vortex.mul(u.swirl).mul(wisp.select(float(0), float(1)))) as any;
      V.addAssign(want.sub(V).mul(float(1).sub(exp(u.dt.mul(-0.75)))));
      P.addAssign(V.mul(u.dt));
      // Kept off the plate while it stands.
      P.z.assign(max(P.z, float(0.03).sub(u.melt.mul(40))));
      p.assign(vec4(P, 1));
      v.assign(vec4(V, age));
    });
  })().compute(count);

  // The draw: one camera-facing quad a puff, turning slowly, swelling as it spreads.
  const atlas = puffAtlas();
  const geometry = new THREE.PlaneGeometry(1, 1);
  const material = new THREE.MeshBasicNodeMaterial({ transparent: true, depthWrite: false });
  const s = spawns.element(instanceIndex) as any;
  const f = infos.element(instanceIndex) as any;
  const p = pos.element(instanceIndex) as any;
  const kind = s.w as any;
  const age = max(vel.element(instanceIndex).w, 0) as any;
  const ink = kind.lessThan(0.5) as any;
  const wisp = kind.greaterThan(1.5) as any;
  const grow = ink.select(float(1).add(float(6.5).mul(float(1).sub(exp(age.mul(-0.32))))), wisp.select(float(1).add(float(2.2).mul(float(1).sub(exp(age.mul(-0.4))))), float(1).add(float(4.5).mul(float(1).sub(exp(age.mul(-0.3))))))) as any;
  const alive = p.w.greaterThan(0) as any;
  const size = alive.select(f.w.mul(grow), float(0)) as any;
  const turn = f.z.mul(6.283).add(age.mul(f.z.sub(0.5).mul(0.3))) as any;
  const corner = vec2(positionGeometry.x.mul(cos(turn)).sub(positionGeometry.y.mul(sin(turn))), positionGeometry.x.mul(sin(turn)).add(positionGeometry.y.mul(cos(turn)))).mul(size.mul(2)) as any;
  material.positionNode = p.xyz.add(u.camRight.mul(corner.x)).add(u.camUp.mul(corner.y)) as any;
  const born = smoothstep(0, 0.6, age) as any;
  const fresh = ink.select(float(0.07).add(float(0.34).mul(exp(age.mul(-0.3)))), float(0.05).add(float(0.12).mul(exp(age.mul(-0.3))))) as any;
  const wispy = smoothstep(0, 0.9, age).mul(smoothstep(WISP_LIFE, WISP_LIFE * 0.45, age)).mul(0.3).mul(u.message) as any;
  const near = smoothstep(0.8, 3, length(p.xyz.sub(u.eye))) as any;
  const amount = varying(wisp.select(wispy, born.mul(fresh).mul(float(1).sub(u.clear))).mul(u.fade).mul(near)) as any;
  // Lit a little more toward the light above.
  const shade = varying(tints.element(instanceIndex).xyz.mul(smoothstep(-5, 6, p.y).mul(0.25).add(0.85))) as any;
  const cell = varying(vec2(f.z.mul(4).floor().mod(2), f.z.mul(8).floor().mod(2)).mul(0.5)) as any;
  material.colorNode = Fn(() => {
    const t = texture(atlas, uv().mul(0.5).add(cell)) as any;
    const lit = t.r.mul(0.85).add(0.45) as any;
    return vec4(shade.mul(lit), t.a.mul(amount));
  })() as any;
  const mesh = new THREE.Mesh(geometry, material);
  mesh.count = count;
  mesh.frustumCulled = false;
  mesh.visible = false;

  return { count, u, update, mesh, dispose: () => [geometry, material, atlas].forEach((d) => d.dispose()) };
}
