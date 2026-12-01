/* eslint-disable @typescript-eslint/no-explicit-any -- TSL's node types do not model every operator. */
import * as THREE from "three/webgpu";
import { abs, exp, float, positionWorld, screenUV, smoothstep, uniform, vec2, vec3, vec4, viewportSharedTexture } from "three/tsl";
import { noise } from "./noise";
import { lightHub } from "../../shared/hub/budget";
import { LATE, type Field } from "./field";

// The air in front of the burning month, as two sheets a little before its face, as large as the month and what stands on
// it. The first wavers what is seen through it just over the front, as hot air does, rising. The second adds the fire's
// glow round its edge, out into the dark where the month has gone and onto what is still to burn: the bloom the hub's own
// look leaves out. Both are nothing where no front is near, and are not drawn at all until the fire is lit.

export function buildAir(fire: Field) {
  const geometry = new THREE.PlaneGeometry(1, 1);
  const q = () => fire.toGroup.mul(vec4(positionWorld, 1)).xy as any;
  // The slab with the title's room above it (centre x, y and half width, height): the air is hot only over what is there
  // to burn, fading out round it.
  const rect = uniform(new THREE.Vector4(0, 0, 1, 1));
  const over = (p: any) => {
    const r = rect as any;
    const outside = abs(p.sub(r.xy)).sub(r.zw).max(0).length() as any;
    return exp(outside.mul(-5)).mul(fire.inView(p).select(float(1), float(0))) as any;
  };

  const shimmer = new THREE.MeshBasicNodeMaterial({ transparent: true, depthWrite: false });
  shimmer.fog = false;
  {
    const p = q();
    const v = fire.field(p) as any;
    // Hottest a little behind the faces' line, where the flames stand, and over the slab's, fainter.
    const heat = exp(abs(v.sub(LATE.face + 0.3)).mul(-2.4))
      .add(exp(abs(v.sub(LATE.slab + 0.3)).mul(-2.4)).mul(0.6))
      .mul(over(p))
      .min(1) as any;
    const rising = vec2(0, fire.clock.mul(-1.7)) as any;
    const wobble = vec2(noise(p.mul(3.2).add(rising), fire.clock.mul(0.8)), noise(p.mul(3.2).add(rising).add(7.1), fire.clock.mul(0.8))) as any;
    shimmer.colorNode = vec4(viewportSharedTexture(screenUV.add(wobble.mul(heat.mul(0.0065)))).rgb, heat) as any;
    shimmer.maskNode = heat.greaterThan(0.02) as any;
  }
  const shimmerMesh = new THREE.Mesh(geometry, shimmer);
  shimmerMesh.renderOrder = 1;

  const glow = new THREE.MeshBasicNodeMaterial({ transparent: true, depthWrite: false, blending: THREE.AdditiveBlending });
  glow.fog = false;
  {
    const p = q();
    const v = fire.field(p) as any;
    const flicker = noise(p.mul(1.3), fire.clock.mul(3.1)).mul(0.3).add(1) as any;
    // Behind the line, into the dark, slowly; ahead, onto the surface, quickly.
    const around = (d: any) => d.greaterThan(0).select(exp(d.mul(-2.6)), exp(d.mul(5))) as any;
    const near = around(v.sub(LATE.face)).add(around(v.sub(LATE.slab)).mul(0.6)).add(around(v.sub(LATE.title)).mul(0.25)).mul(over(p)) as any;
    const hot = smoothstep(0.25, 1.4, near) as any;
    glow.colorNode = vec4(vec3(0.95, 0.3, 0.05).mul(near.mul(0.16)).add(vec3(1.0, 0.62, 0.25).mul(hot.mul(0.12))).mul(flicker), 1) as any;
  }
  const glowMesh = new THREE.Mesh(geometry, glow);
  glowMesh.renderOrder = 2;

  // On a phone (a light hub, budget.ts) no shimmer: it copies the whole frame each frame it is drawn. The glow stays.
  const meshes = lightHub() ? [glowMesh] : [shimmerMesh, glowMesh];
  // Over the slab (its centre and size in the month's units), the title's room above it included.
  const place = (x: number, y: number, w: number, h: number, z: number) => {
    shimmerMesh.position.set(x, y + 0.6, z);
    glowMesh.position.set(x, y + 0.6, z + 0.01);
    for (const mesh of meshes) mesh.scale.set(w + 2.4, h + 3.4, 1);
    rect.value.set(x, y + 0.6, w / 2, h / 2 + 0.7);
  };
  return { meshes, place, geometry, materials: [shimmer, glow] };
}
