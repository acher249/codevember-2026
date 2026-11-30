/* eslint-disable @typescript-eslint/no-explicit-any -- TSL's node types do not model every operator. */
import { useFrame, useThree } from "@react-three/fiber";
import { useEffect, useMemo } from "react";
import { clear, suspend } from "suspend-react";
import * as THREE from "three/webgpu";
import { Fn, attribute, cameraPosition, color, mix, mx_fractal_noise_float, normalize, positionGeometry, positionWorld, sin, smoothstep, time, vec3, vec4 } from "three/tsl";
import { useDispose } from "../../shared/engine/dispose";
import { focusBlur, focusDistance } from "../../shared/engine/Post";
import { StudioEnvironment } from "../../shared/engine/studio";
import type { DayDefinition } from "../../shared/engine/types";
import { buildCalendar, PLATE, type Calendar } from "./build";

// What every version of Dissolve shares: the calendar (built once per version and let go of on leaving), the space it
// hangs in as the hub shows it (black above through grey to pale below, soft white specks at every depth, a key light from
// the upper left), the lens focused on it, and the start of the day's definition.

export function useCalendar(version: string): Calendar {
  const calendar = suspend(() => buildCalendar(), ["dissolve-calendar", version]);
  useEffect(
    () => () => {
      calendar.dispose();
      clear(["dissolve-calendar", version]);
    },
    [calendar, version]
  );
  return calendar;
}

// The hub's space: a sky round the eye, and specks hung at real depths so the lens turns the near and far ones to discs.
export function Space({ specks = 320 }: { specks?: number }) {
  const camera = useThree((state) => state.camera);
  const { sky, lights } = useMemo(() => {
    const skyMaterial = new THREE.MeshBasicNodeMaterial({ side: THREE.BackSide, depthWrite: false });
    skyMaterial.colorNode = Fn(() => {
      const d = normalize(positionWorld.sub(cameraPosition)) as any;
      const up = smoothstep(-0.1, 0.9, d.y) as any;
      const down = smoothstep(0.1, -0.8, d.y) as any;
      let rgb: any = mix(mix(color("#3a3a3f"), color("#020203"), up), color("#a3a3a8"), down);
      const n = mx_fractal_noise_float(d.mul(1.6).add(vec3(time.mul(0.01), 0, 0)), 3, 2, 0.5) as any;
      rgb = mix(rgb, color("#2c2c31"), smoothstep(0.02, 0.45, n).mul(0.4));
      return vec4(rgb, 1);
    })() as any;
    skyMaterial.fog = false;
    const sky = new THREE.Mesh(new THREE.SphereGeometry(300, 48, 24), skyMaterial);
    sky.frustumCulled = false;
    sky.renderOrder = -10;

    let seed = 7;
    const random = () => ((seed = (seed * 16807) % 2147483647) - 1) / 2147483646;
    const geometry = new THREE.InstancedBufferGeometry();
    geometry.setAttribute("position", new THREE.Float32BufferAttribute([-1, -1, 0, 1, -1, 0, 1, 1, 0, -1, 1, 0], 3));
    geometry.setIndex([0, 1, 2, 0, 2, 3]);
    const at: number[] = [];
    for (let i = 0; i < specks; i++) {
      const u = random() * 2 - 1;
      const a = random() * Math.PI * 2;
      const r = 5 + 60 * Math.cbrt(random());
      const s = Math.sqrt(1 - u * u);
      at.push(Math.cos(a) * s * r, u * r * 0.55, Math.sin(a) * s * r - 4, 0.03 + 0.18 * random() ** 2);
    }
    geometry.setAttribute("aAt", new THREE.InstancedBufferAttribute(new Float32Array(at), 4));
    geometry.instanceCount = specks;
    const material = new THREE.MeshBasicNodeMaterial({ transparent: true, depthWrite: false, blending: THREE.AdditiveBlending });
    const placed = attribute("aAt", "vec4") as any;
    const bob = vec3(sin(time.mul(0.21).add(placed.x)), sin(time.mul(0.17).add(placed.y)), sin(time.mul(0.19).add(placed.z))).mul(0.3) as any;
    const centre = placed.xyz.add(bob) as any;
    const toEye = normalize(cameraPosition.sub(centre)) as any;
    const right = normalize(vec3(toEye.z, 0, toEye.x.negate())) as any;
    const upward = normalize(toEye.cross(right).negate()) as any;
    material.positionNode = centre.add(right.mul(positionGeometry.x.mul(placed.w))).add(upward.mul(positionGeometry.y.mul(placed.w))) as any;
    material.colorNode = Fn(() => {
      const r = positionGeometry.xy.length() as any;
      return vec4(color("#f3efe8").mul(smoothstep(1, 0.2, r).mul(0.5).add(smoothstep(0.45, 0, r).mul(1.3))).mul(sin(time.mul(0.9).add(placed.x)).mul(0.3).add(0.6)), 1);
    })() as any;
    const lights = new THREE.Mesh(geometry, material);
    lights.frustumCulled = false;
    return { sky, lights };
  }, [specks]);
  useDispose(sky.geometry, sky.material as THREE.Material, lights.geometry, lights.material as THREE.Material);
  useFrame(() => sky.position.copy(camera.position));
  return (
    <>
      <primitive object={sky} />
      <primitive object={lights} />
    </>
  );
}

// The light on the calendar: a soft key from the upper left that casts the tiles' shadows on the plate, a cool fill, and a
// studio's soft boxes for the ceramic to reflect.
export function CalendarLights() {
  const key = useMemo(() => {
    const light = new THREE.DirectionalLight("#fff4e6", 2.4);
    light.position.set(-6, 8, 10);
    light.castShadow = true;
    light.shadow.mapSize.setScalar(2048);
    const s = light.shadow.camera as THREE.OrthographicCamera;
    s.left = -8;
    s.right = 8;
    s.top = 7;
    s.bottom = -7;
    s.near = 1;
    s.far = 40;
    light.shadow.bias = -0.0004;
    light.shadow.normalBias = 0.02;
    light.shadow.radius = 4;
    return light;
  }, []);
  return (
    <>
      <StudioEnvironment
        ambient="#3a3a44"
        intensity={0.7}
        boxes={[
          { position: [-6, 6, 8], scale: [6, 4, 1], color: "#fff1dd", intensity: 2.2 },
          { position: [6, 2, 8], scale: [4, 6, 1], color: "#dfe6f5", intensity: 1 },
          { position: [0, 10, 2], scale: [14, 1, 6], color: "#ffffff", intensity: 0.8 }
        ]}
      />
      <primitive object={key} />
      <primitive object={key.target} />
      <hemisphereLight args={["#d8dcef", "#3a3530", 0.5]} />
    </>
  );
}

// The lens held on the calendar's face.
export function useFocusOnCalendar(blur = 3) {
  const camera = useThree((state) => state.camera);
  useFrame((_, dt) => {
    const d = camera.position.length();
    focusDistance.value += (d - focusDistance.value) * (1 - Math.exp(-dt * 4));
    focusBlur.value = blur;
  });
  useEffect(
    () => () => {
      focusBlur.value = 1;
    },
    []
  );
}

// Seen as the hub shows it: from a little right and below, the whole calendar and its title in view.
export const BASE: Omit<DayDefinition, "Scene"> = {
  camera: {
    position: [3.2, 0.2, 14.5],
    target: [0.2, 1.0, 0],
    fov: 38,
    limits: { turn: { left: 50, right: 50, up: 30, down: 30 }, move: { left: 4, right: 4, down: 3, up: 3, nearer: 5, further: 8 } },
    phone: { position: [1.2, -0.4, 19], target: [0, 0.5, 0], fov: 50 }
  },
  look: { background: "#0b0b0d", exposure: 1, bloom: 0.3, bloomThreshold: 0.85, gi: 0, ao: 0.6, vignette: 0.35, grain: 0.025, haze: 0 },
  passes: { haze: false, bounce: false, overlay: true, depthOfField: { range: 6, air: 0.15, airRate: 0.002, airBehindFocus: 8, sharpSky: true } },
  notes: "The Codevember calendar, the whole month on it, coming apart on the last day."
};

export const CALENDAR_SPAN = { w: PLATE.w, h: PLATE.h };
