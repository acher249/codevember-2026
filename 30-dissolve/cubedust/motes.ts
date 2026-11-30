/* eslint-disable @typescript-eslint/no-explicit-any -- TSL's node types do not model every operator. */
import * as THREE from "three/webgpu";
import { Fn, If, clamp, cos, cross, dot, exp, float, instanceIndex, instancedArray, int, length, max, mix, normalize, positionGeometry, pow, sin, smoothstep, step, uniform, uv, varying, vec3, vec4 } from "three/tsl";

// The dust round the cubes, after Dust's sand (days/30-dissolve/dust/sand.ts): grains let off the cubes as they crack
// away, trail behind them as they tumble, puff up where they land, and make up the cubes that crumble in the air. Each is
// a glittering fleck in its cube's colour, riding the same slow curl-noise wind and stirred by the pointer the way Dust's
// is (its two eddies behind the hand, at two thirds the strength). Once the thank-you stands, a few of them drift in to
// glitter round the letters' edges; brought back, every grain streams home to where its cube sat in the calendar.
// Everything is in the month's own frame, as the cubes are. The grains live in a ring: the CPU hands each frame's new
// ones to a small pass that writes them over the oldest, and one pass moves them all.

export const POOL = 65536;
export const EMITS = 2048;
export const HALO = 8192;
// A grain's size, in metres, before its own share (0.5 to 1.7 or so).
const GRAIN = 0.016;

// A slow wind with no sources or sinks: the curl of a few crossed sine fields, drifting in time (as Dust's).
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

export type Motes = ReturnType<typeof createMotes>;

export function createMotes() {
  // Where each grain is (w: 1 while it lives), how it moves (w: when it was let off), its colour (w: its own random), and
  // where its cube sat in the calendar (w: its size).
  const pos = instancedArray(POOL, "vec4") as any;
  const vel = instancedArray(POOL, "vec4") as any;
  const looks = instancedArray(POOL, "vec4") as any;
  const homes = instancedArray(POOL, "vec4") as any;
  // This frame's new grains, four rows each: (place, slot), (velocity, 1 if there is one), (colour, random), (home, size).
  const emitted = new Float32Array(EMITS * 16);
  const emits = instancedArray(emitted, "vec4") as any;
  // The points round the letters' edges that the halo's grains drift in to.
  const halo = instancedArray(new Float32Array(HALO * 4), "vec4") as any;

  const u = {
    clock: uniform(0),
    dt: uniform(0),
    eye: uniform(new THREE.Vector3(0, 0, 15)),
    pointer: uniform(new THREE.Vector3(0, 0, -100)),
    pointerVel: uniform(new THREE.Vector3()),
    air: uniform(new THREE.Vector3()),
    airRadii: uniform(new THREE.Vector3(6, 5, 3.5)),
    floor: uniform(-5),
    // When the grains were sent home (far off: never).
    homeAt: uniform(1e9),
    // The halo round the letters, 0 to 1, and how many points it has.
    gather: uniform(0),
    haloCount: uniform(1),
    // The letters' box (middle, half sizes), and how hard the loose dust is kept off them.
    words: uniform(new THREE.Vector3()),
    wordsHalf: uniform(new THREE.Vector3(1, 1, 0.3)),
    clear: uniform(0),
    camRight: uniform(new THREE.Vector3(1, 0, 0)),
    camUp: uniform(new THREE.Vector3(0, 1, 0))
  };
  const clock = u.clock as any;
  const dt = u.dt as any;

  const emit = Fn(() => {
    const j = instanceIndex.mul(4) as any;
    const a = emits.element(j) as any;
    const b = emits.element(j.add(1)) as any;
    If(b.w.greaterThan(0.5), () => {
      const slot = int(a.w) as any;
      pos.element(slot).assign(vec4(a.xyz, 1));
      vel.element(slot).assign(vec4(b.xyz, clock));
      looks.element(slot).assign(emits.element(j.add(2)));
      homes.element(slot).assign(emits.element(j.add(3)));
    });
  })().compute(EMITS);

  // A grain is one of the halo's if its own random says so: about one in five.
  const haloOf = (seed: any) => step(seed.mul(13.7).fract(), 0.2) as any;

  const update = Fn(() => {
    const i = instanceIndex;
    const p = pos.element(i) as any;
    If(p.w.greaterThan(0.5), () => {
      const v = vel.element(i) as any;
      const k = looks.element(i) as any;
      const h = homes.element(i) as any;
      const q = p.xyz.toVar() as any;
      const seed = k.w.toVar() as any;
      const r1 = seed.mul(91.7).fract().toVar() as any;
      const r2 = seed.mul(57.3).fract().toVar() as any;
      const age = clock.sub(v.w).toVar() as any;
      const acc = vec3(0).toVar() as any;
      const alive = float(1).toVar() as any;
      If(clock.greaterThan(u.homeAt), () => {
        // Home: each in its turn drawn back on a spring stiffening as it goes, swirling at first, gone as it arrives.
        const t = clamp(clock.sub(u.homeAt).sub(r1.mul(1.3)).div(1.5), 0, 1) as any;
        const stiff = t.mul(t).mul(70) as any;
        acc.assign(h.xyz.sub(q).mul(stiff).sub(v.xyz.mul(stiff.sqrt().mul(2))).add(curl(q.mul(0.8), clock).mul(float(1).sub(t)).mul(0.8)));
        If(t.greaterThan(0.97).or(length(h.xyz.sub(q)).lessThan(0.05).and(t.greaterThan(0.25))), () => {
          alive.assign(0);
        });
      }).Else(() => {
        // The wind, and the throw it was let off with given up over its first moments; crumbs fall a little at first.
        // While the message stands the loose dust settles, the wind dropping and the grains sinking, so the words are clear.
        const settling = u.gather.mul(float(1).sub(haloOf(seed))) as any;
        const wind = curl(q.mul(0.9), clock).mul(0.8).mul(float(1).sub(settling.mul(0.75))) as any;
        const drag = mix(float(0.6), float(2), r1).mul(smoothstep(0, 0.7, age).mul(0.8).add(0.2)) as any;
        const crumb = step(0.82, r2) as any;
        const fall = float(0.06).add(crumb.mul(1.4).mul(exp(age.div(-1.8)))).add(settling.mul(mix(float(0.25), float(0.6), r1))) as any;
        acc.assign(wind.sub(v.xyz).mul(drag).sub(vec3(0, fall, 0)));
        // The hand stirs whatever lies along its line of sight (as Dust's): dragging it along the way it moves, shoving it
        // aside, and behind a moving hand two eddies, one each side of its path, turning opposite ways; at 0.67.
        const toGrain = q.sub(u.eye) as any;
        const sight = normalize(u.pointer.sub(u.eye)) as any;
        const along = toGrain.dot(sight) as any;
        const off = toGrain.dot(toGrain).sub(along.mul(along)) as any;
        const near = exp(off.div(-0.7)) as any;
        const aside = normalize(toGrain.sub(sight.mul(along)).add(vec3(0, 1e-4, 0))) as any;
        const speed = length(u.pointerVel) as any;
        const across = cross(sight, u.pointerVel.add(vec3(1e-4, 0, 0))) as any;
        const side = dot(aside, across).sign() as any;
        const eddy = cross(sight, aside).mul(side).mul(exp(off.div(-1.2))).mul(speed.mul(0.6)) as any;
        const stir = u.pointerVel
          .mul(near)
          .mul(3)
          .add(aside.mul(near).mul(speed.mul(1.6).add(0.8)))
          .add(eddy)
          .mul(0.67) as any;
        acc.addAssign(stir.mul(3));
        // Kept in the air round the calendar (or the message), pushed back softly past its edge.
        const rel = q.sub(u.air).div(u.airRadii) as any;
        acc.subAssign(q.sub(u.air).mul(max(length(rel).sub(1), 0)).mul(1.4));
        // The halo's grains drift in to the letters' edges and hang there, trembling; the rest are kept off the words.
        const mine = haloOf(seed).mul(u.gather) as any;
        // Each a little off its point, so the outline is a fine glittering band rather than beads.
        const target = halo
          .element(int(seed.mul(7919.3).fract().mul(u.haloCount)))
          .xyz.add(vec3(r1.sub(0.5), r2.sub(0.5), seed.mul(3.3).fract().sub(0.5)).mul(0.05)) as any;
        const pull = mine.mul(mine).mul(22) as any;
        acc.addAssign(target.sub(q).mul(pull).sub(v.xyz.mul(pull.sqrt().mul(1.6))).add(curl(q.mul(4), clock.mul(2)).mul(0.04).mul(mine)));
        const inWords = q.sub(u.words) as any;
        // A clear margin round the whole message, the small line included, through its depth and well in front: any loose
        // grain in it pushed out across the nearer edge (up, down, or to the side) and slowed, so nothing crosses the words.
        const margin = float(0.45) as any;
        const outX = inWords.x.abs().sub(u.wordsHalf.x.add(margin)) as any;
        const outY = inWords.y.abs().sub(u.wordsHalf.y.add(margin)) as any;
        const over = float(1).sub(smoothstep(-0.25, 0, outX)).mul(float(1).sub(smoothstep(-0.25, 0, outY))) as any;
        const depth = float(1).sub(smoothstep(u.wordsHalf.z.add(1.5), u.wordsHalf.z.add(2.5), inWords.z.abs())) as any;
        const keep = over.mul(depth).mul(u.clear).mul(float(1).sub(haloOf(seed))) as any;
        const sideways = outX.greaterThan(outY) as any;
        const away = sideways.select(vec3(inWords.x.sign(), 0, 0), vec3(0, inWords.y.sign(), 0)) as any;
        acc.addAssign(away.mul(12).sub(v.xyz.mul(2.5)).mul(keep));
      });
      const nv = v.xyz.add(acc.mul(dt)).toVar() as any;
      q.addAssign(nv.mul(dt));
      // Settling on the floor rather than through it.
      If(q.y.lessThan(u.floor.add(0.008)), () => {
        q.y.assign(u.floor.add(0.008));
        nv.assign(vec3(nv.x.mul(0.5), nv.y.abs().mul(0.2), nv.z.mul(0.5)));
      });
      p.assign(vec4(q, alive));
      v.assign(vec4(nv, v.w));
    });
  })().compute(POOL);

  // Every grain in one draw: a round fleck square to the eye, at no size unless it lives.
  const geometry = new THREE.PlaneGeometry(1, 1);
  const material = new THREE.MeshBasicNodeMaterial();
  const P = pos.element(instanceIndex) as any;
  const V = vel.element(instanceIndex) as any;
  const K = looks.element(instanceIndex) as any;
  const H = homes.element(instanceIndex) as any;
  const seed = K.w as any;
  // Each grain a facet tumbling in the light, now and then turning its face to it and flashing; the halo's oftener.
  const ringed = haloOf(seed).mul(u.gather) as any;
  const tumble = sin(clock.mul(mix(float(1.5), float(5), seed.mul(13.1).fract())).add(seed.mul(80))) as any;
  const glint = pow(max(tumble, 0), mix(float(28), float(8), ringed)).mul(step(mix(float(0.55), float(0), ringed), seed.mul(7.7).fract())) as any;
  // Born small and grown in a moment, so nothing pops.
  const grown = smoothstep(0, 0.12, clock.sub(V.w)) as any;
  const size = H.w.mul(GRAIN).mul(grown).mul(glint.mul(0.6).add(1)).mul(mix(float(1), float(0.85), ringed)).mul(step(0.5, P.w)) as any;
  material.positionNode = P.xyz.add(u.camRight.mul(positionGeometry.x.mul(size))).add(u.camUp.mul(positionGeometry.y.mul(size))) as any;
  // Its own colour, a little richer and a shade lighter or darker; the halo's warmed toward gold.
  const base = K.rgb as any;
  const grey = dot(base, vec3(0.299, 0.587, 0.114)) as any;
  const own = mix(vec3(grey), base, 1.3).max(0).mul(mix(float(0.8), float(1.2), seed.mul(31.3).fract())) as any;
  // The halo's warmed to a pale gold, a little brighter than the letters' cubes so the outline sparkles round them.
  const lit = mix(own, own.mul(0.25).add(color3("#ffe2b0").mul(1.05)), ringed.mul(0.85)) as any;
  const shade = varying(lit.add(color3("#fff3e0").mul(glint.mul(2.2)))) as any;
  const r = uv().sub(0.5).length() as any;
  material.colorNode = vec4(shade.mul(float(1.12).sub(r.mul(0.5)).min(1.4)), 1) as any;
  material.maskNode = r.lessThan(0.5) as any;
  const mesh = new THREE.Mesh(geometry, material);
  mesh.count = POOL;
  mesh.frustumCulled = false;

  // The glints' light, added over everything: a soft round bloom round each grain as it flashes.
  const haloMaterial = new THREE.MeshBasicNodeMaterial({ transparent: true, depthWrite: false, blending: THREE.AdditiveBlending });
  const shine = glint.mul(mix(float(0.9), float(0.75), ringed)) as any;
  const bloom = H.w.mul(GRAIN).mul(step(0.5, P.w)).mul(step(0.02, shine)).mul(shine.min(1).mul(7).add(2.5)) as any;
  haloMaterial.positionNode = P.xyz.add(u.camRight.mul(positionGeometry.x.mul(bloom))).add(u.camUp.mul(positionGeometry.y.mul(bloom))) as any;
  const light = varying(mix(own, color3("#fff2dc"), 0.6).mul(shine.min(1.5))) as any;
  const fall = exp(uv().sub(0.5).length().mul(2).pow(2).mul(-5)) as any;
  haloMaterial.colorNode = vec4(light.mul(fall).mul(0.5), 1) as any;
  const glow = new THREE.Mesh(geometry, haloMaterial);
  glow.count = POOL;
  glow.frustumCulled = false;
  glow.renderOrder = 3;
  mesh.add(glow);

  // The CPU's side of the ring.
  let next = 0;
  let count = 0;
  let last = 0;
  let live = false;
  // How much of the ring has ever been written: the passes and the draws go no further.
  let used = 0;
  const add = (x: number, y: number, z: number, vx: number, vy: number, vz: number, r: number, g: number, b: number, hx: number, hy: number, hz: number, s: number) => {
    if (count >= EMITS) return false;
    const o = count * 16;
    emitted[o] = x;
    emitted[o + 1] = y;
    emitted[o + 2] = z;
    emitted[o + 3] = next;
    emitted[o + 4] = vx;
    emitted[o + 5] = vy;
    emitted[o + 6] = vz;
    emitted[o + 7] = 1;
    emitted[o + 8] = r;
    emitted[o + 9] = g;
    emitted[o + 10] = b;
    emitted[o + 11] = Math.random();
    emitted[o + 12] = hx;
    emitted[o + 13] = hy;
    emitted[o + 14] = hz;
    emitted[o + 15] = s;
    next = (next + 1) % POOL;
    used = Math.max(used, next === 0 ? POOL : next);
    count++;
    live = true;
    return true;
  };
  // This frame's new grains written into the ring, and every grain moved.
  const step_ = (renderer: THREE.WebGPURenderer) => {
    if (count || last) {
      for (let j = count; j < last; j++) emitted[j * 16 + 7] = 0;
      emits.value.needsUpdate = true;
      renderer.compute(emit);
      last = count;
      count = 0;
    }
    if (live && used) {
      // The pass's own count (its bounds check and its dispatch both read it), not a size passed in: that is refused for a
      // pass made with a count.
      mesh.count = glow.count = used;
      (update as any).count = used;
      renderer.compute(update);
    }
  };
  // The halo's points, written once the message stands.
  const ring = (points: Float32Array, n: number) => {
    (halo.value.array as Float32Array).set(points.subarray(0, Math.min(n, HALO) * 4));
    halo.value.needsUpdate = true;
    u.haloCount.value = Math.max(1, Math.min(n, HALO));
  };
  // Each pass run once, harmlessly (nothing waiting to be let off, no grain alive), so the first press builds nothing.
  const warm = (renderer: THREE.WebGPURenderer) => {
    emits.value.needsUpdate = true;
    renderer.compute(emit);
    renderer.compute(update);
  };

  return {
    u,
    mesh,
    add,
    step: step_,
    ring,
    warm,
    // Once every grain has gone home, nothing more to move.
    rest: () => {
      used = 0;
      (update as any).count = POOL;
      next = 0;
      live = false;
    },
    get live() {
      return live;
    },
    dispose: () => {
      geometry.dispose();
      material.dispose();
      haloMaterial.dispose();
    }
  };
}

const color3 = (hex: string) => vec3(new THREE.Color(hex).r, new THREE.Color(hex).g, new THREE.Color(hex).b) as any;
