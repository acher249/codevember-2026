"use client";

/* eslint-disable @typescript-eslint/no-explicit-any -- TSL's node types do not model every operator. */
import { useEffect, useMemo } from "react";
import * as THREE from "three/webgpu";
import { attribute, cameraFar, cameraNear, cameraPosition, cross, dot, exp, float, fract, max, min, mix, normalize, perspectiveDepthToViewZ, positionGeometry, positionView, screenUV, sin, smoothstep, step, time, uv, vec3, vec4 } from "three/tsl";
import { useDispose } from "../shared/engine/dispose";
import { focusDistance, OVERLAY_LAYER, overlayLink } from "../shared/engine/Post";
import { lehmer } from "../shared/engine/random";
import type { Lighting } from "./light";

// The air round the comb, drawn in the overlay pass and hidden behind whatever is nearer: pollen and wax dust turning
// in the low sun, bright where they cross its shafts and when they are between the eye and the sun, a few close to the
// lens as big soft discs; and the shafts themselves, slanting down past the frame. Centimetres.

const APERTURE = 0.5;
const MOST = 0.04;
// Where each shaft passes (it runs along the sunlight) and how wide it is.
const BEAMS: [number, number, number, number][] = [
  [-14, 6, -12, 4.5],
  [10, 2, -20, 6],
  [-30, -2, -35, 7],
  [26, 10, -30, 5],
  [-4, -10, 8, 3.5]
];
const BEAM_LENGTH = 260;

function facing(centre: any, radius: any) {
  const toEye = normalize(cameraPosition.sub(centre).add(vec3(0, 0, 1e-5))) as any;
  const right = normalize(cross(vec3(0, 1, 0), toEye).add(vec3(1e-4, 0, 0))) as any;
  const up = cross(toEye, right) as any;
  return centre.add(right.mul(positionGeometry.x.mul(radius.mul(2)))).add(up.mul(positionGeometry.y.mul(radius.mul(2)))) as any;
}

export function Air({ l, motes }: { l: Lighting; motes: number }) {
  const parts = useMemo(() => {
    const random = lehmer(2803);
    const draw = () => {
      const m = new THREE.MeshBasicNodeMaterial({ transparent: true, depthWrite: false, depthTest: false, blending: THREE.AdditiveBlending });
      m.colorNode = vec4(0, 0, 0, 0);
      return m;
    };
    const identity = new THREE.Matrix4();
    const quad = new THREE.PlaneGeometry(1, 1);
    const moteQuad = quad.clone();
    const a = new Float32Array(motes * 4);
    for (let i = 0; i < motes; i++) a.set([random(), random(), random(), random()], i * 4);
    moteQuad.setAttribute("aA", new THREE.InstancedBufferAttribute(a, 4));
    const moteMaterial = draw();
    const moteMesh = new THREE.InstancedMesh(moteQuad, moteMaterial, motes);
    for (let i = 0; i < motes; i++) moteMesh.setMatrixAt(i, identity);
    const beamQuad = quad.clone();
    beamQuad.setAttribute("aBeam", new THREE.InstancedBufferAttribute(new Float32Array(BEAMS.flat()), 4));
    const beamMaterial = draw();
    const beams = new THREE.InstancedMesh(beamQuad, beamMaterial, BEAMS.length);
    for (let i = 0; i < BEAMS.length; i++) beams.setMatrixAt(i, identity);
    for (const mesh of [moteMesh, beams]) {
      mesh.frustumCulled = false;
      mesh.layers.set(OVERLAY_LAYER);
    }
    return { quad, moteQuad, moteMesh, moteMaterial, beamQuad, beams, beamMaterial };
  }, [motes]);
  useDispose(parts.quad, parts.moteQuad, parts.moteMaterial, parts.beamQuad, parts.beamMaterial);

  useEffect(
    () =>
      overlayLink.listen((depth) => {
        const sceneZ = () => perspectiveDepthToViewZ(depth.sample(screenUV).r, cameraNear, cameraFar) as any;
        const t = time as any;
        const axis = (l.toSun as any).negate() as any;

        // Shafts: a soft bell across, fading at the ends and where the eye looks along one, softly cut by the scene.
        {
          const b = attribute("aBeam", "vec4") as any;
          const centreAt = () => b.xyz.add(axis.mul(positionGeometry.y.mul(BEAM_LENGTH))) as any;
          {
            const c = centreAt();
            const toEye = normalize(cameraPosition.sub(c)) as any;
            const right = normalize(cross(axis, toEye).add(vec3(1e-4, 0, 0))) as any;
            parts.beamMaterial.positionNode = c.add(right.mul(positionGeometry.x.mul(b.w.mul(2)))) as any;
          }
          const c = centreAt();
          const across = uv().x.sub(0.5).mul(2) as any;
          const along = uv().y as any;
          const bell = exp(across.mul(across).mul(-4)) as any;
          const ends = smoothstep(0, 0.35, along).mul(float(1).sub(smoothstep(0.6, 1, along))) as any;
          const view = normalize(c.sub(cameraPosition)) as any;
          const sideOn = float(1).sub(dot(view, axis).abs().pow(3)) as any;
          const soft = smoothstep(0, 6, positionView.z.sub(sceneZ())) as any;
          const breathe = sin(t.mul(0.5).add(b.x.mul(0.3))).mul(0.2).add(sin(t.mul(1.3).add(b.y)).mul(0.08)).add(0.85) as any;
          parts.beamMaterial.colorNode = vec4((l.sun as any).mul(vec3(1, 0.75, 0.45)).mul(bell.mul(ends).mul(sideOn).mul(soft).mul(breathe).mul(0.09)), 1) as any;
          parts.beamMaterial.needsUpdate = true;
        }

        // Motes: in a box round the comb, drifting up and about; some close to the lens.
        {
          const s = attribute("aA", "vec4") as any;
          const box = vec3(110, 60, 90) as any;
          const lo = vec3(-55, -30, -50) as any;
          const drift = vec3(sin(t.mul(0.11).add(s.x.mul(40))).mul(4), sin(t.mul(0.07).add(s.y.mul(30))).mul(3).add(t.mul(0.5)), sin(t.mul(0.09).add(s.z.mul(50))).mul(4)) as any;
          const nearLens = step(s.w, 0.1) as any;
          const lensBox = 22;
          const centre = () => mix(lo.add(fract(s.xyz.add(drift.div(box))).mul(box)), cameraPosition.add(fract(s.xyz.add(drift.mul(0.5).div(lensBox)).sub(cameraPosition.div(lensBox))).sub(0.5).mul(lensBox)), nearLens) as any;
          const sizing = (c: any) => {
            const away = max(cameraPosition.sub(c).length(), 1) as any;
            const sharp = max(float(0.025), away.mul(0.0008)).mul(s.y.mul(1.6).add(0.4)) as any;
            const blur = min(away.sub(focusDistance).abs().mul(APERTURE * 0.5).div(focusDistance), away.mul(MOST)) as any;
            return { sharp, blur, radius: sharp.add(blur) };
          };
          const c0 = centre();
          parts.moteMaterial.positionNode = facing(c0, sizing(c0).radius);
          const c1 = centre();
          const z = sizing(c1);
          let inBeam: any = float(0);
          for (const [x, y, zz, w] of BEAMS) {
            const d = c1.sub(vec3(x, y, zz)) as any;
            const off = d.sub(axis.mul(dot(d, axis))).length() as any;
            inBeam = inBeam.add(exp(off.div(w).pow(2).mul(-2.5)));
          }
          // Brighter against the sun: lit from behind, as dust is.
          const toward = max(dot(normalize(c1.sub(cameraPosition)), l.toSun), 0).pow(3) as any;
          const spread = z.sharp.div(z.sharp.add(z.blur)).pow(2).max(0.03) as any;
          const r = uv().sub(0.5).length() as any;
          const soft = smoothstep(0.02, 0.4, z.blur) as any;
          const shape = mix(float(1).sub(smoothstep(0.1, 0.5, r)), float(1).sub(smoothstep(0.36, 0.5, r)).mul(0.8), soft) as any;
          const shown = step(sceneZ(), positionView.z) as any;
          const twinkle = sin(t.mul(s.z.mul(2).add(0.5)).add(s.x.mul(60))).mul(0.3).add(0.7) as any;
          const lit = (l.sun as any).mul(vec3(1, 0.8, 0.55)).mul(inBeam.min(1.5).mul(0.8).add(toward.mul(1.2)).add(0.06)) as any;
          parts.moteMaterial.colorNode = vec4(lit.mul(spread.mul(shape).mul(shown).mul(twinkle).mul(0.7)), 1) as any;
          parts.moteMaterial.needsUpdate = true;
        }
      }),
    [parts, l]
  );

  return (
    <>
      <primitive object={parts.beams} />
      <primitive object={parts.moteMesh} />
    </>
  );
}
