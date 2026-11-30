/* eslint-disable @typescript-eslint/no-explicit-any -- TSL's node types do not model every operator. */
"use client";

import { useFrame, useThree } from "@react-three/fiber";
import { useEffect, useMemo, useRef } from "react";
import * as THREE from "three/webgpu";
import { clamp, color, float, mx_noise_float, positionLocal, positionWorld, smoothstep, uniform } from "three/tsl";
import { orbitPoint, useGrabbable } from "../../shared/engine/controls";
import { useDispose } from "../../shared/engine/dispose";
import { dismissPrompt } from "../../shared/engine/prompt";
import { useSettingAction } from "../../shared/engine/settings";
import type { DayDefinition } from "../../shared/engine/types";
import { followPrompt } from "../../shared/ui/Follow";
import { shareResult } from "../../shared/ui/Share";
import { COLUMNS, TILE, textPoints } from "../calendar/build";
import { BASE, CalendarLights, Space, useCalendar, useFocusOnCalendar } from "../calendar/stage";
import { bakeFaces, buildFlock } from "./flock";
import { flutter, useAir } from "./sound";

// Fly away. Touch a day and its face comes apart along crooked cuts into two dozen paper butterflies, each a scrap of the
// day's poster with a pale back, that fold, beat and spiral up and away on a warm breeze; the tile under it crumbles once
// its face has flown, and the flock leaving startles a neighbour or two into following. When every day has gone the
// plate, frame and title peel away as pale flakes, and then the whole flock comes back round as one murmuration and
// settles on the air into a thank-you, the letters made of the butterflies themselves, wings slowly opening and closing.

// How long the plate takes to peel away, left to right, and how long after the last day it starts.
const PLATE_SPAN = 4.2;
const PLATE_AFTER = 2.6;
const MESSAGE = { small: 380, lines: [{ text: "Thanks so much", size: 0.31 }, { text: "for following along", size: 0.31 }], line: [{ text: "30 days, 30 worlds. See you next November.", size: 0.2, weight: 600, family: "body" as const }] };

// What is left of a thing as it crumbles (`amount` 0 whole, 1 gone): a noise over it, with a sweep across it either up the
// tile (its own frame) or left to right over the calendar, and a pale lit edge where it breaks.
function crumble(amount: any, across: boolean) {
  const p = (across ? positionWorld : positionLocal) as any;
  const n = mx_noise_float(p.mul(across ? 2.6 : 7)).mul(0.5).add(0.5) as any;
  const d = across ? clamp(positionWorld.x.add(7.5).div(15), 0, 1).mul(0.78).add(n.mul(0.22)) : n.mul(0.75).add(positionLocal.y.div(TILE.h).add(0.5).mul(0.25));
  const edge = amount.mul(1.12).sub(0.06) as any;
  return { opacity: (d as any).greaterThan(edge).select(float(1), float(0)) as any, rim: smoothstep(edge.add(0.035), edge, d).mul(amount.greaterThan(0.001).select(float(1), float(0))).mul(0.7) as any };
}

function Scene() {
  const calendar = useCalendar("petals");
  useFocusOnCalendar(3.2);
  const camera = useThree((state) => state.camera);
  const gl = useThree((state) => state.gl) as unknown as THREE.WebGPURenderer;
  const atlas = useMemo(() => bakeFaces(calendar), [calendar]);
  const flock = useMemo(() => buildFlock(calendar, atlas.texture), [calendar, atlas]);
  useEffect(() => () => atlas.dispose(), [atlas]);

  // Each tile's body its own material, so each can crumble on its own; the plate, frame and title sweep away together.
  const breaking = useMemo(() => {
    const bodies = calendar.tiles.map((tile) => {
      const amount = uniform(0);
      const material = (tile.body.material as THREE.MeshPhysicalNodeMaterial).clone();
      const c = crumble(amount, false);
      material.opacityNode = c.opacity;
      material.emissiveNode = color("#fff1dc").mul(c.rim) as any;
      material.alphaTest = 0.5;
      tile.body.material = material;
      return { amount, material };
    });
    const plate = uniform(0);
    const c = crumble(plate, true);
    for (const mesh of [calendar.plate, calendar.frame, calendar.title]) {
      const material = mesh.material as THREE.MeshStandardNodeMaterial;
      material.opacityNode = c.opacity;
      material.emissiveNode = color("#fff1dc").mul(c.rim) as any;
      material.alphaTest = 0.5;
      material.needsUpdate = true;
    }
    return { bodies, plate };
  }, [calendar]);
  useDispose(...flock.geometries, ...flock.materials, ...breaking.bodies.map((b) => b.material));

  const tiles = calendar.tiles;
  const state = useRef({
    now: 0,
    baked: 0,
    released: new Float64Array(tiles.length).fill(-1),
    pendingAt: new Float64Array(tiles.length).fill(Infinity),
    pendingGen: new Uint8Array(tiles.length),
    pendingFrom: tiles.map(() => new THREE.Vector2(0.5, 0.5)),
    bodyBack: new Float64Array(tiles.length).fill(Infinity),
    lastRelease: 0,
    plateAt: -1,
    plateFrom: 0,
    gatherAt: -1,
    homeAt: -1,
    earned: false
  });
  const scratch = useMemo(() => ({ plane: new THREE.Plane(new THREE.Vector3(0, 0, 1), -(TILE.d + 0.002)), hit: new THREE.Vector3(), caster: new THREE.Raycaster(), ndc: new THREE.Vector2(), uv: new THREE.Vector2() }), []);
  const air = useAir();

  // The tile under a ray, if it is still whole, and where on its face (uv).
  const tileAt = (ray: THREE.Ray) => {
    const at = ray.intersectPlane(scratch.plane, scratch.hit);
    if (!at) return -1;
    for (const tile of tiles) {
      const u = (at.x - tile.centre.x) / TILE.w + 0.5;
      const v = (at.y - tile.centre.y) / TILE.h + 0.5;
      if (u < 0 || u > 1 || v < 0 || v > 1) continue;
      if (state.current.released[tile.number - 1] >= 0 || state.current.homeAt >= 0) return -1;
      scratch.uv.set(u, v);
      return tile.number - 1;
    }
    return -1;
  };

  // A day set free: its face goes up as butterflies, nearest the touch first, and its neighbours may follow.
  const free = (t: number, from: THREE.Vector2, gen: number) => {
    const s = state.current;
    if (s.released[t] >= 0 || s.homeAt >= 0) return;
    const tile = tiles[t];
    s.released[t] = s.now;
    s.pendingAt[t] = Infinity;
    s.lastRelease = s.now;
    tile.face.visible = false;
    flock.releaseTile(t, s.now, from, tile.centre.x, tile.centre.z);
    flutter(gen > 5 ? 0.45 : 0.8, tile.centre.x / 6);
    dismissPrompt();
    for (const [dc, dr] of [
      [1, 0],
      [-1, 0],
      [0, 1],
      [0, -1]
    ]) {
      const c = tile.column + dc;
      const r = tile.row + dr;
      const n = r * COLUMNS + c;
      if (c < 0 || c >= COLUMNS || r < 0 || n >= tiles.length) continue;
      if (s.released[n] >= 0 || s.pendingAt[n] < Infinity) continue;
      if (Math.random() > 0.5 * 0.5 ** gen) continue;
      s.pendingAt[n] = s.now + 1.1 + Math.random() * 1.3;
      s.pendingGen[n] = gen + 1;
      // Startled from the side the flock left by.
      s.pendingFrom[n].set(dc > 0 ? 0 : dc < 0 ? 1 : 0.5, dr > 0 ? 1 : dr < 0 ? 0 : 0.5);
    }
  };

  useGrabbable({
    pick: (ray) => {
      const t = tileAt(ray);
      return t < 0 ? null : { distance: ray.origin.distanceTo(scratch.hit), point: scratch.hit.clone() };
    },
    grab: (point) => {
      scratch.caster.ray.origin.copy(camera.position);
      scratch.caster.ray.direction.copy(point).sub(camera.position).normalize();
      const t = tileAt(scratch.caster.ray);
      if (t >= 0) free(t, scratch.uv.clone(), 0);
    },
    drag: () => {},
    release: () => {},
    hover: (hovering) => {
      gl.domElement.style.cursor = hovering ? "pointer" : "";
    }
  });

  // A mouse passing over a day is enough.
  useEffect(() => {
    const dom = gl.domElement;
    const move = (event: PointerEvent) => {
      if (event.pointerType !== "mouse") return;
      const rect = dom.getBoundingClientRect();
      scratch.ndc.set(((event.clientX - rect.left) / rect.width) * 2 - 1, -((event.clientY - rect.top) / rect.height) * 2 + 1);
      scratch.caster.setFromCamera(scratch.ndc, camera);
      const t = tileAt(scratch.caster.ray);
      if (t >= 0) free(t, scratch.uv.clone(), 0);
    };
    dom.addEventListener("pointermove", move);
    return () => {
      dom.removeEventListener("pointermove", move);
      dom.style.cursor = "";
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [gl, camera]);

  // Every day still there goes, in a wave from the left.
  const letGo = () => {
    const s = state.current;
    if (s.homeAt >= 0) return;
    for (const tile of tiles) {
      const t = tile.number - 1;
      if (s.released[t] >= 0) continue;
      s.pendingAt[t] = Math.min(s.pendingAt[t], s.now + 0.2 + tile.column * 0.2 + tile.row * 0.12 + Math.random() * 0.3);
      s.pendingGen[t] = 9;
      s.pendingFrom[t].set(0, 0.5);
    }
  };
  useSettingAction("dissolve", letGo);

  // Everything flies back to where it came from and lies down; the plate and the tiles come back under them.
  const bringBack = () => {
    const s = state.current;
    if (s.homeAt >= 0 || !s.released.some((r) => r >= 0)) return;
    s.homeAt = s.now;
    s.pendingAt.fill(Infinity);
    s.plateFrom = breaking.plate.value;
    flock.goHome(s.now);
    for (let t = 0; t < tiles.length; t++) if (s.released[t] >= 0) s.bodyBack[t] = s.now + Math.max(0, Math.min(6, flock.firstHome(t)) - 1.4);
    flutter(1, 0, 2.2);
  };
  useSettingAction("again", bringBack);

  useEffect(() => {
    if (process.env.NODE_ENV === "production") return;
    Object.assign(globalThis, { __petals: { state: state.current, flock, free: (t: number) => free(t, new THREE.Vector2(0.5, 0.5), 0), letGo, bringBack } });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useFrame((_, raw) => {
    const s = state.current;
    const dt = Number.isFinite(raw) && raw > 0 ? Math.min(raw, 1 / 20) : 0;
    s.now += dt;
    // The atlas of faces, drawn over the first few frames (once is enough, but the first may come before the posters).
    if (s.baked < 4) {
      atlas.bake(gl);
      s.baked++;
    }
    for (let t = 0; t < tiles.length; t++) if (s.pendingAt[t] <= s.now) free(t, s.pendingFrom[t], s.pendingGen[t]);

    // Each body crumbles a moment after its face has gone, and comes back before its butterflies land.
    for (let t = 0; t < tiles.length; t++) {
      const b = breaking.bodies[t];
      let amount = 0;
      if (s.homeAt >= 0 && s.released[t] >= 0) amount = 1 - THREE.MathUtils.smoothstep(s.now, s.bodyBack[t], s.bodyBack[t] + 1.3);
      else if (s.released[t] >= 0) amount = THREE.MathUtils.smoothstep(s.now, s.released[t] + 1, s.released[t] + 3.2);
      b.amount.value = amount;
      tiles[t].body.visible = amount < 0.999;
      tiles[t].body.castShadow = amount < 0.5;
    }

    // Once every day has flown, the plate, frame and title go, as flakes; and when they are in the air, the message.
    const allGone = s.released.every((r) => r >= 0);
    if (s.homeAt < 0 && allGone && s.plateAt < 0) {
      s.plateAt = s.lastRelease + PLATE_AFTER;
      flock.releaseFlakes(s.plateAt, PLATE_SPAN);
    }
    let plate = 0;
    if (s.homeAt >= 0) plate = s.plateFrom * (1 - THREE.MathUtils.smoothstep(s.now - s.homeAt, 0.8, 3));
    else if (s.plateAt >= 0) plate = THREE.MathUtils.clamp((s.now - s.plateAt) / PLATE_SPAN, 0, 1);
    breaking.plate.value = plate;
    calendar.plate.visible = calendar.frame.visible = calendar.title.visible = plate < 0.999;
    (calendar.subtitle.material as THREE.Material).opacity = 1 - THREE.MathUtils.smoothstep(plate, 0.28, 0.48);
    (calendar.corner.material as THREE.Material).opacity = 1 - THREE.MathUtils.smoothstep(plate, 0.6, 0.8);
    if (s.homeAt < 0 && s.plateAt >= 0 && s.gatherAt < 0 && s.now > s.plateAt + PLATE_SPAN + 1.8) {
      s.gatherAt = s.now;
      const centre = (orbitPoint.current ?? new THREE.Vector3(...BASE.camera.target)).clone();
      const normal = camera.position.clone().sub(centre).normalize();
      const big = textPoints(MESSAGE.lines, flock.count - MESSAGE.small, 12.5);
      const line = textPoints(MESSAGE.line, MESSAGE.small, 7);
      flock.gather(s.now, centre, normal, big, line, 1.45);
      flutter(1, 0, 2.6);
    }
    if (s.gatherAt >= 0 && s.homeAt < 0 && !s.earned && s.now > s.gatherAt + 12) {
      s.earned = true;
      followPrompt.earn("thanks");
      shareResult.set("I let the whole Codevember calendar fly away as paper butterflies, and they came back to say thank you.");
    }

    // Home: each day's face back once all its butterflies have landed, and done when the last has.
    if (s.homeAt >= 0) {
      for (let t = 0; t < tiles.length; t++) {
        if (s.released[t] < 0 || !flock.tileAtRest(t)) continue;
        tiles[t].face.visible = true;
        flock.hideTile(t);
        s.released[t] = -1;
        s.bodyBack[t] = Infinity;
      }
      if (s.now - s.homeAt > 1 && !flock.busy() && s.released.every((r) => r < 0)) {
        s.homeAt = -1;
        s.plateAt = -1;
        s.gatherAt = -1;
      }
    }

    flock.update(dt, s.now);
    air(0.08 + flock.flying(s.now) * 0.22);
  });

  return (
    <>
      <Space />
      <CalendarLights />
      <primitive object={calendar.group} />
      <primitive object={flock.mesh} />
    </>
  );
}

const day: DayDefinition = {
  ...BASE,
  settings: {
    dissolve: { type: "action", label: "Let them all go" },
    again: { type: "action", label: "Bring it back" }
  },
  prompt: { title: "Set them free", detail: "Touch a day" },
  hint: "Pass over a day, or tap it, and its face flies away as paper butterflies; when every day has flown, they come back with a message. Drag anywhere else to look around.",
  notes: "The month's calendar, cut into paper butterflies that fly away one day at a time and come back to say thank you.",
  Scene
};
export default day;
