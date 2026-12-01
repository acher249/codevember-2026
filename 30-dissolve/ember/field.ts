/* eslint-disable @typescript-eslint/no-explicit-any -- TSL's node types do not model every operator. */
import * as THREE from "three/webgpu";
import { abs, exp, float, materialColor, materialRoughness, max, mix, modelWorldMatrix, positionGeometry, positionWorld, sin, smoothstep, uniform, vec3, vec4 } from "three/tsl";
import { fractal, noise } from "./noise";

// The fire, as one field over the month's own plane (the calendar group's x and y, so it turns and drifts with the month):
// every fire lit is a circle growing from where it was lit, and a point has burned once any circle has passed it. The
// edge is made ragged by a slow wave of sines, the same here and on the CPU, so the sparks fly from where the line really
// is, and finer noise on the GPU alone, small enough to be allowed for. The burn only ever goes forward; run the clock
// back and it goes back to where it was lit.

export const FIRES = 8;
// How fast a front runs, in tile widths a second, and how far the wave pushes it ahead or holds it back.
export const SPEED = 1.2;
export const NOISE = 0.95;
// The most the GPU's finer noise can add, for knowing on the CPU when something has surely burned.
export const FINE = 0.22;
export const MARGIN = FINE * 1.8;

// How far behind the front each kind of surface goes: the faces first, like paper, then the tiles' bodies, the title and
// badges, the slab with what is printed on it, and its frame last.
export const LATE = { face: -0.1, body: 0.2, title: 0.25, slab: 1.1, frame: 1.4 };

export type Fire = { x: number; y: number; start: number; lit: boolean };

// The wave, on the CPU and on the GPU alike.
const waveCpu = (x: number, y: number) => 0.55 * Math.sin(x * 0.9 + 1.3 * Math.sin(y * 0.7 + 0.4)) + 0.35 * Math.sin(y * 1.3 - 0.8 * Math.sin(x * 1.1) + 1.7) + 0.2 * Math.sin((x + y) * 2.1 + 0.6);
const waveGpu = (q: any) =>
  sin(q.x.mul(0.9).add(sin(q.y.mul(0.7).add(0.4)).mul(1.3)))
    .mul(0.55)
    .add(sin(q.y.mul(1.3).sub(sin(q.x.mul(1.1)).mul(0.8)).add(1.7)).mul(0.35))
    .add(sin(q.x.add(q.y).mul(2.1).add(0.6)).mul(0.2)) as any;

export function buildField() {
  const clock = uniform(0);
  // How much is burning, 0 to 1, flickering: the warm light every surface left catches from it.
  const blaze = uniform(0);
  // What was in view when the fire was lit, in the month's plane (x0, y0, x1, y1): only that burns; the rest, unseen,
  // goes at once. Everything while no fire is lit.
  const view = uniform(new THREE.Vector4(-1e4, -1e4, 1e4, 1e4));
  const inView = (q: any) => {
    const r = view as any;
    return q.x.greaterThan(r.x).and(q.x.lessThan(r.z)).and(q.y.greaterThan(r.y)).and(q.y.lessThan(r.w)) as any;
  };
  // From the world into the month's plane.
  const toGroup = uniform(new THREE.Matrix4());
  // Each fire: where it was lit (x, y), when (z), and whether it is lit at all (w).
  const fires = Array.from({ length: FIRES }, () => uniform(new THREE.Vector4(0, 0, 0, 0)));
  const list: Fire[] = Array.from({ length: FIRES }, () => ({ x: 0, y: 0, start: 0, lit: false }));

  // How far past the front a point is: below 0 still there, above 0 burned. Near where a fire was lit the wave counts for
  // nothing, so a click takes hold at once.
  const field = (q: any) => {
    const n = waveGpu(q).mul(NOISE).add(fractal(q.mul(1.9)).mul(FINE / 1.4)) as any;
    let best: any = float(-1e4);
    for (let i = 0; i < FIRES; i++) {
      const f = fires[i] as any;
      const d = q.sub(f.xy).length() as any;
      const r = clock.sub(f.z).max(0).mul(SPEED) as any;
      const v = r.sub(d).add(n.mul(d.div(1.2).clamp(0, 1))) as any;
      best = max(best, f.w.greaterThan(0.5).select(v, float(-1e4)));
    }
    return best as any;
  };
  const fieldAt = (x: number, y: number, t: number) => {
    let best = -1e4;
    const n = waveCpu(x, y) * NOISE;
    for (const f of list) {
      if (!f.lit) continue;
      const d = Math.hypot(x - f.x, y - f.y);
      best = Math.max(best, Math.max(0, t - f.start) * SPEED - d + n * Math.min(1, d / 1.2));
    }
    return best;
  };

  // The colour of burning, from cold to white hot (0 to 1).
  const ramp = (t: any) => {
    const a = mix(vec3(0, 0, 0), vec3(0.45, 0.03, 0.005), smoothstep(0, 0.25, t)) as any;
    const b = mix(a, vec3(1.0, 0.28, 0.03), smoothstep(0.2, 0.55, t)) as any;
    const c = mix(b, vec3(1.0, 0.62, 0.18), smoothstep(0.5, 0.8, t)) as any;
    return mix(c, vec3(1.0, 0.92, 0.75), smoothstep(0.78, 1, t)) as any;
  };

  // A surface at a point of the plane, `late` holding it back behind the front: what its own colour becomes, the light it
  // gives, and whether it is still there. Toasting brown well ahead, then charring black, the char split by glowing cracks
  // that run like veins through it; at the edge a band of deep orange flame and, in it, a thin white-gold line; and the
  // fire's own light, flickering, on everything still to burn.
  const surface = (late: number) => {
    const q = toGroup.mul(vec4(positionWorld, 1)).xy as any;
    const d = field(q).sub(late) as any;
    const toast = smoothstep(-1.1, -0.45, d) as any;
    const char = smoothstep(-0.55, -0.16, d) as any;
    const flame = smoothstep(-0.2, 0, d) as any;
    const core = smoothstep(-0.055, -0.005, d) as any;
    const flicker = noise(q.mul(3), clock.mul(2.5)).mul(0.35).add(1) as any;
    const tint = (base: any) => mix(base.mul(mix(vec3(1), vec3(0.62, 0.4, 0.22), toast)), vec3(0.04, 0.025, 0.018), char) as any;
    // Veins: where a slow noise crosses zero, a thin line, glowing in the char and hotter the nearer the edge.
    const vein = smoothstep(0.075, 0, abs(noise(q.mul(5.5), clock.mul(0.25)))) as any;
    const pulse = noise(q.mul(1.7), clock.mul(1.4)).mul(0.4).add(0.8) as any;
    const veins = vec3(1.0, 0.3, 0.04).mul(vein.mul(char).mul(flame.oneMinus()).mul(smoothstep(-0.6, -0.2, d)).mul(pulse).mul(1.4)) as any;
    const coal = smoothstep(0.35, 0.8, noise(q.mul(13), clock.mul(0.6))).mul(char).mul(flame.oneMinus()) as any;
    const near = exp(d.min(0).mul(1.4)).mul(char.oneMinus()) as any;
    const glow = vec3(0.55, 0.07, 0.01)
      .mul(char.mul(flame.oneMinus()).mul(0.5))
      .add(vec3(1.0, 0.36, 0.04).mul(flame.mul(flame).mul(1.5)))
      .add(vec3(1.0, 0.8, 0.45).mul(core.mul(2.6)))
      .add(veins)
      .add(vec3(0.9, 0.22, 0.03).mul(coal.mul(0.9)))
      .add(vec3(1.0, 0.45, 0.14).mul(near.mul(0.34)))
      .mul(flicker)
      .add(vec3(1.0, 0.45, 0.16).mul((blaze as any).mul(0.14).mul(char.oneMinus()))) as any;
    return { d, toast, char, tint, glow, there: d.lessThan(0).and(inView(q)) as any };
  };

  // A material set burning: a copy of the hub's own, with its colour charred by the field, the fire's light added, and cut
  // away where it has burned. `four` for a colour that carries its own alpha; `lit` for one the lights shade.
  const alight = (original: THREE.Material, late: number, { four = false, lit = false, double = false } = {}) => {
    const from = original as THREE.NodeMaterial;
    const m = from.clone() as THREE.NodeMaterial;
    m.name = `ember-${from.name || from.type}`;
    const s = surface(late);
    const was = from.colorNode as any;
    const rgb = was ? (four ? was.rgb : was) : materialColor;
    if (lit) {
      const standard = m as THREE.MeshStandardNodeMaterial;
      standard.colorNode = (four ? vec4(s.tint(rgb), was.a) : s.tint(rgb)) as any;
      standard.emissiveNode = ((from as THREE.MeshStandardNodeMaterial).emissiveNode ? ((from as THREE.MeshStandardNodeMaterial).emissiveNode as any).mul(s.char.oneMinus()).add(s.glow) : s.glow) as any;
      standard.roughnessNode = mix(materialRoughness, float(0.95), s.char) as any;
    } else {
      m.colorNode = vec4(s.tint(rgb).add(s.glow), four ? was.a : float(1)) as any;
    }
    m.maskNode = s.there;
    // Both sides, so a cut through a solid shows its burning walls rather than a hole into nothing.
    if (double) m.side = THREE.DoubleSide;
    return m;
  };

  // A face curling up off its tile as the heat comes: its corners lift and draw in, on a finer plane than the hub's.
  const curl = (m: THREE.NodeMaterial, late: number, w: number, h: number) => {
    const p = positionGeometry as any;
    const q = toGroup.mul(modelWorldMatrix.mul(vec4(p, 1))).xy as any;
    const d = field(q).sub(late) as any;
    const heat = smoothstep(-1.1, 0, d) as any;
    const out = max(abs(p.x).div(w / 2), abs(p.y).div(h / 2)) as any;
    const lift = heat.mul(heat).mul(out.mul(out).mul(0.2).add(0.02)) as any;
    m.positionNode = vec3(p.xy.mul(heat.mul(out).mul(-0.08).add(1)), p.z.add(lift)) as any;
  };

  return { clock, blaze, view, inView, toGroup, fires, list, field, fieldAt, ramp, surface, alight, curl };
}

export type Field = ReturnType<typeof buildField>;
