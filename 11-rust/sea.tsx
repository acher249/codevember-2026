"use client";

import { useFrame, useThree } from "@react-three/fiber";
import { useEffect, useMemo } from "react";
import { cameraPosition, float, length, positionWorld, smoothstep, texture3D, uniform, vec3 } from "three/tsl";
import * as THREE from "three/webgpu";
import { bakeField } from "../07-hollow/field";
import { buildWaves, oceanMaterial } from "../07-hollow/ocean";
import { useStartTier } from "./light";

/* eslint-disable @typescript-eslint/no-explicit-any -- TSL's node types do not model every operator. */

// Hollow's polarGrid with its middle left out: only the rings from `from` units outward, and no fan to the centre. Every
// ring kept is where Hollow's would be, so the water there is the same; inside, the sea is all masked away, but each pixel
// of it would still run the whole water shader before being thrown out, over most of the lower half of the screen.
function outerRings(rings: number, spokes: number, from: number) {
  const radii: number[] = [];
  for (let i = 0, r = 0.42; i < rings; i++, r = r * 1.052 + 0.04) radii.push(r);
  // From the last ring short of `from`, so the band reaching across it stays.
  const kept = radii.slice(Math.max(0, radii.findIndex((r) => r >= from) - 1));
  const position = new Float32Array(kept.length * spokes * 3);
  kept.forEach((r, i) => {
    for (let j = 0; j < spokes; j++) {
      const a = (j / spokes) * Math.PI * 2;
      position.set([Math.cos(a) * r, 0, Math.sin(a) * r], (i * spokes + j) * 3);
    }
  });
  const index: number[] = [];
  for (let i = 0; i < kept.length - 1; i++) {
    for (let j = 0; j < spokes; j++) {
      const a = i * spokes + j;
      const b = i * spokes + ((j + 1) % spokes);
      index.push(a, b, a + spokes, b, b + spokes, a + spokes);
    }
  }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute("position", new THREE.BufferAttribute(position, 3));
  geometry.setIndex(index);
  geometry.boundingSphere = new THREE.Sphere(new THREE.Vector3(), 1e5);
  return geometry;
}

// Hollow's sea, from its shoreline out to the horizon. The water there keeps clear of a peach, so here the peach is put a
// long way off. The sea starts `shore` units out along -z, its edge wandering, and thins out with distance so the scanned
// sea behind it takes over.
// The grid leaves out the middle, inside the shore, where the water is masked away anyway, so it looks the same.
export function Sea({ shore, level = 0, fade = [60, 260] }: { shore: number; level?: number; fade?: [number, number] }) {
  // The tier the visit started on, so Auto stepping down never rebuilds the waves in view.
  const tier = useStartTier();
  const gl = useThree((state) => state.gl) as unknown as THREE.WebGPURenderer;
  const scene = useThree((state) => state.scene);
  const field = useMemo(() => bakeField(tier === "low" ? 64 : 96), [tier]);
  const time = useMemo(() => uniform(0), []);
  const follow = useMemo(() => uniform(new THREE.Vector2()), []);
  const gridScale = useMemo(() => uniform(1), []);
  const sea = useMemo(() => buildWaves({ size: tier === "low" ? 128 : 256, lengths: tier === "low" ? [96, 15] : [120, 26], wind: 4, fetchKm: 60, direction: 0.4, height: 0.22 }, time), [tier, time]);
  // The edge of the water wanders 1.2 units either side of `shore` and the waves push it about a unit more, so rings from
  // 8 units inside it leave nothing out.
  const grid = useMemo(() => outerRings(tier === "low" ? 110 : 150, tier === "low" ? 150 : 240, shore - 8), [tier, shore]);
  const [fadeFrom, fadeTo] = fade;
  const material = useMemo(() => {
    const water = oceanMaterial(false, {
      resolutionScale: tier === "high" ? 0.5 : tier === "medium" ? 0.38 : 0.26,
      cascades: sea.cascades,
      peachInverse: uniform(new THREE.Matrix4().makeTranslation(0, 0, -1e4)),
      bladeNormal: uniform(new THREE.Vector3(0, 1, 0)),
      bladeDepth: uniform(0),
      time,
      noise: field,
      impacts: [],
      gridScale,
      follow
    });
    const wander = (texture3D(field, vec3(positionWorld.x.mul(0.06), float(0.3), time.mul(0.03))) as any).g.sub(0.5).mul(2.4);
    const past = (positionWorld.z as any).negate().sub(shore).add(wander) as any;
    const dist = length(cameraPosition.sub(positionWorld)) as any;
    water.maskNode = past.greaterThan(0);
    water.opacityNode = (water.opacityNode as any).mul(smoothstep(0, 1.6, past)).mul(float(1).sub(smoothstep(fadeFrom, fadeTo, dist)));
    return water;
  }, [sea, field, time, gridScale, follow, tier, shore, fadeFrom, fadeTo]);

  // The mirror takes its plane from this, which only works from inside the scene.
  useEffect(() => {
    const target = material.userData.mirror.target;
    target.position.y = level;
    scene.add(target);
    return () => {
      scene.remove(target);
    };
  }, [scene, material, level]);
  useEffect(
    () => () => {
      material.dispose();
      grid.dispose();
      field.dispose();
      sea.textures.forEach((item) => item.dispose());
    },
    [material, grid, field, sea]
  );

  useFrame(({ camera }, delta) => {
    time.value += Math.min(delta, 0.05);
    gl.compute(sea.computes);
    follow.value.set(camera.position.x, camera.position.z);
    // The mirror's camera copies the view's layers, so it has to be told again each frame to leave out what is not reflected.
    material.userData.mirror.reflector.getVirtualCamera(camera).layers.set(0);
  });

  return <mesh geometry={grid} material={material} position-y={level} frustumCulled={false} renderOrder={1} />;
}
