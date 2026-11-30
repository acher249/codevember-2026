/* eslint-disable @typescript-eslint/no-explicit-any -- TSL's node types do not model every operator. */
import * as THREE from "three/webgpu";
import { Fn, abs, attribute, cameraPosition, cos, cross, exp, float, mix, mx_noise_float, normalize, positionGeometry, positionWorld, sin, smoothstep, texture, uv, vec2, vec3, vec4 } from "three/tsl";
import { fractal, noise } from "./noise";
import { textTexture } from "../calendar/build";
import type { Burn } from "./burn";

// What comes off the fire, and what it leaves. Sparks and glowing flakes of ash thrown up from the burning edge, drifting
// in the hot air; smoke over the front, lit warm from underneath; and behind everything, the message written in the fire,
// there only where it has burned, white hot as the front passes and cooling to a breathing orange after it.

export const MESSAGE = { y: 0.9, z: 0.12, w: 10, h: 2.5 };
export const MESSAGE_LINES = [
  { text: "Thanks for following along", size: 0.22, weight: 800 },
  { text: "30 days, 30 worlds. See you next November.", size: 0.075, weight: 600, family: "body" as const }
];

const quad = (count: number) => {
  const geometry = new THREE.InstancedBufferGeometry();
  geometry.setAttribute("position", new THREE.Float32BufferAttribute([-1, -1, 0, 1, -1, 0, 1, 1, 0, -1, 1, 0], 3));
  geometry.setIndex([0, 1, 2, 0, 2, 3]);
  geometry.instanceCount = count;
  const attr = (name: string) => {
    const a = new THREE.InstancedBufferAttribute(new Float32Array(count * 4), 4);
    a.setUsage(THREE.DynamicDrawUsage);
    geometry.setAttribute(name, a);
    return a;
  };
  return { geometry, attr };
};

// Sparks (kind 0): small, fast, streaked along their flight, white to red as they cool. Flakes (kind 1): bigger, slow,
// tumbling, a dull glow that dies out. Simulated here, a few thousand at most.
// How much bigger than a particle its quad is drawn, to hold its glow.
const HALO = 2.6;

export function buildSparks(burn: Pick<Burn, "clock" | "ramp">, count = 2600) {
  const { geometry, attr } = quad(count);
  const at = attr("aAt");
  const vel = attr("aVel");
  const life = attr("aLife");
  const material = new THREE.MeshBasicNodeMaterial({ transparent: true, depthWrite: false, blending: THREE.AdditiveBlending });
  const A = attribute("aAt", "vec4") as any;
  const V = attribute("aVel", "vec4") as any;
  const L = attribute("aLife", "vec4") as any;
  const spark = V.w.lessThan(0.5) as any;
  const centre = A.xyz as any;
  const toEye = normalize(cameraPosition.sub(centre)) as any;
  const along = spark.select(normalize(V.xyz.add(vec3(0, 1e-4, 0))), normalize(vec3(cos(L.z), sin(L.z), sin(L.z.mul(0.7)).mul(0.6)))) as any;
  const side = normalize(cross(along, toEye)) as any;
  const up = normalize(cross(toEye, side)) as any;
  const speed = V.xyz.length() as any;
  const wide = spark.select(A.w, A.w.mul(abs(sin(L.z.mul(1.7))).mul(0.65).add(0.35))) as any;
  const long = spark.select(A.w.add(speed.mul(0.035)), A.w) as any;
  // Drawn HALO times the particle's size, the light round it falling off softly into the dark: the glow a lens would give it.
  material.positionNode = centre.add(side.mul(positionGeometry.x.mul(wide).mul(HALO))).add(up.mul(positionGeometry.y.mul(long).mul(HALO))) as any;
  material.colorNode = Fn(() => {
    const far = positionGeometry.xy.length() as any;
    const r = far.mul(HALO) as any;
    const halo = exp(far.mul(-6)).sub(Math.exp(-6)).max(0) as any;
    const age = L.x as any;
    const heat = age.oneMinus().mul(L.w) as any;
    const flicker = sin(burn.clock.mul(L.y.mul(9).add(6)).add(L.y.mul(40))).mul(0.3).add(0.8) as any;
    const sparkLight = burn
      .ramp(heat.mul(0.9).add(0.1))
      .mul(heat.mul(heat).mul(9).add(0.4))
      .mul(smoothstep(1, 0, r).pow(2))
      .add(burn.ramp(heat.mul(0.6).add(0.2)).mul(halo.mul(heat).mul(0.9))) as any;
    const ragged = noise(positionGeometry.xy.mul(2.2).add(L.y.mul(50))).mul(0.35) as any;
    const flakeLight = burn
      .ramp(heat.mul(0.5).add(0.2))
      .mul(heat.mul(2.2))
      .mul(flicker)
      .mul(smoothstep(1, 0.45, r.add(ragged)).add(halo.mul(0.35))) as any;
    const fade = smoothstep(0, 0.04, age).mul(smoothstep(1, 0.75, age)) as any;
    return vec4(spark.select(sparkLight, flakeLight).mul(fade), 1);
  })() as any;
  const mesh = new THREE.Mesh(geometry, material);
  mesh.frustumCulled = false;
  mesh.renderOrder = 3;

  // Per particle: where, how fast, how old of how long, its kind, seed, spin and spin rate, size, starting heat.
  const P = new Float32Array(count * 3);
  const U = new Float32Array(count * 3);
  const age = new Float32Array(count);
  const span = new Float32Array(count).fill(1);
  const kind = new Uint8Array(count);
  const seed = new Float32Array(count);
  const spin = new Float32Array(count);
  const spinRate = new Float32Array(count);
  const size = new Float32Array(count);
  const heat = new Float32Array(count);
  const alive = new Uint8Array(count);
  let next = 0;

  let quiet = Infinity;
  const emit = (x: number, y: number, z: number, flake: boolean, push = 1) => {
    quiet = 0;
    const i = next;
    next = (next + 1) % count;
    const r = Math.random;
    alive[i] = 1;
    kind[i] = flake ? 1 : 0;
    P[i * 3] = x;
    P[i * 3 + 1] = y;
    P[i * 3 + 2] = z;
    if (flake) {
      U[i * 3] = (r() - 0.5) * 0.5;
      U[i * 3 + 1] = 0.2 + r() * 0.5;
      U[i * 3 + 2] = 0.1 + r() * 0.5;
      span[i] = 2.5 + r() * 4;
      size[i] = 0.03 + r() * r() * 0.07;
      heat[i] = 0.5 + r() * 0.5;
    } else {
      U[i * 3] = (r() - 0.5) * 1.6 * push;
      U[i * 3 + 1] = (0.6 + r() * 1.8) * push;
      U[i * 3 + 2] = (0.3 + r() * 1.4) * push;
      span[i] = 0.6 + r() * r() * 2.2;
      size[i] = 0.012 + r() * 0.02;
      heat[i] = 0.75 + r() * 0.25;
    }
    age[i] = 0;
    seed[i] = r();
    spin[i] = r() * Math.PI * 2;
    spinRate[i] = (r() - 0.5) * 8;
  };

  // `stir`, the pointer moving through the air: what it passes near is carried along with it and turned over, and an ember
  // fanned flares up a little.
  const update = (dt: number, t: number, stir?: { x: number; y: number; z: number; vx: number; vy: number; vz: number; reach: number }) => {
    // Nothing to move once the last one thrown has surely died out.
    quiet += dt;
    if (quiet > 8) return;
    const a = at.array as Float32Array;
    const v = vel.array as Float32Array;
    const l = life.array as Float32Array;
    for (let i = 0; i < count; i++) {
      if (!alive[i]) {
        a[i * 4 + 3] = 0;
        continue;
      }
      age[i] += dt / span[i];
      if (age[i] >= 1) {
        alive[i] = 0;
        a[i * 4 + 3] = 0;
        continue;
      }
      const o = i * 3;
      const x = P[o];
      const y = P[o + 1];
      const z = P[o + 2];
      const s = seed[i] * 6.28;
      // The air over a fire: rising, and turning over in slow eddies.
      const swirl = kind[i] ? 1.1 : 2.2;
      U[o] += (Math.sin(y * 1.7 + t * 1.3 + s) + 0.6 * Math.sin(z * 2.3 - t * 0.9 + s * 2)) * swirl * dt;
      U[o + 2] += Math.sin(x * 1.9 + t * 1.1 + s * 3) * swirl * 0.6 * dt;
      U[o + 1] += (kind[i] ? 0.35 : 1.1) * dt;
      if (stir) {
        const dx = x - stir.x;
        const dy = y - stir.y;
        const dz = z - stir.z;
        const d2 = dx * dx + dy * dy + dz * dz;
        if (d2 < stir.reach * stir.reach) {
          const f = (1 - Math.sqrt(d2) / stir.reach) ** 2 * Math.min(1, dt * 14);
          const fan = Math.hypot(stir.vx, stir.vy);
          U[o] += (stir.vx * 0.9 - dy * fan * 1.5) * f;
          U[o + 1] += (stir.vy * 0.9 + dx * fan * 1.5) * f;
          U[o + 2] += stir.vz * 0.5 * f;
          heat[i] = Math.min(1, heat[i] + fan * f * 0.08);
          age[i] = Math.max(0, age[i] - fan * f * 0.01);
        }
      }
      const drag = Math.exp(-dt * (kind[i] ? 1.4 : 0.9));
      U[o] *= drag;
      U[o + 1] *= drag;
      U[o + 2] *= drag;
      P[o] = x + U[o] * dt;
      P[o + 1] = y + U[o + 1] * dt;
      P[o + 2] = z + U[o + 2] * dt;
      spin[i] += spinRate[i] * dt;
      a[i * 4] = P[o];
      a[i * 4 + 1] = P[o + 1];
      a[i * 4 + 2] = P[o + 2];
      a[i * 4 + 3] = size[i];
      v[i * 4] = U[o];
      v[i * 4 + 1] = U[o + 1];
      v[i * 4 + 2] = U[o + 2];
      v[i * 4 + 3] = kind[i];
      l[i * 4] = age[i];
      l[i * 4 + 1] = seed[i];
      l[i * 4 + 2] = spin[i];
      l[i * 4 + 3] = heat[i];
    }
    at.needsUpdate = vel.needsUpdate = life.needsUpdate = true;
  };

  const clear = () => {
    alive.fill(0);
    (at.array as Float32Array).fill(0);
    at.needsUpdate = true;
  };

  return { mesh, emit, update, clear, geometry, material };
}

// Smoke: big soft puffs rising slowly over the front and spreading, dark, with the fire's colour on their undersides.
export function buildSmoke(burn: Pick<Burn, "clock" | "ramp">, count = 140) {
  const { geometry, attr } = quad(count);
  const at = attr("aAt");
  const life = attr("aLife");
  const material = new THREE.MeshBasicNodeMaterial({ transparent: true, depthWrite: false });
  const A = attribute("aAt", "vec4") as any;
  const L = attribute("aLife", "vec4") as any;
  const centre = A.xyz as any;
  const toEye = normalize(cameraPosition.sub(centre)) as any;
  const right = normalize(cross(vec3(0, 1, 0), toEye)) as any;
  const upward = normalize(cross(toEye, right)) as any;
  const turn = vec2(cos(L.w), sin(L.w)) as any;
  const g = positionGeometry.xy as any;
  const spun = vec2(g.x.mul(turn.x).sub(g.y.mul(turn.y)), g.x.mul(turn.y).add(g.y.mul(turn.x))) as any;
  material.positionNode = centre.add(right.mul(spun.x.mul(A.w))).add(upward.mul(spun.y.mul(A.w))) as any;
  material.colorNode = Fn(() => {
    const r = g.length() as any;
    const age = L.x as any;
    const wisp = fractal(g.mul(1.2).add(L.y.mul(17)), burn.clock.mul(0.12).add(L.y.mul(5))) as any;
    const body = smoothstep(1, 0.1, r.add(wisp.mul(0.55))) as any;
    const alpha = body.mul(smoothstep(0, 0.2, age)).mul(smoothstep(1, 0.5, age)).mul(0.2) as any;
    // Lit from the fire under it: warmest low on a young puff.
    const under = smoothstep(0.6, -0.9, g.y).mul(age.oneMinus().pow(2)).mul(L.z) as any;
    const rgb = mix(vec3(0.05, 0.045, 0.042), vec3(0.11, 0.1, 0.095), smoothstep(-1, 1, g.y)).add(vec3(1.0, 0.36, 0.08).mul(under.mul(0.7))) as any;
    return vec4(rgb, alpha);
  })() as any;
  const mesh = new THREE.Mesh(geometry, material);
  mesh.frustumCulled = false;
  mesh.renderOrder = 2;

  const P = new Float32Array(count * 3);
  const U = new Float32Array(count * 3);
  const age = new Float32Array(count);
  const span = new Float32Array(count).fill(1);
  const size = new Float32Array(count);
  const seed = new Float32Array(count);
  const warm = new Float32Array(count);
  const alive = new Uint8Array(count);
  let next = 0;

  const emit = (x: number, y: number, z: number, heat: number) => {
    const i = next;
    next = (next + 1) % count;
    const r = Math.random;
    alive[i] = 1;
    P.set([x, y, z + 0.3], i * 3);
    U.set([(r() - 0.5) * 0.2, 0.3 + r() * 0.3, 0.1 + r() * 0.2], i * 3);
    age[i] = 0;
    span[i] = 5 + r() * 4;
    size[i] = 0.5 + r() * 0.5;
    seed[i] = r();
    warm[i] = heat;
  };

  const update = (dt: number, t: number) => {
    const a = at.array as Float32Array;
    const l = life.array as Float32Array;
    for (let i = 0; i < count; i++) {
      if (!alive[i] || (age[i] += dt / span[i]) >= 1) {
        alive[i] = 0;
        a[i * 4 + 3] = 0;
        continue;
      }
      const o = i * 3;
      U[o] += Math.sin(P[o + 1] * 0.8 + t * 0.4 + seed[i] * 6) * 0.15 * dt;
      P[o] += U[o] * dt;
      P[o + 1] += U[o + 1] * dt;
      P[o + 2] += U[o + 2] * dt;
      a[i * 4] = P[o];
      a[i * 4 + 1] = P[o + 1];
      a[i * 4 + 2] = P[o + 2];
      a[i * 4 + 3] = size[i] * (1 + age[i] * 2.2);
      l[i * 4] = age[i];
      l[i * 4 + 1] = seed[i];
      l[i * 4 + 2] = warm[i];
      l[i * 4 + 3] = seed[i] * 6.28 + t * (seed[i] - 0.5) * 0.3;
    }
    at.needsUpdate = life.needsUpdate = true;
  };

  const clear = () => {
    alive.fill(0);
    (at.array as Float32Array).fill(0);
    at.needsUpdate = true;
  };

  return { mesh, emit, update, clear, geometry, material };
}

// The message, as embers in the type, between the plate and the tiles: it adds light only where the fire has been.
export function buildMessage(burn: Burn) {
  const words = textTexture(MESSAGE_LINES, 2048, 512);
  const material = new THREE.MeshBasicNodeMaterial({ transparent: true, depthWrite: false, blending: THREE.AdditiveBlending });
  material.colorNode = Fn(() => {
    const p = uv() as any;
    const ink = texture(words, p).a as any;
    // A soft halo round the letters, from a few taps further out.
    let halo: any = float(0);
    for (let k = 0; k < 8; k++) {
      const a = (k / 8) * Math.PI * 2;
      halo = halo.add(texture(words, p.add(vec2(Math.cos(a) * 0.006, Math.sin(a) * 0.024))).a);
    }
    halo = halo.div(8);
    const q = positionWorld.xy as any;
    const d = burn.field(q) as any;
    const shown = smoothstep(0, 0.5, d) as any;
    // Hot as the front uncovers it, cooling as the front goes on; the embers in it breathing, unevenly.
    const cool = mix(float(0.5), float(1), exp(d.mul(-0.32))) as any;
    const breathe = mx_noise_float(vec3(q.mul(1.4), burn.clock.mul(0.35))).mul(0.12).add(1) as any;
    const grain = mx_noise_float(vec3(q.mul(16), burn.clock.mul(0.9))).mul(0.25).add(0.85) as any;
    const heat = cool.mul(breathe).mul(grain) as any;
    const rgb = burn.ramp(heat.min(1)).mul(ink.mul(heat.mul(2.6))).add(burn.ramp(heat.mul(0.55)).mul(halo.mul(0.55))) as any;
    return vec4(rgb.mul(shown), 1);
  })() as any;
  const geometry = new THREE.PlaneGeometry(MESSAGE.w, MESSAGE.h);
  const mesh = new THREE.Mesh(geometry, material);
  mesh.position.set(0, MESSAGE.y, MESSAGE.z);
  mesh.renderOrder = 1;
  return { mesh, geometry, material, words };
}
