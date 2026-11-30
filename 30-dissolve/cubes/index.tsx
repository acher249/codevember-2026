/* eslint-disable @typescript-eslint/no-explicit-any -- TSL's node types do not model every operator. */
import { useFrame } from "@react-three/fiber";
import { useEffect, useMemo, useRef } from "react";
import * as THREE from "three/webgpu";
import { attribute, color, positionWorld, reflector, smoothstep, uniform, vec2 } from "three/tsl";
import { RoundedBoxGeometry } from "three/addons/geometries/RoundedBoxGeometry.js";
import { useGrabbable } from "../../shared/engine/controls";
import { useDispose } from "../../shared/engine/dispose";
import { dismissPrompt } from "../../shared/engine/prompt";
import { useSettingAction } from "../../shared/engine/settings";
import { sound } from "../../shared/engine/sound";
import type { DayDefinition } from "../../shared/engine/types";
import { followPrompt } from "../../shared/ui/Follow";
import { shareResult } from "../../shared/ui/Share";
import { BASE, CalendarLights, Space, useCalendar, useFocusOnCalendar } from "../calendar/stage";
import { FLOOR, makeSim } from "./sim";
import { clatter, snap } from "./sound";
import { buildVoxels, letterSlots, type Slot } from "./voxels";

// The calendar falls to pieces as voxels. Every part of it is a block of small glossy cubes waiting inside it, each
// coloured from the poster pixel or the ceramic it was cut from; a click lets a tile go, its cubes tumbling onto a dark
// polished floor and heaping there, shaking the tiles beside it loose. When it is all down the heap lifts, a wave at a
// time, into the thank-you's letters, a mosaic of the whole month. One instanced draw for every cube.

function Scene() {
  const calendar = useCalendar("cubes");
  useFocusOnCalendar();
  const voxels = useMemo(() => buildVoxels(calendar), [calendar]);

  const cubes = useMemo(() => {
    // Rounded just enough that every edge catches the light.
    const geometry = new RoundedBoxGeometry(1, 1, 1, 1, 0.14);
    geometry.setAttribute("aColour", new THREE.InstancedBufferAttribute(voxels.colour, 3));
    const material = new THREE.MeshPhysicalNodeMaterial({ roughness: 0.32, clearcoat: 0.8, clearcoatRoughness: 0.12 });
    const tint = attribute("aColour", "vec3") as any;
    material.colorNode = tint;
    // A touch of its own light, so a poster's colours stay as bright in the heap as they were on the face.
    material.emissiveNode = tint.mul(0.1);
    const mesh = new THREE.InstancedMesh(geometry, material, voxels.count);
    mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    mesh.frustumCulled = false;
    mesh.castShadow = mesh.receiveShadow = true;
    return mesh;
  }, [voxels]);
  const sim = useMemo(() => makeSim(voxels, cubes), [voxels, cubes]);

  // The floor: near black and polished, a mirror at a quarter strength, fading out into the dark all round; not there
  // at all until the first tile goes, so the calendar starts as it always stands.
  const floor = useMemo(() => {
    const fade = uniform(0);
    const mirror = reflector({ resolutionScale: 0.5, bounces: false }) as any;
    mirror.target.rotateX(-Math.PI / 2);
    mirror.target.position.y = FLOOR;
    const material = new THREE.MeshPhysicalNodeMaterial({ color: "#09090c", roughness: 0.3, clearcoat: 1, clearcoatRoughness: 0.06, transparent: true });
    const p = positionWorld as any;
    material.emissiveNode = mirror.rgb.mul(0.28);
    material.opacityNode = (fade as any).mul(smoothstep(15, 5, p.xz.sub(vec2(0.5, 1.5)).length())) as any;
    material.colorNode = color("#09090c");
    const geometry = new THREE.PlaneGeometry(40, 40);
    geometry.rotateX(-Math.PI / 2);
    const mesh = new THREE.Mesh(geometry, material);
    mesh.position.y = FLOOR;
    mesh.receiveShadow = true;
    mesh.visible = false;
    return { mesh, mirror, fade };
  }, []);
  useDispose(cubes.geometry, cubes.material as THREE.Material, cubes, floor.mesh.geometry, floor.mesh.material as THREE.Material);

  const state = useRef({ floor: 0, spelt: false, picked: -1, slots: null as Slot[] | null });
  const slots = () => (state.current.slots ??= letterSlots());
  const begin = () => dismissPrompt();

  // What a press can knock: a tile, the title (and the line under it), or the plate and frame once the tiles are down;
  // a press on the plate before then takes the nearest tile.
  const raycaster = useMemo(() => new THREE.Raycaster(), []);
  const owner = useMemo(() => {
    const map = new Map<THREE.Object3D, number>();
    voxels.parts.forEach((part, p) => part.meshes.forEach((m) => map.set(m, p)));
    return map;
  }, [voxels]);
  useGrabbable({
    pick: (ray) => {
      if (sim.stage !== "standing") return null;
      raycaster.ray.copy(ray);
      const targets = [...owner.keys()].filter((m) => m.visible && m !== calendar.corner);
      const hit = raycaster.intersectObjects(targets, false)[0];
      if (!hit) return null;
      state.current.picked = owner.get(hit.object) ?? -1;
      return { distance: hit.distance, point: hit.point.clone() };
    },
    grab: (point) => {
      let p = state.current.picked;
      if (p < 0) return;
      if (p === voxels.plate || p === voxels.frame) {
        const standing = sim.tileParts.filter((t) => sim.isWhole(t));
        if (standing.length) {
          p = standing.reduce((a, b) => (voxels.parts[a].meshes[0].position.distanceToSquared(point) < voxels.parts[b].meshes[0].position.distanceToSquared(point) ? a : b));
          point = null as any;
        }
      }
      if (p === voxels.subtitle) p = voxels.title;
      if (sim.breakPart(p, point)) {
        if (p === voxels.title) sim.breakPart(voxels.subtitle, null);
        if (p === voxels.plate) [voxels.frame, voxels.corner].forEach((q) => sim.breakPart(q, null));
        sound.play("crack", { gain: 0.35, size: 0.2, pitch: 1.4 });
        begin();
      }
    },
    drag: () => {},
    release: () => {}
  });

  useSettingAction("dissolve", () => {
    sim.dropAll();
    begin();
  });
  useSettingAction("again", () => {
    sim.gather();
    state.current.spelt = false;
  });

  useEffect(() => {
    (window as any).__cubes = { hit: (n: number) => sim.breakPart(sim.tileParts[n], null) && begin(), drop: () => (sim.dropAll(), begin()), again: () => sim.gather(), stage: () => sim.stage };
    return () => {
      delete (window as any).__cubes;
    };
  });

  useFrame((_, dt) => {
    const s = state.current;
    const out = sim.update(dt, slots);
    const now = performance.now() / 1000;
    clatter(out.impacts, now);
    for (const progress of out.snaps) snap(progress, now);

    // The floor in as the first tile goes, and away again once the calendar is whole.
    const wanted = sim.started ? 1 : 0;
    s.floor += (wanted - s.floor) * (1 - Math.exp(-dt * (wanted ? 2.5 : 1.5)));
    if (wanted === 0 && s.floor < 0.002) s.floor = 0;
    floor.fade.value = s.floor;
    floor.mesh.visible = s.floor > 0;

    // The moment: the whole message spelt out.
    if (!s.spelt && sim.stage === "spelt") {
      s.spelt = true;
      followPrompt.earn("thanks");
      shareResult.set("I knocked the whole Codevember calendar down, cube by cube, and it put itself back together as a thank-you.");
    }
  });

  return (
    <>
      <Space />
      <CalendarLights />
      <primitive object={calendar.group} />
      <primitive object={cubes} />
      <primitive object={floor.mesh} />
      <primitive object={floor.mirror.target} />
    </>
  );
}

const day: DayDefinition = {
  ...BASE,
  settings: {
    dissolve: { type: "action", label: "Drop it all" },
    again: { type: "action", label: "Bring it back" }
  },
  prompt: { title: "Knock it down", detail: "Click a day" },
  hint: "Click a day and it falls apart into cubes, knocking its neighbours loose; once it is all down, the cubes rise into a message. Drag to look around, scroll to come closer.",
  hintControls: "",
  Scene
};
export default day;
