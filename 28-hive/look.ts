/* eslint-disable @typescript-eslint/no-explicit-any -- TSL's node types do not model every operator. */
import { clamp, dot, float, floor, fract, max, mix, mx_noise_float, mx_noise_vec3, normalize, pow, reflect, sin, smoothstep, step, vec3 } from "three/tsl";
import type { Lighting } from "./light";

// How honey looks, for every part of it (the film on the comb, the drips, the pool), worked out here rather than by the
// renderer's lights so all of it matches: a deep amber body that goes golden where it is thin (its edges) and glows where
// the low sun is behind it, under a glassy surface that mirrors the evening: the warm sky, the sun's hot spot, the soft
// bounce in front. `n` the surface's normal and `rd` the view ray, both in world space; `backlit` how much sun gets
// through from behind (none to honey lying on the comb, which the comb shades).

const BOUNCE = normalize(vec3(0.4, 0.45, 0.9)) as any;

// `p`, where on it this is, gives it what real honey has: a surface never quite smooth, a colour that drifts from
// pale to dark across a pour, and caught in it, tiny bubbles and flecks of wax.
export function honeyShade(l: Lighting, n0: any, rd: any, thick: any = float(1), p: any = null, backlit = 1) {
  const n = (p ? normalize(n0.add(mx_noise_vec3(p.mul(2.2)).mul(0.07)).add(mx_noise_vec3(p.mul(11)).mul(0.025))) : n0) as any;
  const toSun = l.toSun as any;
  const sun = l.sun as any;
  const ndv = clamp(dot(n, rd.negate()), 0, 1) as any;
  const fresnel = float(0.04).add(pow(float(1).sub(ndv), 5).mul(0.96)) as any;
  const r = reflect(rd, n) as any;
  // The evening it mirrors.
  const sky = mix(vec3(0.16, 0.08, 0.03), mix(vec3(1.2, 0.72, 0.38), vec3(0.65, 0.72, 0.85), smoothstep(0.1, 0.8, r.y)), smoothstep(-0.25, 0.15, r.y)) as any;
  const sunGlint = sun.mul(pow(max(dot(r, toSun), 0), 260).mul(14)) as any;
  // The soft light in front: a sharp hot line down anything round (a string, a drip) and a broad sheen about it.
  const softbox = vec3(1.6, 1.3, 1.0).mul(pow(max(dot(r, BOUNCE), 0), 140).mul(5).add(pow(max(dot(r, BOUNCE), 0), 10).mul(0.35))) as any;
  const mirrored = sky.add(sunGlint).add(softbox) as any;
  // The sun's own highlight, a tight hot spot wherever the surface turns to it: on every cell's meniscus, along every
  // string, on the rounded front of every drop.
  const half = normalize(toSun.sub(rd)) as any;
  const glint = sun.mul(pow(max(dot(n, half), 0), 90).mul(2.2)) as any;
  // The body: thin at the edges, so golden there; deep amber through the middle; lit through from behind.
  const edge = pow(float(1).sub(ndv), 2.2).mul(0.75) as any;
  const drift = (p ? mx_noise_float(p.mul(0.35)).mul(0.5).add(0.5) : float(0.5)) as any;
  const core = mix(vec3(0.26, 0.075, 0.004), vec3(0.15, 0.035, 0.001), drift) as any;
  const deep = mix(core, vec3(0.5, 0.2, 0.025), edge.add(float(1).sub(thick).mul(0.35)).min(1)) as any;
  const through = sun.mul(vec3(1, 0.5, 0.08)).mul(pow(max(dot(rd, toSun), 0), 3).mul(0.7 * backlit)) as any;
  const front = vec3(1, 0.8, 0.55).mul(max(dot(n, BOUNCE), 0).mul(0.3).add(0.15)) as any;
  const body = deep.mul(front.add(through)) as any;
  let shaded = mix(body, mirrored, fresnel).add(glint) as any;
  if (p) {
    // Bubbles: a few bright points, each a tiny sphere catching the light; flecks of wax: small pale motes.
    const cell = floor(p.mul(9)) as any;
    const pick = fract(sin(dot(cell, vec3(12.9898, 78.233, 37.719))).mul(43758.5453)) as any;
    const within = fract(p.mul(9)).sub(0.5).length() as any;
    const bubble = step(0.985, pick).mul(float(1).sub(smoothstep(0.08, 0.22, within))) as any;
    const fleck = step(0.993, fract(pick.mul(17.3))).mul(float(1).sub(smoothstep(0.15, 0.3, within))) as any;
    shaded = shaded.add(vec3(1.4, 1.1, 0.7).mul(bubble.mul(0.7))).add(vec3(0.75, 0.6, 0.3).sub(shaded).mul(fleck.mul(0.6)));
  }
  return shaded;
}
