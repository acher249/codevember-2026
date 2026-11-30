/* eslint-disable @typescript-eslint/no-explicit-any -- TSL's node types do not model every operator. */
import * as THREE from "three/webgpu";
import { Fn, abs, float, materialClearcoat, materialColor, materialRoughness, max, mix, mx_fractal_noise_float, mx_noise_float, positionGeometry, positionWorld, smoothstep, uniform, uv, vec2, vec3, vec4 } from "three/tsl";
import { FACE, type Calendar } from "../calendar/build";

// The fire, as one field over the calendar's plane: every fire lit so far is a circle growing from where it was lit, and
// a point is burned once any circle has passed it, the edge made ragged by fractal noise fixed in place (so the burn only
// ever goes forward, and a whole surface is gone once every circle is well past it). Every surface reads the same field
// and shades itself by how near the front is: toasting, then charring, a white-hot line at the edge, then nothing.

export const FIRES = 12;
// How fast a front runs, in tile widths a second, and how far the noise pushes it ahead or holds it back.
export const SPEED = 0.6;
export const NOISE = 1.1;
// The most the noise can add, for knowing on the CPU when something has surely burned.
export const NOISE_MOST = NOISE * 1.05 + 0.16;

export type Fire = { x: number; y: number; start: number; lit: boolean };

export function buildBurn() {
  const clock = uniform(0);
  // Each fire: where it was lit (x, y), when (z), and whether it is lit at all (w).
  const fires = Array.from({ length: FIRES }, () => uniform(new THREE.Vector4(0, 0, 0, 0)));
  const list: Fire[] = Array.from({ length: FIRES }, () => ({ x: 0, y: 0, start: 0, lit: false }));

  // How far past the front a point is: below 0 still there, above 0 burned. Near where a fire was lit the noise counts
  // for nothing, so a click takes hold at once.
  const field = (q: any) => {
    const n = mx_fractal_noise_float(vec3(q.mul(0.5), 3.7), 3, 2, 0.5).mul(NOISE).add(mx_noise_float(vec3(q.mul(4.5), 1.3)).mul(0.16)) as any;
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

  // The colour of burning, from cold to white hot (0 to 1).
  const ramp = (t: any) => {
    const a = mix(vec3(0, 0, 0), vec3(0.45, 0.03, 0.005), smoothstep(0, 0.25, t)) as any;
    const b = mix(a, vec3(1.0, 0.28, 0.03), smoothstep(0.2, 0.55, t)) as any;
    const c = mix(b, vec3(1.0, 0.62, 0.18), smoothstep(0.5, 0.8, t)) as any;
    return mix(c, vec3(1.0, 0.92, 0.75), smoothstep(0.78, 1, t)) as any;
  };

  // A surface at a point of the plane, `late` holding it back behind the front (a tile's body outlasts its face, the
  // plate both): what its own colour becomes, the light it gives, and whether it is still there.
  const surface = (q: any, late: number) => {
    const d = field(q).sub(late) as any;
    const toast = smoothstep(-0.9, -0.35, d) as any;
    const char = smoothstep(-0.42, -0.08, d) as any;
    const edge = smoothstep(-0.18, 0, d) as any;
    const flicker = mx_noise_float(vec3(q.mul(3), clock.mul(2.5))).mul(0.35).add(1) as any;
    const tint = (base: any) => mix(base.mul(mix(vec3(1), vec3(0.62, 0.4, 0.22), toast)), vec3(0.05, 0.03, 0.022), char) as any;
    // Coals left glowing in the char behind the line, breathing.
    const coal = smoothstep(0.3, 0.75, mx_noise_float(vec3(q.mul(11), clock.mul(0.6)))).mul(char).mul(edge.oneMinus()) as any;
    const preheat = smoothstep(-0.45, -0.15, d).mul(0.18) as any;
    const glow = ramp(edge).mul(edge.mul(edge).mul(7)).add(ramp(float(0.45)).mul(coal.mul(1.1).add(preheat))).mul(flicker) as any;
    return { d, toast, char, tint, glow, there: d.lessThan(0) as any };
  };

  return { clock, fires, list, field, ramp, surface };
}

export type Burn = ReturnType<typeof buildBurn>;

// The curl of a face's corners up off its tile as the heat reaches it, on a finer plane than the flat one it had.
export const curledFace = () => new THREE.PlaneGeometry(FACE.w, FACE.h, 16, 20);

// Sets every surface of the calendar burning by the field. The calendar is this version's own, so its materials are
// rewritten in place; untouched (no fire near) each looks exactly as it did.
export function setAlight(calendar: Calendar, burn: Burn, curled: THREE.BufferGeometry) {
  const q = positionWorld.xy as any;
  const lit = (material: THREE.Material, late: number, rough = true, coat = false) => {
    const m = material as THREE.MeshStandardNodeMaterial;
    const s = burn.surface(q, late);
    m.colorNode = s.tint(materialColor) as any;
    if (rough) m.roughnessNode = mix(materialRoughness, float(0.95), s.char) as any;
    if (coat) (m as THREE.MeshPhysicalNodeMaterial).clearcoatNode = materialClearcoat.mul(s.toast.oneMinus()) as any;
    m.emissiveNode = s.glow;
    m.maskNode = s.there;
    // Both sides, so a cut through a solid shows its burning walls rather than a hole into nothing.
    m.side = THREE.DoubleSide;
    m.needsUpdate = true;
  };
  const bodies = new Set(calendar.tiles.map((t) => t.body.material as THREE.Material));
  bodies.forEach((m) => lit(m, 0.12, true, true));
  lit(calendar.plate.material as THREE.Material, 0.35);
  lit(calendar.frame.material as THREE.Material, 0.2);
  lit(calendar.title.material as THREE.Material, 0);

  // The faces burn first, poster and all: they toast and char like paper and curl up as the line comes.
  for (const tile of calendar.tiles) {
    const m = tile.face.material as THREE.MeshBasicNodeMaterial;
    tile.face.geometry = curled;
    const late = -0.08;
    const s = burn.surface(q, late);
    m.colorNode = Fn(() => vec4(s.tint(tile.faceColour(uv())).add(s.glow), 1))() as any;
    m.maskNode = s.there;
    const centre = vec2(tile.centre.x, tile.centre.y);
    m.positionNode = Fn(() => {
      const p = positionGeometry as any;
      const d = burn.field(centre.add(p.xy)).sub(late) as any;
      const heat = smoothstep(-1.0, 0, d) as any;
      const out = max(abs(p.x).div(FACE.w / 2), abs(p.y).div(FACE.h / 2)) as any;
      const lift = heat.mul(heat).mul(out.mul(out).mul(0.22).add(0.03)) as any;
      return vec3(p.xy.mul(heat.mul(out).mul(-0.1).add(1)), lift);
    })() as any;
    m.needsUpdate = true;
  }

  // The line under the title and the corner's count are ink on the plate, and go with it.
  for (const mesh of [calendar.subtitle, calendar.corner]) {
    const m = mesh.material as THREE.MeshBasicNodeMaterial;
    const was = m.colorNode as any;
    const s = burn.surface(q, 0.3);
    m.colorNode = vec4(s.tint(was.rgb), was.a) as any;
    m.maskNode = s.there;
    m.needsUpdate = true;
  }
}
