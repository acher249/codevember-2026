/* eslint-disable @typescript-eslint/no-explicit-any -- TSL's node types do not model every operator. */
import * as THREE from "three/webgpu";
import { Fn, abs, color, float, materialColor, max, mix, mx_fractal_noise_float, positionLocal, positionWorld, smoothstep, uniform, uv, vec3, vec4 } from "three/tsl";
import { insideFace, TILE, type Calendar } from "../calendar/build";
import { caustic } from "./water";

// The calendar made soluble. Every tile gets its own face and body that read how far it has gone (0 whole, 1 gone): the
// face's colour leaves it first in soft patches, washing it to a pale ghost of itself, the colour gathering at the edge
// of what is left as it goes; then what is left is eaten away in ragged holes, the body behind thinning and going the
// same way. The plate, frame and title share one melt, like sugar in water: paling, then going from the outside in.
// At nothing, every material draws exactly as the calendar's own, apart from the light under the water.

// A soft noise remapped to about 0 to 1.
const soft = (p: any, octaves = 4) => smoothstep(-0.55, 0.55, mx_fractal_noise_float(p, octaves, 2, 0.5)) as any;

export type Soluble = ReturnType<typeof makeSoluble>;

export function makeSoluble(calendar: Calendar) {
  const materials: THREE.Material[] = [];
  const tiles = calendar.tiles.map((tile, index) => {
    const gone = uniform(0);
    const seed = index * 3.17 + 0.5;

    const face = new THREE.MeshBasicNodeMaterial({ alphaTest: 0.5 });
    const p = uv() as any;
    const n = soft(vec3(p.x.mul(3.2), p.y.mul(4), seed)) as any;
    const fine = soft(vec3(p.x.mul(11), p.y.mul(13), seed + 9), 3) as any;
    // Where the colour has left: patchy, starting early.
    const bleed = smoothstep(0, 0.5, gone.mul(1.7).sub(n.mul(0.7))) as any;
    // Where the face itself has gone: starting a third of the way in, ragged.
    const hold = n.mul(0.75).add(fine.mul(0.25)) as any;
    const front = gone.mul(1.55).sub(0.5) as any;
    const edge = smoothstep(0.1, 0, hold.sub(front)).mul(smoothstep(0, 0.05, gone)) as any;
    face.colorNode = Fn(() => {
      const rgb = tile.faceColour(p) as any;
      const ghost = mix(vec3(0.9, 0.9, 0.95), rgb, 0.18) as any;
      // The pigment gathers into the front as it goes, deeper and richer there.
      const rich = rgb.mul(rgb).mul(1.25) as any;
      const washed = mix(mix(rgb, ghost, bleed), rich, edge.mul(0.6)) as any;
      return vec4(washed.mul(caustic(positionWorld).mul(0.55).add(1)), 1);
    })() as any;
    face.opacityNode = insideFace(p).and(hold.greaterThan(front)).select(float(1), float(0)) as any;
    tile.face.material = face;
    materials.push(face);

    // The body behind goes a little after the face, from its own noise.
    const body = (tile.body.material as THREE.MeshPhysicalNodeMaterial).clone();
    const lagged = smoothstep(0.3, 1, gone) as any;
    const q = positionLocal as any;
    const bodyHold = soft(vec3(q.x.mul(3.5), q.y.mul(3.5), q.z.mul(3.5).add(seed))) as any;
    body.alphaTest = 0.5;
    body.opacityNode = bodyHold.greaterThan(lagged.mul(1.2).sub(0.1)).select(float(1), float(0)) as any;
    body.emissiveNode = materialColor.mul(caustic(positionWorld).mul(0.45)) as any;
    tile.body.material = body;
    materials.push(body);

    return { tile, gone };
  });

  // The plate, the frame and the title, as sugar: one melt from 0 to 1, paling first, then going from the outside of the
  // calendar inward, in a ragged front.
  const melt = uniform(0);
  const sugar = color("#fbf3e6");
  const outside = (w: any) => max(abs(w.x).div(7.6), abs(w.y.sub(0.7)).div(5.6)) as any;
  const solid = (mesh: THREE.Mesh) => {
    const material = mesh.material as THREE.MeshStandardNodeMaterial;
    const w = positionWorld as any;
    const n = soft(w.mul(1.3)) as any;
    const hold = float(1.05).sub(outside(w).mul(0.55)).add(n.mul(0.4).sub(0.2)) as any;
    const front = melt.mul(1.45).sub(0.1) as any;
    material.colorNode = mix(materialColor, sugar, smoothstep(0, 0.5, melt).mul(0.5).add(smoothstep(0.12, 0, hold.sub(front)).mul(0.3))) as any;
    material.emissiveNode = materialColor.mul(caustic(w).mul(0.45)) as any;
    material.alphaTest = 0.5;
    material.opacityNode = hold.greaterThan(front).select(float(1), float(0)) as any;
    material.needsUpdate = true;
  };
  solid(calendar.plate);
  solid(calendar.frame);
  solid(calendar.title);
  // The flat words fade as the plate goes.
  const fade = float(1).sub(smoothstep(0.05, 0.4, melt)) as any;
  for (const mesh of [calendar.subtitle, calendar.corner]) {
    const material = mesh.material as THREE.MeshBasicNodeMaterial;
    const was = material.colorNode as any;
    material.colorNode = vec4(was.rgb, was.a.mul(fade)) as any;
    material.needsUpdate = true;
  }

  // Each frame: how far each tile has gone, and the melt. A tile thins toward the plate as it goes.
  const apply = (gone: number[], meltNow: number) => {
    tiles.forEach(({ tile, gone: g }, i) => {
      const v = gone[i];
      g.value = v;
      const thin = 1 - 0.7 * THREE.MathUtils.smoothstep(v, 0.25, 0.95);
      tile.body.scale.z = thin;
      tile.body.position.z = (TILE.d / 2) * thin;
      tile.face.position.z = TILE.d * thin + 0.002;
      tile.body.visible = tile.face.visible = v < 0.999;
    });
    melt.value = meltNow;
    const whole = meltNow < 0.999;
    calendar.plate.visible = calendar.frame.visible = calendar.title.visible = calendar.subtitle.visible = calendar.corner.visible = whole;
  };

  return { tiles, melt, apply, dispose: () => materials.forEach((m) => m.dispose()) };
}

// Where a point on the window of a tile's face lies, for the ink to start from: the window inside the face, as the
// calendar draws it.
export const WINDOW = { w: TILE.w - 0.03 - 0.1, h: TILE.h - 0.03 - 0.27 - 0.05, y: (0.05 - 0.27) / 2 };
