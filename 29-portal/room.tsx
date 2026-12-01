"use client";

import { useFrame, useThree } from "@react-three/fiber";
import { useEffect, useMemo, useRef } from "react";
import { clear, preload } from "suspend-react";
import { mergeGeometries } from "three/addons/utils/BufferGeometryUtils.js";
import * as THREE from "three/webgpu";
import {
  abs,
  attribute,
  cameraPosition,
  cameraViewMatrix,
  dot,
  exp,
  float,
  floor,
  fract,
  hash,
  length,
  max,
  min,
  mix,
  normalize,
  normalMap,
  normalWorld,
  positionWorld,
  pow,
  reflect,
  select,
  sin,
  smoothstep,
  step,
  texture,
  time,
  uniform,
  vec2,
  vec3,
  vec4
} from "three/tsl";
import { useDispose } from "../shared/engine/dispose";
import { airAmount, airTint } from "../shared/engine/Post";
import { scenePhase, useQuality } from "../shared/engine/quality";
import type { QualityTier } from "../shared/engine/types";
import { loadRetried, suspendRetried } from "../shared/engine/retry";
import { buildBirds } from "./birds";
import { bakeGround, puddles, type Ground } from "./grime";
import { isTouch } from "./touch";
import { buildPlants, DETAIL_LAYER, plantMaterials, sunColour, sunDirection, throughLeaf, windAmount } from "./plants";
import { buildPipes } from "./pipes";
import { brickPier, lantern, plainBox, seenFaces, stoneBox } from "./shapes";
import { FLAG_ROW, ROOMS, type Box, type Kind, type Room, type RoomName } from "./world";

/* eslint-disable @typescript-eslint/no-explicit-any -- TSL's node types do not model every operator. */

// The rooms themselves, all built at load and shown one at a time: their materials from CC0 scans, weathered (moss along
// the walls' feet and on the ledges, damp and streaks down the walls), what has grown over them (plants.ts), and one
// light rig (a sun or moon with its soft shadow, a sky and ground fill, a bounce off the lit floor, two lamps) set to
// each room's light. Every room's boxes are merged into one mesh per material, so a room is a handful of draws.

const ROOT = "/assets/29-portal";
// A touch screen takes every scan at 1k, made offline (portal/1k): sixteen 2k maps with their mips are some 350 MB of a
// phone tab's memory, and 42 MB to download. Shrinking them on a canvas at load still decoded each at 2k first, a spike
// in-app browsers on phones did not survive.
const sized = (file: string) => (isTouch() && file.includes("_2k.") ? file.replace(`${ROOT}/`, `${ROOT}/1k/`).replace("_2k.", "_1k.") : file);
const FILES = {
  concrete: `${ROOT}/dirty_concrete_diff_2k.jpg`,
  concreteNormal: `${ROOT}/dirty_concrete_nor_gl_2k.jpg`,
  paving: `${ROOT}/concrete_pavement_diff_2k.jpg`,
  pavingNormal: `${ROOT}/concrete_pavement_nor_gl_2k.jpg`,
  pavingRough: `${ROOT}/concrete_pavement_rough_2k.jpg`,
  oak: `${ROOT}/oak_veneer_05_diff_2k.jpg`,
  oakNormal: `${ROOT}/oak_veneer_05_nor_gl_2k.jpg`,
  oakRough: `${ROOT}/oak_veneer_05_rough_2k.jpg`,
  brick: `${ROOT}/red_brick_03_diff_2k.jpg`,
  brickNormal: `${ROOT}/red_brick_03_nor_gl_2k.jpg`,
  granite: `${ROOT}/granite_tile_diff_2k.jpg`,
  graniteNormal: `${ROOT}/granite_tile_nor_gl_2k.jpg`,
  sandstone: `${ROOT}/coast_sand_rocks_02_diff_2k.jpg`,
  sandstoneNormal: `${ROOT}/coast_sand_rocks_02_nor_gl_2k.jpg`,
  sand: `${ROOT}/sand_diff_2k.jpg`,
  sandNormal: `${ROOT}/sand_nor_2k.jpg`,
  moss: `${ROOT}/moss_diff_1k.jpg`,
  bark: `${ROOT}/bark_brown_02_diff_1k.jpg`,
  barkNormal: `${ROOT}/bark_brown_02_nor_gl_1k.jpg`
};
type Textures = Record<keyof typeof FILES, THREE.Texture>;
const COLOUR = new Set(["concrete", "paving", "oak", "brick", "granite", "sandstone", "sand", "moss", "bark"]);

// Anything still over 1k on a touch screen is shrunk at load (none is, now the 1k files exist).
const LIGHT_SIZE = 1024;
const lighter = (t: THREE.Texture) => {
  const image = t.image as HTMLImageElement | undefined;
  if (!image || !(image.width > LIGHT_SIZE)) return;
  const canvas = document.createElement("canvas");
  canvas.width = LIGHT_SIZE;
  canvas.height = Math.round((image.height / image.width) * LIGHT_SIZE);
  canvas.getContext("2d")?.drawImage(image, 0, 0, canvas.width, canvas.height);
  t.image = canvas;
};

function useTextures(): Textures {
  const gl = useThree((s) => s.gl);
  const keys = Object.keys(FILES) as (keyof typeof FILES)[];
  const loaded = suspendRetried(() => Promise.all(keys.map((k) => loadRetried(new THREE.TextureLoader(), sized(FILES[k])))), ["portal-rooms", ...keys.map((k) => sized(FILES[k]))]);
  return useMemo(() => {
    const out = {} as Textures;
    keys.forEach((k, i) => {
      const t = loaded[i] as THREE.Texture;
      if (isTouch()) lighter(t);
      t.wrapS = t.wrapT = THREE.RepeatWrapping;
      t.anisotropy = Math.min(isTouch() ? 4 : 8, (gl as any).getMaxAnisotropy?.() ?? 8);
      if (COLOUR.has(k)) t.colorSpace = THREE.SRGBColorSpace;
      t.needsUpdate = true;
      out[k] = t;
    });
    return out;
    // eslint-disable-next-line react-hooks/exhaustive-deps -- loaded once.
  }, [loaded, gl]);
}

// Texture coordinates from the world, by which way a face points: every box is square to the axes.
const worldUv = () => {
  const n = abs(normalWorld) as any;
  return select(n.x.greaterThan(0.5), positionWorld.zy, select(n.y.greaterThan(0.5), positionWorld.xz, positionWorld.xy)) as any;
};
// Along a face, whichever way it points (z on a wall facing x, x otherwise).
const along = () => select((abs(normalWorld) as any).x.greaterThan(0.5), positionWorld.z, positionWorld.x) as any;
// Soft blotches over metres, read from a small tiling noise baked once at load rather than worked out per pixel: every
// surface of a room is drawn up to seven times a frame (the scene, its overlays, the portals' views), and two noises a
// pixel on every wall were most of the rooms' cost.
const blotches = (() => {
  const N = 256;
  const data = new Uint8Array(N * N * 4);
  const lattice = (cells: number, seed: number) => {
    const v = new Float32Array(cells * cells);
    let x = seed;
    for (let i = 0; i < v.length; i++) {
      x = (x * 16807) % 2147483647;
      v[i] = x / 2147483647;
    }
    return (u: number, w: number) => {
      const fu = u * cells;
      const fw = w * cells;
      const i0 = Math.floor(fu);
      const j0 = Math.floor(fw);
      const tu = fu - i0;
      const tw = fw - j0;
      const su = tu * tu * (3 - 2 * tu);
      const sw = tw * tw * (3 - 2 * tw);
      const at = (i: number, j: number) => v[(((j % cells) + cells) % cells) * cells + (((i % cells) + cells) % cells)];
      const a = at(i0, j0) + (at(i0 + 1, j0) - at(i0, j0)) * su;
      const b = at(i0, j0 + 1) + (at(i0 + 1, j0 + 1) - at(i0, j0 + 1)) * su;
      return a + (b - a) * sw;
    };
  };
  // Two independent noises (red and green), each four octaves.
  const octaves = [0, 1].map((k) => [4, 8, 16, 32].map((c, o) => lattice(c, 9301 + k * 131 + o * 17)));
  for (let j = 0; j < N; j++)
    for (let i = 0; i < N; i++) {
      for (let k = 0; k < 2; k++) {
        let sum = 0;
        let weight = 0;
        octaves[k].forEach((f, o) => {
          const w = 1 / (1 << o);
          sum += f(i / N, j / N) * w;
          weight += w;
        });
        data[(j * N + i) * 4 + k] = Math.round((sum / weight) * 255);
      }
      data[(j * N + i) * 4 + 3] = 255;
    }
  const t = new THREE.DataTexture(data, N, N, THREE.RGBAFormat);
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.magFilter = THREE.LinearFilter;
  t.minFilter = THREE.LinearMipmapLinearFilter;
  t.generateMipmaps = true;
  t.needsUpdate = true;
  return t;
})();
// Stretched so the octave noise (which sits round 0.5) spans most of 0 to 1.
const blotch = (uvw: any, channel: "r" | "g" = "r") => (texture(blotches, uvw) as any)[channel].sub(0.5).mul(2.4).add(0.5).clamp(0, 1) as any;
const big = (scale: number) => blotch(worldUv().mul(scale * 0.35)) as any;
const grey = (c: any) => dot(c, vec3(0.3, 0.59, 0.11)) as any;

type Materials = Record<Exclude<Kind, "hidden">, THREE.Material>;

function standard(colour: any, normal: any, roughness: any, metalness = 0) {
  const m = new THREE.MeshStandardNodeMaterial({ metalness });
  m.colorNode = colour;
  if (normal) m.normalNode = normal;
  m.roughnessNode = typeof roughness === "number" ? float(roughness) : roughness;
  return m;
}

// A floor whose puddles lie flat and mirror the room: its normal map gives way to the water's in them.
function wetFloor(f: { colour: any; roughness: any; shine: any; puddle: any; flat: any }, normal: any) {
  const m = standard(f.colour, f.flat ? mix(normal, f.flat, f.puddle) : normal, f.roughness);
  if (f.flat) m.emissiveNode = f.shine;
  return m;
}

// Board-formed concrete: tie holes every 1.2 by 0.9 m and a darker line where each pour began.
function formwork(w: any) {
  const cell = fract(w.div(vec2(1.2, 0.9)).add(vec2(0.5, 0.5))) as any;
  const hole = float(1).sub(smoothstep(0.012, 0.022, length(cell.sub(0.5).mul(vec2(1.2, 0.9))))) as any;
  const pour = float(1).sub(
    smoothstep(
      0.0,
      0.02,
      abs(fract(positionWorld.y.div(1.8)).sub(0.5))
        .sub(0.49)
        .abs()
    )
  ) as any;
  return float(1)
    .sub(hole.mul(0.4))
    .mul(float(1).sub(pour.mul(0.18).mul(float(1).sub(smoothstep(0.85, 1.0, normalWorld.y))))) as any;
}

// The brick scan: 14 courses a repeat, its joints a hair below each fourteenth (from the image, flipped as it is sampled).
// Drawn at a real 75 mm a course, so the piers can be laid to the same joints.
const BRICK = { scale: 1 / (14 * 0.075), joint: -0.0088 };

// What a room has gathered over the years. Where the ground meets anything standing on it, grime (`dirt`, its colour)
// drifts into the angle on the ground and splashes up the face from its foot, both thickest in the inside corners (the
// room's ground map, grime.ts, says how hemmed in each point is); earth is trodden out round the plants' roots; moss on
// the ground in the angles, up the faces' feet and in patches on tops; a faint shadow all the way up where two walls
// meet; water stains run down every face from its top; and the wet stands dark and glossy. Returns the weathered colour
// and roughness. `moss`, `damp` and `grime` say how much of each the room has; `tone` tints the moss.
type Weather = { moss: number; damp: number; grime: number; tone: [number, number, number]; dirt: [number, number, number] };
function weathered(r: Room, tex: Textures, ground: Ground, colour: any, roughness: any, w: Weather) {
  const p = positionWorld as any;
  const n = normalWorld as any;
  const up = n.y as any;
  // The map read a few centimetres out in front of a face, so a face's foot reads the ground in front of it.
  const at = p.xz.add(n.xz.mul(0.05)).sub(vec2(ground.origin.x, ground.origin.y)).div(vec2(ground.size.x, ground.size.y)) as any;
  const map = texture(ground.texture, at) as any;
  const hem = map.r as any;
  const base = map.g.mul(ground.top) as any;
  const level = smoothstep(0.5, 0.9, up) as any;
  const onGround = level.mul(float(1).sub(smoothstep(0.04, 0.12, abs(p.y.sub(base))))) as any;
  const side = float(1).sub(smoothstep(0.35, 0.6, abs(up))) as any;
  const foot = p.y.sub(base) as any;
  const ragged = blotch(worldUv().mul(1.7), "g") as any;
  const fine = blotch(worldUv().mul(7.3)) as any;
  // Grime: on the ground into the angle, and up the face from its foot, taller in the corners; ragged at its edge.
  const floorDirt = onGround.mul(smoothstep(0.07, 0.42, hem.mul(ragged.mul(0.9).add(0.6)).add(fine.sub(0.5).mul(0.1)))) as any;
  const band = hem.mul(1.15).add(0.07).add(fine.sub(0.5).mul(0.1)).add(ragged.sub(0.5).mul(0.22)).max(0.02) as any;
  const faceDirt = side.mul(float(1).sub(smoothstep(band.mul(0.2), band, foot))).mul(step(-0.05, foot)) as any;
  const grime = max(floorDirt, faceDirt).mul(w.grime).clamp(0, 1) as any;
  const earth = onGround.mul(smoothstep(0.06, 0.45, map.b.add(fine.sub(0.5).mul(0.35)))) as any;
  // Moss: in the angles on the ground, up the faces' feet, in patches on ledges and tops.
  const patch = blotch(worldUv().mul(0.3).add(0.37), "g") as any;
  const scan = texture(tex.moss, worldUv().mul(0.9)).rgb as any;
  const floorMoss = onGround.mul(smoothstep(0.15, 0.55, hem)) as any;
  const footMoss = side.mul(float(1).sub(smoothstep(0.0, band.mul(1.6), foot))) as any;
  const topMoss = level
    .mul(smoothstep(0.1, 0.3, p.y))
    .mul(float(1).sub(onGround.mul(0.5)))
    .mul(0.7) as any;
  const where = max(max(floorMoss, footMoss), max(topMoss, earth.mul(0.6))) as any;
  const cover = smoothstep(0.35, 0.6, where.mul(1.15).sub(float(1).sub(patch).mul(0.85)).add(grey(scan).sub(0.3).mul(0.6)))
    .mul(smoothstep(0.02, 0.2, where))
    .mul(w.moss) as any;
  const mossColour = scan.mul(vec3(...w.tone)) as any;
  // Stains: dark streaks run down from the top of each face (from a ledge, a sill, the wall's head), long and broken.
  const top = attribute("aTop", "float") as any;
  const streak = texture(blotches, vec2(along().mul(1.4), p.y.mul(0.05))).r as any;
  const stains = side.mul(smoothstep(0.52, 0.78, streak.add(fine.sub(0.5).mul(0.12)))).mul(exp(top.sub(p.y).max(0).mul(-0.3)).mul(0.75).add(0.25)) as any;
  const corner = side.mul(smoothstep(0.4, 0.8, hem)).mul(0.4) as any;
  const dark = float(1).sub(stains.mul(0.32).add(corner).add(footMoss.mul(0.2)).mul(w.damp)) as any;
  const dirt = vec3(...w.dirt).mul(fine.mul(0.5).add(0.75)) as any;
  const soil = vec3(0.1, 0.075, 0.05).mul(fine.mul(0.5).add(0.75)) as any;
  // Standing water: a damp darkened rim where the map is wet, a puddle where it is deep, mirror-smooth and reflecting the
  // room (a cube captured at load, box-projected onto the room so the walls and lamps sit where they should), stirred by
  // drops falling into it. The mirror is the cube; the lights' own highlight is kept at roughness 0.1, since at 0.015 the
  // hall's low sun glinting in a puddle overflowed the half-float frame and the bloom spread it over the whole screen.
  const wetness = map.a as any;
  const damp = level.mul(smoothstep(0.06, 0.4, wetness.add(fine.sub(0.5).mul(0.12)))) as any;
  let puddle: any = float(0);
  let shine: any = vec3(0);
  let flat: any = null;
  const pool = ground.reflection;
  if (pool) {
    puddle = level.mul(smoothstep(0.3, 0.4, wetness.add(ragged.sub(0.5).mul(0.2)).add(fine.sub(0.5).mul(0.05))));
    // Rings spreading from where drops land: each a short wave travelling out, fading as it goes.
    const ring = (c: any, t: any) => {
      const off = p.xz.sub(c) as any;
      const d = length(off) as any;
      const w = d.sub(t.mul(0.34)) as any;
      const amp = sin(w.mul(75))
        .mul(exp(abs(w).mul(-28)))
        .mul(float(1).sub(t).mul(float(1).sub(t))) as any;
      return off.div(d.max(0.001)).mul(amp) as any;
    };
    let slope: any = vec2(0);
    pool.ripples.forEach((q, i) => {
      slope = slope.add(ring(vec2(q.x, q.z), fract(time.div(1.7 + (i % 5) * 0.47).add(i * 0.37))));
    });
    if (pool.rain) {
      const cell = floor(p.xz.mul(2.4)) as any;
      const h = hash(cell.x.mul(57).add(cell.y.mul(113))) as any;
      const centre = cell.add(vec2(h.mul(0.5).add(0.25), fract(h.mul(13.7)).mul(0.5).add(0.25))).div(2.4) as any;
      slope = slope.add(ring(centre, fract(time.mul(0.85).add(h.mul(7)))).mul(pool.rain(p.x, p.z)));
    }
    const N = normalize(vec3(slope.x.mul(-0.5), 1, slope.y.mul(-0.5))) as any;
    const V = normalize(p.sub(cameraPosition)) as any;
    const R = reflect(V, N).add(vec3(1e-5, 1e-5, 1e-5)) as any;
    // The reflected ray traced to the room's box: the wall it meets (its own scan, lit by a rough tint, brighter higher
    // up), the sky where it leaves through an opening or over the walls, and every lamp it passes close to.
    const far = max(vec3(pool.max.x, pool.max.y, pool.max.z).sub(p).div(R), vec3(pool.min.x, pool.min.y, pool.min.z).sub(p).div(R)) as any;
    const t = min(min(far.x, far.y), far.z) as any;
    const hit = p.add(R.mul(t)) as any;
    const onX = step(far.x, t.add(1e-4)) as any;
    const onY = step(far.y, t.add(1e-4)).mul(float(1).sub(onX)) as any;
    const face = select(onX.greaterThan(0.5), hit.zy, select(onY.greaterThan(0.5), hit.xz, hit.xy)) as any;
    const height = pool.max.y - pool.min.y;
    let env: any = texture(pool.wall, face.mul(pool.scale))
      .rgb.mul(vec3(...pool.tint))
      .mul(smoothstep(-0.5, height, hit.y).mul(0.6).add(0.55));
    const sky = mix(skyLow, skyHigh, smoothstep(0, 0.7, R.y)).mul(skyGlow.mul(0.5).add(0.5)) as any;
    let open: any = step(pool.wallTop, hit.y);
    for (const o of r.openings) {
      const [ua, va] = ([0, 1, 2] as const).filter((x) => x !== o.axis);
      const at = (v: any, k: number) => (k === 0 ? v.x : k === 1 ? v.y : v.z) as any;
      const inside = step(o.u[0], at(hit, ua))
        .mul(step(at(hit, ua), o.u[1]))
        .mul(step(o.v[0], at(hit, va)))
        .mul(step(at(hit, va), o.v[1]))
        .mul(float(1).sub(smoothstep(0.03, 0.12, abs(at(hit, o.axis).sub(o.at))))) as any;
      open = max(open, inside);
    }
    env = mix(env, sky, open.clamp(0, 1));
    for (const l of pool.lamps) {
      const to = vec3(l.at.x, l.at.y, l.at.z).sub(p) as any;
      const ahead = dot(to, R).max(0) as any;
      const miss = dot(to, to).sub(ahead.mul(ahead)).max(0) as any;
      env = env.add(
        vec3(...l.colour)
          .mul(exp(miss.div(-l.size * l.size)))
          .mul(step(0.01, ahead))
      );
    }
    const facing = dot(N, V.negate()).clamp(0, 1) as any;
    const fresnel = float(0.07).add(pow(float(1).sub(facing), float(4)).mul(0.93)) as any;
    shine = env.mul(fresnel.mul(1.8)).mul(puddle.add(damp.mul(float(1).sub(puddle)).mul(0.2))) as any;
    flat = normalize(cameraViewMatrix.mul(vec4(N, 0)).xyz) as any;
  }
  // Rust weeping from the pipes' joints: a streak down the wall behind, widening as it goes, and a stain on the floor.
  let rust: any = float(0);
  for (const d of ground.drips) {
    const below = float(d.wall.y).sub(p.y) as any;
    const width = below.mul(0.015).add(0.035).add(fine.sub(0.5).mul(0.03)) as any;
    const across = length(p.xz.sub(vec2(d.wall.x, d.wall.z))) as any;
    rust = rust.add(
      side
        .mul(float(1).sub(smoothstep(width.mul(0.3), width, across)))
        .mul(step(0, below))
        .mul(exp(below.mul(-0.4)))
    );
    const spot = length(p.xz.sub(vec2(d.floor.x, d.floor.z))) as any;
    rust = rust.add(onGround.mul(float(1).sub(smoothstep(0.05, 0.4, spot.add(fine.sub(0.5).mul(0.25))))).mul(0.7));
  }
  rust = rust.mul(fine.mul(0.7).add(0.5)).clamp(0, 1);
  const base0 = mix(mix(mix(colour.mul(dark), dirt, grime.mul(0.9)), soil, earth.mul(0.9)), vec3(0.24, 0.11, 0.045), rust.mul(0.7)) as any;
  const rough = typeof roughness === "number" ? float(roughness) : roughness;
  return {
    colour: mix(base0, mossColour, cover)
      .mul(float(1).sub(damp.mul(0.35)))
      .mul(float(1).sub(puddle.mul(0.45))) as any,
    roughness: mix(mix(mix(rough, float(0.95), max(grime.mul(0.7), max(cover, earth))), float(0.3), damp), float(0.1), puddle) as any,
    // For a floor: the puddles' reflection (as emissive) and their flat, rippled normal (view space) where they are.
    shine,
    puddle,
    flat
  };
}

function materialsFor(r: Room, tex: Textures, ground: Ground): Materials {
  const name: RoomName = r.name;
  const w = worldUv();
  const glow = new THREE.MeshBasicNodeMaterial();
  glow.colorNode = vec3(6, 3.4, 1.4);
  const soilColour = (moss: number) => {
    const s = texture(tex.sand, positionWorld.xz.mul(0.6)).rgb as any;
    const base = grey(s)
      .mul(vec3(0.3, 0.21, 0.14))
      .mul(mix(float(0.7), float(1.1), big(1.4))) as any;
    return weathered(r, tex, ground, base, 0.95, { moss, damp: 0, grime: 0, tone: [0.55, 0.65, 0.4], dirt: [0.1, 0.08, 0.06] });
  };
  const soil = (moss: number) => {
    const s = soilColour(moss);
    return standard(s.colour, normalMap(texture(tex.sandNormal, positionWorld.xz.mul(0.6)), vec2(1.2)), s.roughness);
  };
  // Still water: black, glossy, a slow shiver across it.
  const water = new THREE.MeshStandardNodeMaterial({ roughness: 0.04, metalness: 0 });
  water.colorNode = vec3(0.004, 0.006, 0.008);
  water.normalNode = normalMap(texture(tex.sandNormal, positionWorld.xz.mul(0.35).add(vec2(time.mul(0.012), time.mul(0.007)))), vec2(0.08)) as any;
  if (name === "hall") {
    const s = w.mul(0.42) as any;
    const scan = texture(tex.concrete, s).rgb as any;
    const plain = mix(vec3(0.36), vec3(grey(scan)), 0.5)
      .mul(1.25)
      .mul(mix(float(0.86), float(1.08), big(0.16))) as any;
    const hallDirt: [number, number, number] = [0.13, 0.11, 0.085];
    const walls = weathered(r, tex, ground, plain.mul(formwork(w)), 0.88, { moss: 0.85, damp: 1, grime: 1, tone: [0.5, 0.62, 0.32], dirt: hallDirt });
    const wall = standard(walls.colour, normalMap(texture(tex.concreteNormal, s), vec2(0.8)), walls.roughness);
    // Pilasters and beams: the same concrete cast finer and smoother, a shade darker.
    const a = w.mul(0.7) as any;
    const accents = weathered(r, tex, ground, mix(vec3(0.3), vec3(grey(texture(tex.concrete, a).rgb)), 0.4).mul(1.15), 0.8, { moss: 0.6, damp: 1, grime: 1, tone: [0.5, 0.62, 0.32], dirt: hallDirt });
    const accent = standard(accents.colour, normalMap(texture(tex.concreteNormal, a), vec2(0.5)), accents.roughness);
    const f = positionWorld.xz.mul(0.3) as any;
    const floors = weathered(
      r,
      tex,
      ground,
      texture(tex.paving, f)
        .rgb.mul(vec3(0.95, 0.92, 0.88))
        .mul(mix(float(0.82), float(1.08), big(0.22))),
      texture(tex.pavingRough, f)
        .r.mul(0.55)
        .add(mix(float(0.1), float(0.45), smoothstep(0.35, 0.7, big(0.22)))),
      { moss: 1, damp: 0.6, grime: 1, tone: [0.55, 0.66, 0.34], dirt: hallDirt }
    );
    const floor = wetFloor(floors, normalMap(texture(tex.pavingNormal, f), vec2(0.6)));
    const trim = standard(vec3(0.08), null, 0.6);
    return { wall, floor, block: wall, accent, trim, soil: soil(0.6), water, glow };
  }
  if (name === "gallery") {
    // White plaster: the concrete scan reduced to a faint mottle on near-white, a little green damp at the foot.
    const s = w.mul(0.3) as any;
    const mottle = grey(texture(tex.concrete, s).rgb) as any;
    const walls = weathered(
      r,
      tex,
      ground,
      vec3(0.86, 0.85, 0.83)
        .mul(mottle.mul(0.12).add(0.94))
        .mul(mix(float(0.96), float(1.02), big(0.2))),
      0.92,
      { moss: 0.35, damp: 0.25, grime: 0.35, tone: [0.7, 0.8, 0.55], dirt: [0.42, 0.4, 0.36] }
    );
    const wall = standard(walls.colour, normalMap(texture(tex.concreteNormal, s), vec2(0.15)), walls.roughness);
    // Oak boards 20 cm wide running along x, each 2.4 m long with its ends staggered row by row, each board its own
    // shade and its own stretch of the veneer.
    const row = positionWorld.z.div(0.2).floor() as any;
    const shift = hash(row).mul(2.4) as any;
    const board = positionWorld.x.add(shift).div(2.4).floor() as any;
    const seam = max(
      float(1).sub(
        smoothstep(
          0.0,
          0.03,
          abs(fract(positionWorld.z.div(0.2)).sub(0.5))
            .sub(0.5)
            .abs()
        )
      ),
      float(1).sub(
        smoothstep(
          0.0,
          0.0025,
          abs(fract(positionWorld.x.add(shift).div(2.4)).sub(0.5))
            .sub(0.5)
            .abs()
        )
      )
    ) as any;
    const tone = hash(row.mul(31).add(board.mul(7)))
      .mul(0.22)
      .add(0.9) as any;
    const f = positionWorld.xz.mul(vec2(0.25, 0.5)).add(vec2(board.mul(0.37), row.mul(0.11))) as any;
    const floor = standard(
      texture(tex.oak, f)
        .rgb.mul(vec3(1.05, 1.0, 0.95))
        .mul(tone)
        .mul(float(1).sub(seam.mul(0.55))),
      normalMap(texture(tex.oakNormal, f), vec2(0.7)),
      texture(tex.oakRough, f).r.mul(0.6).add(0.12).add(seam.mul(0.3))
    );
    // Oak beams and planters, the grain along their length.
    const g = vec2(positionWorld.z.mul(0.25), positionWorld.x.add(positionWorld.y).mul(0.5)) as any;
    const accent = standard(texture(tex.oak, g).rgb.mul(vec3(0.78, 0.68, 0.56)), normalMap(texture(tex.oakNormal, g), vec2(0.6)), texture(tex.oakRough, g).r.mul(0.5).add(0.3));
    const block = standard(vec3(0.8, 0.79, 0.77), null, 0.7);
    // The window frames: dark bronze.
    const trim = standard(vec3(0.05, 0.045, 0.04), null, 0.4, 0.6);
    return { wall, floor, block, accent, trim, soil: soil(0.3), water, glow };
  }
  if (name === "night") {
    // Brick at its real size (75 mm a course), each repeat of the scan a little different in tone.
    const s = w.mul(BRICK.scale) as any;
    const nightDirt: [number, number, number] = [0.07, 0.055, 0.045];
    const bricks = weathered(r, tex, ground, texture(tex.brick, s).rgb.mul(mix(float(0.72), float(1.05), big(0.12))), 0.85, {
      moss: 0.9,
      damp: 1,
      grime: 1,
      tone: [0.45, 0.58, 0.32],
      dirt: nightDirt
    });
    const brick = standard(bricks.colour, normalMap(texture(tex.brickNormal, s), vec2(1.1)), bricks.roughness);
    const f = positionWorld.xz.mul(0.28) as any;
    // Polished granite: dark, glossy, the lamps and the moon gleaming in it; mossy and dull along the walls, wet under
    // the open slot.
    const floors = weathered(r, tex, ground, texture(tex.granite, f).rgb.mul(0.55), mix(float(0.06), float(0.22), big(0.3)), {
      moss: 0.8,
      damp: 0.5,
      grime: 1,
      tone: [0.4, 0.52, 0.3],
      dirt: nightDirt
    });
    const floor = wetFloor(floors, normalMap(texture(tex.graniteNormal, f), vec2(0.4)));
    // Pale limestone dressings: the sandstone scan, greyed and lightened, finer.
    const a = w.mul(0.5) as any;
    const stones = weathered(r, tex, ground, mix(vec3(grey(texture(tex.sandstone, a).rgb)), vec3(0.62, 0.6, 0.56), 0.5).mul(1.05), 0.8, {
      moss: 0.7,
      damp: 1,
      grime: 1,
      tone: [0.45, 0.58, 0.32],
      dirt: nightDirt
    });
    const accent = standard(stones.colour, normalMap(texture(tex.sandstoneNormal, a), vec2(0.6)), stones.roughness);
    const trim = standard(vec3(0.045, 0.04, 0.035), null, 0.55, 0.5);
    // The lanterns' warm pools, worked out in these materials alone (real lights would cost every room's every surface):
    // each a point of light falling off with distance, on what faces it.
    let pools: any = float(0);
    for (const l of r.sconces) {
      const c = new THREE.Vector3(...l.at).addScaledVector(new THREE.Vector3(...l.out), 0.27).add(new THREE.Vector3(0, -0.1, 0));
      const to = vec3(c.x, c.y, c.z).sub(positionWorld) as any;
      const d2 = dot(to, to) as any;
      pools = pools.add(
        dot(normalWorld, normalize(to))
          .max(0)
          .mul(float(3.8).div(d2.add(0.12)))
          .mul(float(1).sub(smoothstep(9, 30, d2)))
      );
    }
    const warm = vec3(1, 0.56, 0.24).mul(pools) as any;
    for (const m of [brick, floor, accent, trim]) (m as THREE.MeshStandardNodeMaterial).emissiveNode = ((m as THREE.MeshStandardNodeMaterial).colorNode as any).mul(warm);
    floor.emissiveNode = (floor.emissiveNode as any).add(floors.shine);
    return { wall: brick, floor, block: brick, accent, trim, soil: soil(0.8), water, glow };
  }
  const s = w.mul(0.22) as any;
  const courtDirt: [number, number, number] = [0.3, 0.22, 0.15];
  const stone = weathered(
    r,
    tex,
    ground,
    // The scan's coastal rock, warmed and paled toward a dry honey sandstone (its own green algae greyed out).
    mix(vec3(grey(texture(tex.sandstone, s).rgb)).mul(vec3(1.25, 1.0, 0.72)), vec3(0.62, 0.48, 0.32), 0.3).mul(mix(float(0.85), float(1.1), big(0.1))),
    0.92,
    { moss: 0.35, damp: 0.6, grime: 1, tone: [0.62, 0.66, 0.38], dirt: courtDirt }
  );
  const sandstone = standard(stone.colour, normalMap(texture(tex.sandstoneNormal, s), vec2(1.2)), stone.roughness);
  const a = w.mul(0.45) as any;
  const pale = weathered(r, tex, ground, mix(vec3(grey(texture(tex.sandstone, a).rgb)), vec3(0.8, 0.72, 0.6), 0.6), 0.85, {
    moss: 0.3,
    damp: 0.6,
    grime: 0.8,
    tone: [0.62, 0.66, 0.38],
    dirt: courtDirt
  });
  const accent = standard(pale.colour, normalMap(texture(tex.sandstoneNormal, a), vec2(0.7)), pale.roughness);
  // Flagstones of the same sandstone, worn smooth and pale, laid in rows of flags of every length (world.ts's layout),
  // each cut from its own part of the scan and its own shade; dust and sand packed in the joints, the flags' edges worn
  // darker into them.
  const p = positionWorld as any;
  const row = floor(p.z.div(FLAG_ROW)) as any;
  const rowHash = (k: number) => fract(sin(row.mul(k)).mul(43758.5453)) as any;
  const length = rowHash(12.9898).mul(0.55).add(0.65) as any;
  const u = p.x.add(rowHash(78.233).mul(length)).div(length) as any;
  const flag = floor(u) as any;
  const fu = fract(u) as any;
  const fv = fract(p.z.div(FLAG_ROW)) as any;
  const toJoint = min(min(fu, float(1).sub(fu)).mul(length), min(fv, float(1).sub(fv)).mul(FLAG_ROW)) as any;
  const id = fract(sin(flag.mul(37.13).add(row.mul(91.71))).mul(43758.5453)) as any;
  const fuv = p.xz.mul(0.42).add(vec2(id.mul(3.7), id.mul(5.3))) as any;
  const cut = grey(texture(tex.sandstone, fuv).rgb) as any;
  // Some flags greyer and darker (a different bed of the stone), stains spread over several, sun-bleached patches.
  const odd = smoothstep(0.88, 0.9, fract(id.mul(7.31))) as any;
  const stain = smoothstep(0.5, 0.85, blotch(p.xz.mul(0.16), "g")) as any;
  const honey = mix(vec3(cut).mul(vec3(1.3, 1.08, 0.82)), vec3(0.74, 0.62, 0.47), 0.5) as any;
  const flagColour = mix(honey, honey.mul(vec3(0.84, 0.86, 0.9)), odd)
    .mul(id.mul(0.22).add(0.86))
    .mul(mix(float(0.86), float(1.06), big(0.12)))
    .mul(float(1).sub(stain.mul(0.2))) as any;
  const fine = blotch(worldUv().mul(9)) as any;
  const joint = float(1).sub(smoothstep(0.005, 0.016, toJoint.add(fine.sub(0.5).mul(0.012)))) as any;
  const arris = float(1)
    .sub(smoothstep(0.012, 0.06, toJoint))
    .mul(0.16) as any;
  const sand = texture(tex.sand, p.xz.mul(0.35)).rgb.mul(vec3(0.62, 0.55, 0.45)) as any;
  const floors = weathered(r, tex, ground, mix(flagColour.mul(float(1).sub(arris)), sand, joint), mix(float(0.78), float(0.97), joint), {
    moss: 0.4,
    damp: 0.3,
    grime: 1,
    tone: [0.66, 0.68, 0.4],
    dirt: courtDirt
  });
  const paving = wetFloor(floors, normalMap(texture(tex.sandstoneNormal, fuv), vec2(0.45)));
  return { wall: sandstone, floor: paving, block: sandstone, accent, trim: sandstone, soil: soil(0.12), water, glow };
}

// The pipes (pipes.ts), all rooms in one material, by each part's `aPaint`: rusty iron (dark mill scale eaten through to
// orange rust in blotches), copper gone to verdigris in patches, and paint (green, zinc grey, oxide red, white) chipped
// through to rust. Its blotches are in world space, so the run's joints don't show.
function pipeMaterial() {
  const m = new THREE.MeshStandardNodeMaterial();
  const kind = attribute("aPaint", "float") as any;
  const p = positionWorld as any;
  const a = blotch(vec2(p.x.add(p.z), p.y).mul(1.2)) as any;
  const b = blotch(vec2(p.x.sub(p.z), p.y).mul(4.3), "g") as any;
  const rust = mix(vec3(0.13, 0.055, 0.025), vec3(0.4, 0.18, 0.07), b) as any;
  const scaled = smoothstep(0.32, 0.7, a.add(b.mul(0.3)).sub(0.15)) as any;
  const iron = mix(vec3(0.06, 0.055, 0.05), rust, scaled) as any;
  const verdigris = smoothstep(0.5, 0.75, a) as any;
  const copper = mix(vec3(0.55, 0.3, 0.17), vec3(0.3, 0.5, 0.42), verdigris) as any;
  const paint = select(
    kind.lessThan(2.5),
    vec3(0.09, 0.17, 0.11),
    select(kind.lessThan(3.5), vec3(0.42, 0.44, 0.45), select(kind.lessThan(4.5), vec3(0.3, 0.08, 0.05), vec3(0.78, 0.78, 0.76)))
  ) as any;
  const chipped = smoothstep(0.66, 0.74, b.add(a.mul(0.25))) as any;
  const isIron = float(1).sub(step(0.5, kind)) as any;
  const isCopper = step(0.5, kind).mul(float(1).sub(step(1.5, kind))) as any;
  const painted = step(1.5, kind) as any;
  // Grime settles on their tops, and they darken underneath.
  const under = smoothstep(0.2, -0.8, normalWorld.y).mul(0.35) as any;
  m.colorNode = iron
    .mul(isIron)
    .add(copper.mul(isCopper))
    .add(mix(paint, rust, chipped).mul(painted))
    .mul(float(1).sub(under)) as any;
  m.metalnessNode = isIron
    .mul(float(0.55).sub(scaled.mul(0.45)))
    .add(isCopper.mul(float(0.9).sub(verdigris.mul(0.8))))
    .add(painted.mul(chipped.mul(0.3))) as any;
  m.roughnessNode = isIron
    .mul(mix(float(0.55), float(0.9), scaled))
    .add(isCopper.mul(mix(float(0.32), float(0.85), verdigris)))
    .add(painted.mul(mix(float(0.45), float(0.85), chipped))) as any;
  return m;
}

// How each box is drawn: stone with worn, chipped arrises (the court's sandstone heavily, the night atrium's limestone and
// the hall's concrete a little), the night atrium's piers in real brick courses, and everything else (walls, floors,
// the gallery's crisp plaster and oak) as plain boxes, only their faces that can be seen.
function shapeOf(r: Room, b: Box, i: number) {
  const seen = seenFaces(b, r.boxes);
  const tall = b.max.y - b.min.y;
  if (r.name === "night" && b.kind === "block" && tall > 5) return brickPier(b, 0.53, b.max.y, BRICK.scale, BRICK.joint, i + 1);
  const worn: Partial<Record<RoomName, Partial<Record<Kind, number>>>> = {
    court: { block: 0.075, accent: 0.04 },
    night: { accent: 0.022 },
    hall: { block: 0.012, accent: 0.01 }
  };
  const radius = worn[r.name]?.[b.kind];
  return radius ? stoneBox(b, seen, radius, i + 1) : plainBox(b, seen);
}

// Where water stands in each room: under the night atrium's open slot where the rain comes in, under the joints of the
// pipes that weep, below the hall's slits where rain blows in, round the court's downpipes and its tap. The gallery is
// kept dry.
// How each wet room's walls look in its puddles: which scan, at what scale, how lit; and where the sky begins over the
// walls (the court's cornice; the others are roofed, their sky only through their openings).
const REFLECTS: Record<Exclude<RoomName, "gallery">, { wall: "concrete" | "brick" | "sandstone"; scale: number; tint: [number, number, number]; wallTop: number }> = {
  hall: { wall: "concrete", scale: 0.42, tint: [1.15, 0.8, 0.5], wallTop: 99 },
  night: { wall: "brick", scale: 1 / (14 * 0.075), tint: [0.09, 0.07, 0.09], wallTop: 99 },
  court: { wall: "sandstone", scale: 0.22, tint: [1.5, 1.2, 0.85], wallTop: 7.85 }
};
const SPOUTS: Partial<Record<RoomName, [number, number][]>> = {
  court: [
    [-7.5, 8.42],
    [1.2, 8.42],
    [11.4, -1.8],
    [3, -5.3]
  ]
};
function wetFor(r: Room, drips: { floor: THREE.Vector3 }[]) {
  if (r.name === "gallery") return undefined;
  const list: [number, number, number][] = drips.map((d, i) => [d.floor.x, d.floor.z, 0.6 + ((i * 0.37) % 1) * 0.5]);
  if (r.name === "hall")
    list.push([8.0, -5.4, 1.3], [7.9, 1.9, 1.0], [8.0, 5.4, 1.2], [8.2, -1.9, 0.8], [2.4, -6.2, 1.0], [-1.6, 2.6, 1.5], [3.6, -2.4, 1.1], [-4.8, -3.2, 1.3], [0.8, -0.6, 0.7], [-6.4, 5.6, 0.9]);
  if (r.name === "court") list.push([-7.5, 8.0, 1.2], [1.2, 8.0, 1.1], [10.9, -1.8, 1.3], [3, -4.8, 1.0], [-0.5, 4.2, 1.3], [-4.2, -2.6, 1.0], [5.2, 2.6, 0.9], [9.5, -4.6, 0.8]);
  if (r.name === "night") list.push([-4.6, 0.3, 1.4], [3.8, -0.4, 1.6], [-0.2, 2.2, 0.9], [5.8, 0.6, 0.9], [-8.8, -5.6, 0.8], [-6.5, 5.4, 1.1], [8.6, 2.2, 1.0], [-2.2, -5.4, 1.0], [0.4, 5.6, 0.9]);
  const pools = puddles(list);
  if (r.name !== "night") return pools;
  // Under the slot, a long wet strip, deepest in its middle.
  return (x: number, z: number) => Math.max(pools(x, z), (Math.abs(x) < 7.4 && Math.abs(z) < 1.6 ? 1 - Math.abs(z) / 1.6 : 0) * (Math.sin(x * 1.3) * 0.3 + Math.sin(x * 0.47 + 1) * 0.4 + 0.45));
}

// The sky round everything: a gradient from the horizon up, a glow toward the sun, and stars at night.
const skyLow = uniform(new THREE.Color());
const skyHigh = uniform(new THREE.Color());
const skyGlow = uniform(1);
const skyStars = uniform(0);
const skySun = uniform(new THREE.Vector3(0, 1, 0));
const skyClouds = uniform(0);

// The heavy part of building the rooms, with no materials in it: each room's pipes, its ground map and its stone,
// merged a kind at a time. Done behind the loader, a step at a time with a break between, while the scans download: done
// in one go, it was a frame of a second or more (several on a phone), long enough for a phone to give up on the tab.
type Prepared = { pipes: ReturnType<typeof buildPipes>; ground: Ground; byKind: Map<Kind, THREE.BufferGeometry> };
async function prepareRooms(tier: QualityTier) {
  // A break for the page to draw the loader (a message, not a timer, which a hidden tab holds back to a second).
  const pause = () =>
    new Promise((resolve) => {
      const channel = new MessageChannel();
      channel.port1.onmessage = resolve;
      channel.port2.postMessage(0);
    });
  // A break whenever this has run for a few tens of milliseconds, so no frame of the loader waits long.
  let since = performance.now();
  const breathe = async () => {
    if (performance.now() - since < 25) return;
    await pause();
    since = performance.now();
  };
  const out = new Map<RoomName, Prepared>();
  for (const r of ROOMS) {
    const pipes = buildPipes(r.name, tier);
    await breathe();
    const ground = bakeGround(r, wetFor(r, pipes.drips));
    ground.drips.push(...pipes.drips);
    await breathe();
    // One mesh a material: every box of that kind, merged.
    const lists = new Map<Kind, THREE.BufferGeometry[]>();
    const put = (kind: Kind, g: THREE.BufferGeometry) => {
      const list = lists.get(kind) ?? [];
      list.push(g);
      lists.set(kind, list);
    };
    for (let i = 0; i < r.boxes.length; i++) {
      const b = r.boxes[i];
      if (b.kind === "hidden") continue;
      put(b.kind, shapeOf(r, b, i));
      await breathe();
    }
    for (const l of r.sconces) {
      const parts = lantern(new THREE.Vector3(...l.at), new THREE.Vector3(...l.out), l.at[1] + 0.3);
      parts.iron.forEach((g) => put("trim", g));
      parts.glass.forEach((g) => put("glow", g));
    }
    const byKind = new Map<Kind, THREE.BufferGeometry>();
    for (const [kind, list] of lists) {
      byKind.set(kind, mergeGeometries(list)!);
      list.forEach((x) => x.dispose());
    }
    out.set(r.name, { pipes, ground, byKind });
    await breathe();
  }
  return out;
}

export function Rooms({ name }: { name: RoomName }) {
  // Plants are counted by the tier the visit started on, so Auto stepping down never rebuilds them.
  const { tier } = useQuality();
  const startTier = useRef(tier).current;
  // Started before the scans are asked for, so the two go on together. Taken once a visit (the next visit builds again:
  // what this one took is disposed when it ends).
  const buildKey = useMemo(() => ["portal-build", startTier] as [string, QualityTier], [startTier]);
  preload(() => prepareRooms(startTier), buildKey);
  const tex = useTextures();
  const prepared = useRef<Map<RoomName, Prepared> | null>(null);
  if (!prepared.current) prepared.current = suspendRetried(() => prepareRooms(startTier), buildKey);
  useEffect(() => clear(buildKey), [buildKey]);
  const { scene } = useThree();
  const parts = useMemo(() => {
    const geometries: THREE.BufferGeometry[] = [];
    const materials: THREE.Material[] = [];
    const textures: THREE.Texture[] = [];
    const groups = new Map<RoomName, THREE.Group>();
    const plants = plantMaterials({ colour: tex.bark, normal: tex.barkNormal });
    materials.push(...Object.values(plants));
    const pipe = pipeMaterial();
    materials.push(pipe);
    for (const r of ROOMS) {
      const { pipes, ground, byKind } = prepared.current!.get(r.name)!;
      // What its puddles reflect: the room's box, its walls, sky and lamps (see `weathered`).
      if (r.name !== "gallery") {
        const look = REFLECTS[r.name as Exclude<RoomName, "gallery">];
        ground.reflection = {
          min: r.inside.min.clone(),
          max: r.inside.max.clone().setY(Math.min(r.inside.max.y, 14)),
          wall: tex[look.wall],
          scale: look.scale,
          tint: look.tint,
          wallTop: look.wallTop,
          lamps: [
            ...r.sconces.map((l) => ({
              at: new THREE.Vector3(...l.at).addScaledVector(new THREE.Vector3(...l.out), 0.27).add(new THREE.Vector3(0, -0.1, 0)),
              colour: [9, 4.6, 1.8] as [number, number, number],
              size: 0.12
            })),
            ...r.lamps.map((l) => ({ at: new THREE.Vector3(...l.pos), colour: [7, 3.6, 1.5] as [number, number, number], size: 0.2 }))
          ],
          ripples: [...pipes.drips.map((d) => d.floor), ...(SPOUTS[r.name] ?? []).map(([x, z]) => new THREE.Vector3(x, 0, z))].slice(0, 10),
          rain: r.name === "night" ? (x: any, z: any) => smoothstep(1.3, 0.9, abs(z)).mul(smoothstep(7.2, 6.8, abs(x))) : undefined
        };
      }
      const m = materialsFor(r, tex, ground);
      materials.push(...new Set(Object.values(m)));
      const group = new THREE.Group();
      for (const [kind, g] of byKind) {
        geometries.push(g);
        const mesh = new THREE.Mesh(g, m[kind as Exclude<Kind, "hidden">]);
        mesh.castShadow = kind !== "glow" && kind !== "water";
        mesh.receiveShadow = kind !== "glow";
        group.add(mesh);
      }
      if (pipes.geometry) {
        geometries.push(pipes.geometry);
        const mesh = new THREE.Mesh(pipes.geometry, pipe);
        mesh.castShadow = mesh.receiveShadow = true;
        group.add(mesh);
      }
      const grown = buildPlants(r, plants, m.block, startTier, ground);
      ground.finish();
      textures.push(ground.texture);
      geometries.push(...grown.geometries);
      group.add(grown.group);
      if (r.name === "court") {
        const birds = buildBirds(startTier === "low" ? 14 : 26);
        geometries.push(birds.geometry);
        materials.push(birds.material);
        group.add(birds.mesh);
      }
      group.visible = false;
      groups.set(r.name, group);
    }
    const skyGeometry = new THREE.SphereGeometry(140, 48, 24);
    geometries.push(skyGeometry);
    const sky = new THREE.MeshBasicNodeMaterial({ side: THREE.BackSide, depthWrite: false });
    {
      const d = normalize(positionWorld) as any;
      const toSun = dot(d, skySun).max(0) as any;
      const cell = floor(d.mul(420)) as any;
      const star = hash(dot(cell, vec3(1, 57, 113))) as any;
      const twinkle = sin(time.mul(star.mul(3).add(1)).add(star.mul(40)))
        .mul(0.35)
        .add(0.65) as any;
      const stars = smoothstep(0.9965, 1, star)
        .mul(twinkle)
        .mul(smoothstep(0.05, 0.3, d.y))
        .mul(skyStars)
        .mul(2.5) as any;
      const clear = mix(skyLow as any, skyHigh as any, smoothstep(-0.05, 0.55, d.y))
        .mul(skyGlow.mul(0.5).add(0.5))
        .add((skyLow as any).mul(toSun.pow(12).mul(skyGlow).mul(2)))
        .add(vec3(0.8, 0.85, 1).mul(stars))
        .add(vec3(0.9, 0.95, 1).mul(smoothstep(0.9995, 0.9998, toSun).mul(skyStars).mul(4))) as any;
      // Clouds: fair-weather heaps on a sheet high overhead, drifting, from the baked noise at three sizes; bright and
      // a little warm where the sun is behind the eye, greyer underneath and in their thick middles, thinning to wisps
      // toward the horizon.
      const sheet = d.xz.div(d.y.max(0.03).add(0.1)).mul(0.45) as any;
      const drift = vec2(time.mul(0.0035), time.mul(0.0012)) as any;
      const heap = (texture(blotches, sheet.add(drift)) as any).r
        .mul(0.58)
        .add((texture(blotches, sheet.mul(2.9).add(drift.mul(1.7)).add(0.31)) as any).g.mul(0.28))
        .add((texture(blotches, sheet.mul(8.3).add(drift.mul(2.6)).add(0.7)) as any).r.mul(0.14)) as any;
      const cover = smoothstep(0.5, 0.68, heap)
        .mul(smoothstep(0.02, 0.2, d.y))
        .mul(skyClouds) as any;
      const thick = smoothstep(0.56, 0.8, heap) as any;
      const lit = mix(vec3(1.0, 0.97, 0.93), skyLow as any, 0.25)
        .mul(toSun.pow(3).mul(0.5).add(1.05))
        .mul(skyGlow.mul(0.35).add(0.6)) as any;
      const shade = mix(skyHigh as any, vec3(0.55, 0.58, 0.64), 0.55).mul(skyGlow.mul(0.35).add(0.6)) as any;
      sky.colorNode = mix(clear, mix(lit, shade, thick.mul(0.75)), cover) as any;
    }
    materials.push(sky);
    const skyMesh = new THREE.Mesh(skyGeometry, sky);
    skyMesh.frustumCulled = false;

    const sun = new THREE.DirectionalLight(0xffffff, 1);
    sun.castShadow = true;
    // A phone's sun shadow at 1k: the map is drawn only when a room comes up, but its memory is held all visit.
    sun.shadow.mapSize.setScalar(isTouch() ? 1024 : 2048);
    sun.shadow.bias = -0.00025;
    sun.shadow.normalBias = 0.012;
    // Nothing that casts a shadow moves far (leaves stir a little about where they are): the map is drawn when a room
    // comes up, and kept.
    sun.shadow.autoUpdate = false;
    const fill = new THREE.HemisphereLight(0xffffff, 0x000000, 1);
    const bounce = new THREE.PointLight(0xffffff, 0, 16, 1.6);
    const lamps = [0, 1].map(() => new THREE.PointLight(0xffffff, 0, 14, 1.8));
    return { geometries, materials, textures, groups, skyMesh, sun, fill, bounce, lamps };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- built once, at the tier the visit started on.
  }, [tex]);
  useDispose(...parts.geometries, ...parts.materials, ...parts.textures);

  // The main camera draws the fine detail the portals' views leave out (plants.ts, DETAIL_LAYER).
  const camera = useThree((st) => st.camera);
  useEffect(() => {
    camera.layers.enable(DETAIL_LAYER);
    return () => camera.layers.disable(DETAIL_LAYER);
  }, [camera]);

  useEffect(() => {
    scene.add(parts.sun.target);
    return () => {
      scene.remove(parts.sun.target);
    };
  }, [scene, parts]);

  // Fits the sun's shadow round a room and points it there.
  const aimSun = (r: Room) => {
    const centre = r.inside.min.clone().add(r.inside.max).multiplyScalar(0.5);
    centre.y = 0;
    parts.sun.position.copy(r.sun.dir).multiplyScalar(45).add(centre);
    parts.sun.target.position.copy(centre);
    parts.sun.updateMatrixWorld();
    parts.sun.target.updateMatrixWorld();
    const cam = parts.sun.shadow.camera as THREE.OrthographicCamera;
    const reach = Math.hypot(r.inside.max.x - r.inside.min.x, r.inside.max.z - r.inside.min.z) / 2 + 1;
    cam.left = cam.bottom = -reach;
    cam.right = cam.top = reach;
    cam.near = 45 - reach - 12;
    cam.far = 45 + reach + 4;
    cam.updateProjectionMatrix();
  };

  const redraw = useMemo(() => ({ frames: 0, warm: 0 }), []);
  // A room's light: its sun or moon, fills, lamps, sky and air.
  const light = (r: Room) => {
    aimSun(r);
    parts.sun.shadow.radius = r.sun.soft;
    parts.sun.color.set(r.sun.colour);
    parts.sun.intensity = r.sun.intensity;
    parts.fill.color.set(r.fill.sky);
    parts.fill.groundColor.set(r.fill.ground);
    parts.fill.intensity = r.fill.intensity;
    parts.bounce.position.set(...r.bounce.pos);
    parts.bounce.color.set(r.bounce.colour);
    parts.bounce.intensity = r.bounce.intensity;
    parts.lamps.forEach((lamp, i) => {
      const l = r.lamps[i];
      lamp.intensity = l ? l.intensity : 0;
      if (l) {
        lamp.position.set(...l.pos);
        lamp.color.set(l.colour);
      }
    });
    skyLow.value.set(r.sky.low);
    skyHigh.value.set(r.sky.high);
    skyGlow.value = r.sky.glow;
    skyStars.value = r.name === "night" ? 1 : 0;
    skyClouds.value = r.name === "court" ? 1 : r.name === "gallery" ? 0.7 : r.name === "hall" ? 0.5 : 0;
    skySun.value.copy(r.sun.dir);
    airTint.value.set(r.air.tint);
    airAmount.value = r.air.amount / 0.06;
    windAmount.value = r.wind;
    sunDirection.value.copy(r.sun.dir);
    sunColour.value.set(r.sun.colour);
    throughLeaf.value = r.name === "court" ? 0.9 : r.name === "night" ? 0.25 : 0.55;
  };
  useEffect(() => {
    for (const [key, group] of parts.groups) group.visible = key === name;
    light(ROOMS.find((x) => x.name === name) ?? ROOMS[0]);
    redraw.frames = 0;
    // eslint-disable-next-line react-hooks/exhaustive-deps -- aimSun reads the memoised parts.
  }, [name, parts, redraw]);

  // The rooms arrive in their own Suspense, perhaps after the engine's warm-up has shown and drawn everything hidden.
  // So they warm themselves: for their first frames behind the loader every room is shown, and the sun's shadow drawn
  // round each in turn, so every room's shaders (the scene's and the shadow's) are built before anyone can switch.
  useFrame(() => {
    if (redraw.warm < 8 && scenePhase.current !== "live") {
      for (const group of parts.groups.values()) group.visible = true;
      aimSun(ROOMS[redraw.warm % ROOMS.length]);
      parts.sun.shadow.needsUpdate = true;
      redraw.warm++;
      return;
    }
    if (redraw.warm < 100) {
      redraw.warm = 100;
      for (const [key, group] of parts.groups) group.visible = key === name;
      aimSun(ROOMS.find((x) => x.name === name) ?? ROOMS[0]);
      redraw.frames = 0;
    }
    if (redraw.frames++ < 60 && redraw.frames % 10 === 1) parts.sun.shadow.needsUpdate = true;
  }, 0.6);

  return (
    <>
      {[...parts.groups.values()].map((g, i) => (
        <primitive key={i} object={g} />
      ))}
      <primitive object={parts.skyMesh} />
      <primitive object={parts.sun} />
      <primitive object={parts.fill} />
      <primitive object={parts.bounce} />
      {parts.lamps.map((l, i) => (
        <primitive key={`lamp${i}`} object={l} />
      ))}
    </>
  );
}
