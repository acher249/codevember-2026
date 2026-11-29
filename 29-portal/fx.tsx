"use client";

import { useFrame } from "@react-three/fiber";
import { useEffect, useMemo } from "react";
import * as THREE from "three/webgpu";
import {
  abs,
  attribute,
  cameraFar,
  cameraNear,
  cameraPosition,
  cross,
  exp,
  float,
  Fn,
  fract,
  length,
  max,
  min,
  mix,
  mx_noise_float,
  normalize,
  perspectiveDepthToViewZ,
  positionGeometry,
  positionView,
  positionWorld,
  screenUV,
  sin,
  smoothstep,
  step,
  uv,
  varying,
  vec3,
  vec4
} from "three/tsl";
import { useDispose } from "../shared/engine/dispose";
import { OVERLAY_LAYER, overlayLink } from "../shared/engine/Post";
import { scenePhase } from "../shared/engine/quality";
import { lehmer } from "../shared/engine/random";
import { clock, edgeColours } from "./look";
import { edgePoint, extent, isOpen } from "./portal";
import { portals } from "./portals";
import { ROOMS, type Opening, type Room } from "./world";

// The air of the hall: the low sun pouring through the four slits as shafts of lit dust, motes drifting through them,
// and the sparks, embers and droplets thrown off the portals' edges.

function useOverlay(material: THREE.Material, build: (sceneZ: any) => void) {
  useEffect(
    () =>
      overlayLink.listen((depth) => {
        build(perspectiveDepthToViewZ(depth.sample(screenUV).r, cameraNear, cameraFar));
      }),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- the builder closes over the memoised objects that come with the material.
    [material]
  );
}

function overlayMaterial(side: THREE.Side = THREE.FrontSide) {
  const material = new THREE.MeshBasicNodeMaterial({ transparent: true, depthWrite: false, depthTest: false, blending: THREE.AdditiveBlending, side });
  material.colorNode = vec4(0, 0, 0, 0);
  return material;
}

// Every room's set shown for the first frames behind the loader, so the overlay pass builds their shaders then rather
// than on the first switch to a room; then only the room on show.
function useWarm(meshes: THREE.Object3D[], shown: (i: number) => boolean) {
  const warm = useMemo(() => ({ frames: 0 }), []);
  useFrame(() => {
    if (warm.frames < 8 && scenePhase.current !== "live") {
      for (const m of meshes) m.visible = true;
      warm.frames++;
    } else if (warm.frames < 100) {
      warm.frames = 100;
      meshes.forEach((m, i) => (m.visible = shown(i)));
    }
  }, 0.6);
}

// Each opening's beam as linear measures of a point: how far back along the sun it lies from the opening's plane, and
// where in the opening that ray came in. A point is lit if it is behind the plane and both fall within the opening.
const sunlit = (p: any, o: Opening, sun: THREE.Vector3, soft: any) => {
  const [ua, va] = ([0, 1, 2] as const).filter((a) => a !== o.axis);
  const at = (v: any, a: number) => (a === 0 ? v.x : a === 1 ? v.y : v.z) as any;
  const sa = sun.getComponent(o.axis);
  const back = float(o.at).sub(at(p, o.axis)).div(sa) as any;
  const u0 = at(p, ua).add(back.mul(sun.getComponent(ua))) as any;
  const v0 = at(p, va).add(back.mul(sun.getComponent(va))) as any;
  const blur = soft.add(back.mul(0.035)) as any;
  const within = (x: any, lo: number, hi: number) => smoothstep(lo, float(lo).add(blur), x).mul(float(1).sub(smoothstep(float(hi).sub(blur), hi, x))) as any;
  return within(u0, o.u[0], o.u[1])
    .mul(within(v0, o.v[0], o.v[1]))
    .mul(step(0, back)) as any;
};
export const inSun = (p: any, r: Room) => {
  if (!r.openings.length) return float(0.4) as any;
  let sum: any = float(0);
  for (const o of r.openings) sum = sum.add(sunlit(p, o, r.sun.dir, float(0.08)));
  return sum.mul(smoothstep(-0.2, 0.3, p.y)) as any;
};

// The shafts: along each pixel's ray, the stretch inside each opening's beam (the beam is a slanted box, so its bounds
// are four pairs of planes), cut short by the scene, as lit dust that thickens and drifts. Every room's are built at load
// and the one on show is shown, so a new room compiles nothing.
function shaftsFor(room: Room, sceneZ: any) {
  const sun = room.sun.dir;
  const colour = new THREE.Color(room.shafts.colour);
  return Fn(() => {
    const o = cameraPosition as any;
    const d = normalize(positionWorld.sub(cameraPosition)) as any;
    const dv = normalize(positionView) as any;
    const tScene = sceneZ.div(min(dv.z, -1e-4)) as any;
    const at = (v: any, a: number) => (a === 0 ? v.x : a === 1 ? v.y : v.z) as any;
    let light: any = float(0);
    // Where along the ray the lit stretches lie, weighted by how much each holds, for the dust's one noise.
    let weighted: any = float(0);
    for (const op of room.openings) {
      const [ua, va] = ([0, 1, 2] as const).filter((a) => a !== op.axis);
      const sa = sun.getComponent(op.axis);
      // f(t) = f0 + t * fd for each measure along the ray; each kept within [lo, hi].
      const backAt = (v: any) => float(op.at).sub(at(v, op.axis)).div(sa) as any;
      const backD = at(d, op.axis).negate().div(sa) as any;
      const measures = [
        { f0: backAt(o), fd: backD, lo: 0, hi: 40 },
        { f0: at(o, ua).add(backAt(o).mul(sun.getComponent(ua))), fd: at(d, ua).add(backD.mul(sun.getComponent(ua))), lo: op.u[0], hi: op.u[1] },
        { f0: at(o, va).add(backAt(o).mul(sun.getComponent(va))), fd: at(d, va).add(backD.mul(sun.getComponent(va))), lo: op.v[0], hi: op.v[1] },
        { f0: o.y, fd: d.y, lo: room.inside.min.y, hi: Math.min(room.inside.max.y, 30) }
      ];
      let enter: any = float(0);
      let leave: any = tScene;
      for (const m of measures) {
        const fd = (m.fd as any).add(1e-5) as any;
        const a = float(m.lo).sub(m.f0).div(fd) as any;
        const b = float(m.hi).sub(m.f0).div(fd) as any;
        enter = max(enter, min(a, b));
        leave = min(leave, max(a, b));
      }
      const span = leave.sub(enter).max(0) as any;
      const middle = enter.add(leave).mul(0.5) as any;
      const mid = o.add(d.mul(middle)) as any;
      // Softened toward the beam's sides, and dimmer the further it has come.
      const edge = sunlit(mid, op, sun, float(0.12)) as any;
      const lit = span.mul(edge).mul(exp(backAt(mid).mul(-0.05))) as any;
      light = light.add(lit);
      weighted = weighted.add(lit.mul(middle));
    }
    const mid = o.add(d.mul(weighted.div(light.max(1e-4)))) as any;
    // Dust in drifting clouds: thick in some places, nearly clear in others.
    const dust = mx_noise_float(mid.mul(0.45).add(vec3(clock.mul(0.03), clock.mul(0.012), 0)))
      .mul(0.5)
      .add(0.72) as any;
    const glow = float(1).sub(exp(light.mul(dust).mul(-0.06))) as any;
    return vec4(vec3(colour.r, colour.g, colour.b).mul(glow).mul(room.shafts.strength), 1);
  })();
}

export function SunShafts({ room }: { room: Room }) {
  const parts = useMemo(
    () =>
      ROOMS.filter((r) => r.openings.length).map((r) => {
        const size = r.inside.max.clone().sub(r.inside.min).addScalar(1);
        const geometry = new THREE.BoxGeometry(size.x, Math.min(size.y, 40), size.z);
        const centre = r.inside.min.clone().add(r.inside.max).multiplyScalar(0.5);
        geometry.translate(centre.x, Math.min(centre.y, 20), centre.z);
        const material = overlayMaterial(THREE.BackSide);
        const mesh = new THREE.Mesh(geometry, material);
        mesh.layers.set(OVERLAY_LAYER);
        mesh.frustumCulled = false;
        mesh.visible = false;
        return { room: r, geometry, material, mesh };
      }),
    []
  );
  useDispose(...parts.flatMap((p) => [p.geometry, p.material]));

  useEffect(
    () =>
      overlayLink.listen((depth) => {
        const sceneZ = perspectiveDepthToViewZ(depth.sample(screenUV).r, cameraNear, cameraFar);
        for (const p of parts) {
          p.material.colorNode = shaftsFor(p.room, sceneZ);
          p.material.needsUpdate = true;
        }
      }),
    [parts]
  );
  useEffect(() => {
    for (const p of parts) p.mesh.visible = p.room.name === room.name;
  }, [parts, room]);
  useWarm(
    parts.map((p) => p.mesh),
    (i) => parts[i].room.name === room.name
  );

  return (
    <>
      {parts.map((p) => (
        <primitive key={p.room.name} object={p.mesh} />
      ))}
    </>
  );
}

// Dust everywhere in a room, seen only where the sun catches it (and a few big soft discs near the lens). One set a
// room, all built at load.
function motesFor(room: Room, count: number, quad: THREE.BufferGeometry) {
  const material = overlayMaterial();
  const mesh = new THREE.InstancedMesh(quad, material, count);
  const identity = new THREE.Matrix4();
  for (let i = 0; i < count; i++) mesh.setMatrixAt(i, identity);
  mesh.frustumCulled = false;
  mesh.layers.set(OVERLAY_LAYER);
  mesh.visible = false;
  const build = (sceneZ: any) => {
    const place = () => {
      const s = attribute("aSeed", "vec4") as any;
      const t = clock as any;
      const lens = step(s.w, 0.05) as any;
      const box = mix(float(9), float(1.4), lens) as any;
      const drift = vec3(sin(t.mul(0.07).add(s.w.mul(40))).mul(0.4), t.mul(s.w.mul(0.02).add(0.008)), sin(t.mul(0.05).add(s.x.mul(30))).mul(0.4)) as any;
      const centre = cameraPosition.add(
        fract(s.xyz.add(drift.div(box)).sub(cameraPosition.div(box)))
          .sub(0.5)
          .mul(box)
      ) as any;
      return { s, lens, centre };
    };
    const a = place();
    const away = length(cameraPosition.sub(a.centre)) as any;
    const radius = mix(a.s.y.mul(0.004).add(0.0016).max(away.mul(0.0011)), a.s.y.mul(0.008).add(0.004), a.lens) as any;
    const toEye = normalize(cameraPosition.sub(a.centre)) as any;
    const right = normalize(cross(vec3(0, 1, 0), toEye).add(vec3(1e-4, 0, 0))) as any;
    const up = cross(toEye, right) as any;
    material.positionNode = a.centre.add(right.mul(positionGeometry.x.mul(radius.mul(2)))).add(up.mul(positionGeometry.y.mul(radius.mul(2)))) as any;
    const b = place();
    const lit = inSun(b.centre, room)
      .mul(1.4)
      .add(room.name === "night" ? 0.012 : 0.025) as any;
    const flash = sin(clock.mul(b.s.x.mul(2.5).add(0.7)).add(b.s.y.mul(60)))
      .max(0)
      .pow(40)
      .mul(step(b.s.z, 0.06))
      .mul(8) as any;
    // The discs near the lens: faint where they hang in shade, glowing where the light catches them.
    const amount = mix(b.s.x.mul(0.8).add(0.2).add(flash), b.s.x.mul(0.08).add(0.05).mul(lit.mul(0.6).add(0.4)), b.lens) as any;
    const tint = new THREE.Color(room.shafts.strength > 0 ? room.shafts.colour : "#fff4e0");
    const colour = varying(vec3(tint.r, tint.g, tint.b).mul(lit).mul(amount)) as any;
    const r = uv().sub(0.5).length() as any;
    const shape = mix(
      float(1).sub(smoothstep(0.05, 0.5, r)),
      float(1)
        .sub(smoothstep(0.3, 0.5, r))
        .mul(float(0.75).add(smoothstep(0.2, 0.45, r).mul(0.25))),
      varying(b.lens)
    ) as any;
    material.colorNode = vec4(colour.mul(shape).mul(step(sceneZ, positionView.z)), 1) as any;
    material.needsUpdate = true;
  };
  return { room, material, mesh, build };
}

export function Motes({ count, room }: { count: number; room: Room }) {
  const parts = useMemo(() => {
    const random = lehmer(4127);
    const seeds = new Float32Array(count * 4);
    for (let i = 0; i < count; i++) seeds.set([random(), random(), random(), random()], i * 4);
    const quad = new THREE.PlaneGeometry(1, 1);
    quad.setAttribute("aSeed", new THREE.InstancedBufferAttribute(seeds, 4));
    return { quad, sets: ROOMS.map((r) => motesFor(r, count, quad)) };
  }, [count]);
  useDispose(parts.quad, ...parts.sets.map((s) => s.material));

  useEffect(
    () =>
      overlayLink.listen((depth) => {
        const sceneZ = perspectiveDepthToViewZ(depth.sample(screenUV).r, cameraNear, cameraFar);
        for (const s of parts.sets) s.build(sceneZ);
      }),
    [parts]
  );
  useEffect(() => {
    for (const s of parts.sets) s.mesh.visible = s.room.name === room.name;
  }, [parts, room]);
  useWarm(
    parts.sets.map((s) => s.mesh),
    (i) => parts.sets[i].room.name === room.name
  );
  return (
    <>
      {parts.sets.map((s) => (
        <primitive key={s.room.name} object={s.mesh} />
      ))}
    </>
  );
}

// What each edge throws off: how many a second, how fast and which way, how long they last, how they fall or rise, and
// whether they are round or square.
const THROW: { rate: number; out: number; off: number; life: number[]; lift: number; drag: number; size: number[]; square: number; burst: number; swirl?: number }[] = [
  // Ember: slow embers that drift up and away.
  { rate: 70, out: 0.25, off: 0.12, life: [1.2, 2.4], lift: 0.7, drag: 1.2, size: [0.008, 0.02], square: 0, burst: 160 },
  // Plasma: quick hot sparks.
  { rate: 110, out: 2.2, off: 0.6, life: [0.25, 0.6], lift: -2, drag: 3.5, size: [0.005, 0.012], square: 0, burst: 260 },
  // Ink: a few iridescent motes, lazy.
  { rate: 24, out: 0.12, off: 0.08, life: [2, 3.5], lift: 0.05, drag: 0.6, size: [0.01, 0.024], square: 0, burst: 70 },
  // Pixels: blocks that hop off and blink out.
  { rate: 80, out: 0.5, off: 0.2, life: [0.4, 1.0], lift: -1.5, drag: 1.5, size: [0.016, 0.03], square: 1, burst: 200 },
  // Mercury: droplets that fall.
  { rate: 18, out: 0.4, off: 0.35, life: [0.8, 1.4], lift: -9.8, drag: 0.2, size: [0.008, 0.02], square: 0, burst: 90 },
  // Singularity: motes drawn in, spiralling.
  { rate: 50, out: -0.5, off: 0.05, life: [0.8, 1.6], lift: 0, drag: 0.4, size: [0.006, 0.014], square: 0, burst: 140, swirl: 2.2 },
  // Storm: hot sparks spat out with the bolts.
  { rate: 70, out: 3.2, off: 0.4, life: [0.15, 0.4], lift: -3, drag: 4, size: [0.004, 0.01], square: 0, burst: 300 },
  // Frost: snow drifting off and down.
  { rate: 45, out: 0.2, off: 0.15, life: [2, 3.5], lift: -0.4, drag: 1.4, size: [0.008, 0.018], square: 0, burst: 120 }
];

const MAX = 2400;
type Spark = { age: number; life: number; p: THREE.Vector3; v: THREE.Vector3; size: number; portal: number; seed: number };

export const sparkBursts: { portal: number; strength: number }[] = [];

export function Sparks({ edge }: { edge: number }) {
  const parts = useMemo(() => {
    const quad = new THREE.PlaneGeometry(1, 1);
    const place = new Float32Array(MAX * 4);
    const tint = new Float32Array(MAX * 4);
    const placeAttribute = new THREE.InstancedBufferAttribute(place, 4).setUsage(THREE.DynamicDrawUsage);
    const tintAttribute = new THREE.InstancedBufferAttribute(tint, 4).setUsage(THREE.DynamicDrawUsage);
    quad.setAttribute("aPlace", placeAttribute);
    quad.setAttribute("aTint", tintAttribute);
    const material = overlayMaterial();
    const mesh = new THREE.InstancedMesh(quad, material, MAX);
    const identity = new THREE.Matrix4();
    for (let k = 0; k < MAX; k++) mesh.setMatrixAt(k, identity);
    mesh.frustumCulled = false;
    mesh.layers.set(OVERLAY_LAYER);
    mesh.count = 0;
    const pool: Spark[] = Array.from({ length: MAX }, () => ({ age: 0, life: 1, p: new THREE.Vector3(), v: new THREE.Vector3(), size: 0, portal: 0, seed: 0 }));
    const free = pool.map((_, i) => MAX - 1 - i);
    const live: number[] = [];
    return { quad, material, mesh, place, tint, placeAttribute, tintAttribute, live, free, pool, owed: new Array(16).fill(0) };
  }, []);
  useDispose(parts.quad, parts.material);

  // Colours per portal: set from the edge's pair.
  const colours = useMemo(() => portals.map(() => [new THREE.Color(), new THREE.Color()] as const), []);
  useEffect(() => {
    colours.forEach((pair, i) => {
      const [deep, hot] = edgeColours(edge, i);
      pair[0].copy(deep);
      pair[1].copy(hot);
    });
    while (parts.live.length) parts.free.push(parts.live.pop()!);
  }, [edge, colours, parts]);

  useOverlay(parts.material, (sceneZ) => {
    const place = attribute("aPlace", "vec4") as any;
    const tint = attribute("aTint", "vec4") as any;
    const toEye = normalize(cameraPosition.sub(place.xyz)) as any;
    const right = normalize(cross(vec3(0, 1, 0), toEye).add(vec3(1e-4, 0, 0))) as any;
    const up = cross(toEye, right) as any;
    const away = length(cameraPosition.sub(place.xyz)) as any;
    const size = place.w.max(away.mul(0.0012)) as any;
    parts.material.positionNode = place.xyz.add(right.mul(positionGeometry.x.mul(size.mul(2)))).add(up.mul(positionGeometry.y.mul(size.mul(2)))) as any;
    const r = uv().sub(0.5) as any;
    const round = float(1).sub(smoothstep(0.1, 0.5, length(r))) as any;
    const square = float(1).sub(smoothstep(0.38, 0.5, max(abs(r.x), abs(r.y)))) as any;
    const shape = mix(round, square, varying(tint.w.greaterThan(0.5).select(float(1), float(0)))) as any;
    const fade = varying(place.w.div(size).min(1).pow(2)) as any;
    parts.material.colorNode = vec4((varying(tint.xyz) as any).mul(shape).mul(fade).mul(step(sceneZ, positionView.z)), 1) as any;
    parts.material.needsUpdate = true;
  });

  const random = useMemo(() => lehmer(991), []);
  const at = useMemo(() => new THREE.Vector3(), []);
  const out = useMemo(() => new THREE.Vector3(), []);
  const colour = useMemo(() => new THREE.Color(), []);
  const swirlTo = useMemo(() => new THREE.Vector3(), []);
  const spin = useMemo(() => new THREE.Vector3(), []);

  useFrame((_, raw) => {
    const dt = Math.min(raw, 1 / 20);
    const kind = THROW[edge] ?? THROW[0];
    const emit = (portal: number, n: number) => {
      const p = portals[portal];
      for (let k = 0; k < n; k++) {
        const index = parts.free.pop();
        if (index === undefined) return;
        const spark = parts.pool[index];
        parts.live.push(index);
        const theta = random() * Math.PI * 2;
        const cx = Math.cos(theta);
        const cy = Math.sin(theta);
        const e = edgePoint(p, theta);
        const s = extent(p);
        at.copy(p.pos)
          .addScaledVector(p.right, e.x * s)
          .addScaledVector(p.up, e.y * s)
          .addScaledVector(p.normal, 0.02);
        out
          .set(0, 0, 0)
          .addScaledVector(p.right, cx)
          .addScaledVector(p.up, cy)
          .multiplyScalar(kind.out * (0.4 + random() * 0.9))
          .addScaledVector(p.normal, kind.off * (0.3 + random()));
        spark.p.copy(at);
        spark.v.copy(out).addScaledVector(p.vel, 0.6);
        spark.age = 0;
        spark.life = kind.life[0] + random() * (kind.life[1] - kind.life[0]);
        spark.size = kind.size[0] + random() * (kind.size[1] - kind.size[0]);
        spark.portal = portal;
        spark.seed = random();
      }
    };
    for (const p of portals) {
      if (!isOpen(p) || p.scale < 0.05) continue;
      parts.owed[p.index] += kind.rate * dt * extent(p) * p.energy * p.energy;
      const n = Math.floor(parts.owed[p.index]);
      parts.owed[p.index] -= n;
      emit(p.index, n);
    }
    while (sparkBursts.length) {
      const b = sparkBursts.pop()!;
      emit(b.portal, Math.round(kind.burst * b.strength));
    }

    let n = 0;
    for (let i = parts.live.length - 1; i >= 0; i--) {
      const s = parts.pool[parts.live[i]];
      s.age += dt;
      if (s.age >= s.life) {
        parts.free.push(parts.live[i]);
        parts.live[i] = parts.live[parts.live.length - 1];
        parts.live.pop();
        continue;
      }
      s.v.y += kind.lift * dt;
      if (kind.swirl) {
        // Drawn round and in toward the portal it came from.
        const p = portals[s.portal];
        swirlTo.copy(p.pos).sub(s.p);
        spin.crossVectors(p.normal, swirlTo).multiplyScalar(kind.swirl);
        s.v.addScaledVector(spin, dt).addScaledVector(swirlTo, dt * 1.5);
      }
      s.v.multiplyScalar(Math.exp(-kind.drag * dt));
      s.p.addScaledVector(s.v, dt);
      const k = s.age / s.life;
      const fade = (1 - k) * Math.min(1, s.age * 20);
      const flicker = kind.square ? (Math.sin(s.seed * 90 + s.age * 40) > -0.2 ? 1 : 0.1) : 0.75 + 0.25 * Math.sin(s.seed * 50 + s.age * 30);
      colour.copy(colours[s.portal][1]).lerp(colours[s.portal][0], Math.min(1, k * 1.4));
      const bright = (edge === 4 || edge === 7 ? 1.6 : 3.2) * fade * flicker;
      if (n >= MAX) break;
      parts.place.set([s.p.x, s.p.y, s.p.z, s.size * (edge === 0 ? 1 - k * 0.5 : 1)], n * 4);
      parts.tint.set([colour.r * bright, colour.g * bright, colour.b * bright, kind.square], n * 4);
      n++;
    }
    parts.mesh.count = n;
    parts.placeAttribute.needsUpdate = true;
    parts.tintAttribute.needsUpdate = true;
  });

  return <primitive object={parts.mesh} />;
}
