/* eslint-disable @typescript-eslint/no-explicit-any -- TSL's node types do not model every operator. */
import * as THREE from "three/webgpu";
import { Fn, abs, color, float, instanceIndex, materialColor, max, mix, mx_fractal_noise_float, mx_noise_vec3, mx_worley_noise_vec3, positionLocal, positionWorld, smoothstep, time, uniform, uniformArray, uv, varying, vec3, vec4 } from "three/tsl";
import type { CalendarBuilt } from "../../shared/hub/spaces/calendar";

// The hub's own calendar made soluble, in place: its materials' colour and cut-out nodes wrapped (never rebuilt), so that
// at nothing gone each draws exactly as the hub's, and handed back as they were when the finale leaves. A tile's face, as
// it goes (0 whole, 1 gone): its colour leaves it first in soft patches, washing it to a pale ghost of itself, the colour
// gathering at the edge of what is left; then what is left is eaten away in ragged holes, the body behind thinning and
// going the same way. The slab, its frame and the title share one melt, like sugar in water: paling, then going from the
// outside in. Under it all, while the water is in, light rippling over what is left.

// A soft noise remapped to about 0 to 1.
const soft = (p: any, octaves = 4) => smoothstep(-0.55, 0.55, mx_fractal_noise_float(p, octaves, 2, 0.5)) as any;

// How much the water is in, 0 to 1, for the light rippling over everything under it.
export const wet = uniform(0);

// Light focused by a rippling surface far above, falling on whatever is under it: a net of bright lines drifting down,
// two layers of it a little apart. 0 to about 1.5, times the water.
export const caustic = (p: any) => {
  const q = vec3(p.x.mul(1.1), p.y.mul(0.6).add(time.mul(0.32)), p.z.mul(1.1).add(time.mul(0.1))) as any;
  const warp = mx_noise_vec3(q.mul(0.35).add(vec3(0, time.mul(0.05), 0))).mul(0.5) as any;
  const a = mx_worley_noise_vec3(q.add(warp).mul(1.4), 1, 0) as any;
  const b = mx_worley_noise_vec3(q.sub(warp).mul(2.2).add(vec3(3.1, time.mul(0.21), 7.7)), 1, 0) as any;
  const ea = smoothstep(0.14, 0, a.y.sub(a.x)) as any;
  const eb = smoothstep(0.11, 0, b.y.sub(b.x)) as any;
  return ea.mul(0.6).add(eb.mul(0.4)).add(ea.mul(eb).mul(0.7)).mul(wet) as any;
};

type Saved = { material: THREE.Material; keys: Record<string, unknown> };

export function makeSoluble(built: CalendarBuilt) {
  const saved: Saved[] = [];
  const wrap = (material: THREE.Material, keys: string[], change: (m: any) => void) => {
    const m = material as any;
    saved.push({ material, keys: Object.fromEntries(keys.map((k) => [k, m[k]])) });
    change(m);
    m.needsUpdate = true;
  };

  // The faces, each its own material on one shader: how far gone and its own noise as uniforms, so they stay one pipeline.
  const gone = built.tiles.map((tile, index) => {
    const g = uniform(0);
    const seed = uniform(index * 3.17 + 0.5);
    wrap(tile.face.material as THREE.Material, ["colorNode", "opacityNode"], (m) => {
      const was = m.colorNode as any;
      const cut = m.opacityNode as any;
      const p = uv() as any;
      const n = soft(vec3(p.x.mul(3.2), p.y.mul(4), seed)) as any;
      const fine = soft(vec3(p.x.mul(11), p.y.mul(13), seed.add(9)), 3) as any;
      // Where the colour has left: patchy, starting early.
      const bleed = smoothstep(0, 0.5, g.mul(1.7).sub(n.mul(0.7))) as any;
      // Where the face itself has gone: starting a third of the way in, ragged.
      const hold = n.mul(0.75).add(fine.mul(0.25)) as any;
      const front = g.mul(1.55).sub(0.5) as any;
      const edge = smoothstep(0.1, 0, hold.sub(front)).mul(smoothstep(0, 0.05, g)) as any;
      m.colorNode = Fn(() => {
        const rgb = was.rgb as any;
        const ghost = mix(vec3(0.9, 0.9, 0.95), rgb, 0.18) as any;
        // The pigment gathers into the front as it goes, deeper and richer there.
        const rich = rgb.mul(rgb).mul(1.25) as any;
        const washed = mix(mix(rgb, ghost, bleed), rich, edge.mul(0.6)) as any;
        return vec4(washed.mul(caustic(positionWorld).mul(0.4).add(1)), 1);
      })() as any;
      m.opacityNode = cut.mul(hold.greaterThan(front).select(float(1), float(0))) as any;
    });
    return g;
  });

  // The bodies, all in one draw: each instance reads its own tile's going, a little after its face's.
  const bodyGone = uniformArray(new Array(built.tiles.length).fill(0), "float") as any;
  wrap(built.bodies.material as THREE.Material, ["opacityNode", "alphaTest", "colorNode"], (m) => {
    const lagged = smoothstep(0.3, 1, varying(bodyGone.element(instanceIndex)) as any) as any;
    const q = positionLocal as any;
    const hold = soft(vec3(q.x.mul(3.5), q.y.mul(3.5), q.z.mul(3.5).add(varying(instanceIndex.toFloat()).mul(1.7) as any))) as any;
    m.alphaTest = 0.5;
    m.opacityNode = hold.greaterThan(lagged.mul(1.2).sub(0.1)).select(float(1), float(0)) as any;
    m.colorNode = (materialColor as any).rgb.mul(caustic(positionWorld).mul(0.35).add(1)) as any;
  });

  // The slab, the frame and the title, as sugar: one melt from 0 to 1, paling first, then going from the outside in, in a
  // ragged front, soft-edged since they are see-through already.
  const melt = uniform(0);
  const span = built.place.slabSpan as any;
  const sugar = color("#fbf3e6");
  const outward = (q: any) => max(abs(q.x).div(span.x.mul(0.5)), abs(q.y).div(span.y.mul(0.5))) as any;
  const sugary = (material: THREE.Material, out: (q: any) => any) =>
    wrap(material, ["opacityNode", "colorNode"], (m) => {
      const q = positionLocal as any;
      const n = soft(q.mul(1.6)) as any;
      const hold = float(1.05).sub(out(q).mul(0.55)).add(n.mul(0.4).sub(0.2)) as any;
      const front = melt.mul(1.5).sub(0.12) as any;
      const was = m.opacityNode ?? float(1);
      m.opacityNode = (was as any).mul(smoothstep(front, front.add(0.06), hold)) as any;
      const colour = m.colorNode ?? (materialColor as any).rgb;
      const rim = smoothstep(0.12, 0, hold.sub(front)) as any;
      m.colorNode = mix(colour as any, sugar, smoothstep(0, 0.5, melt).mul(0.45).add(rim.mul(0.35))).mul(caustic(positionWorld).mul(0.3).add(1)) as any;
    });
  sugary(built.place.slab.material as THREE.Material, outward);
  sugary(built.place.frame.material as THREE.Material, outward);
  // The title's letters from its far ends in.
  const titleMaterials = (Array.isArray(built.title.material) ? built.title.material : [built.title.material]) as THREE.Material[];
  const box = built.place.box;
  const mid = (box.min.x + box.max.x) / 2;
  const half = (box.max.x - box.min.x) / 2;
  for (const material of titleMaterials) sugary(material, (q: any) => abs(q.x.sub(mid)).div(half).mul(0.9));

  // Each frame: how far each tile has gone, and the melt.
  const apply = (tileGone: number[], meltNow: number) => {
    gone.forEach((g, i) => {
      g.value = tileGone[i];
      bodyGone.array[i] = tileGone[i];
    });
    melt.value = meltNow;
  };

  // The hub's materials as they were.
  const restore = () => {
    for (const { material, keys } of saved) {
      Object.assign(material, keys);
      material.needsUpdate = true;
    }
  };

  return { apply, restore };
}
