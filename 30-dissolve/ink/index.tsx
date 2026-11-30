"use client";

import { useFrame, useThree } from "@react-three/fiber";
import { useEffect, useMemo, useRef } from "react";
import * as THREE from "three/webgpu";
import { airAmount, airTint } from "../../shared/engine/Post";
import { dismissPrompt } from "../../shared/engine/prompt";
import { useSettingAction } from "../../shared/engine/settings";
import type { DayDefinition } from "../../shared/engine/types";
import { followPrompt } from "../../shared/ui/Follow";
import { shareResult } from "../../shared/ui/Share";
import { textPoints } from "../calendar/build";
import { BASE, CalendarLights, Space, useCalendar, useFocusOnCalendar } from "../calendar/stage";
import { buildInk, MESSAGE, SUGAR, WISPS } from "./ink";
import { makeSoluble } from "./melt";
import { buildMessage } from "./message";
import { bloom, flood, useWash } from "./sound";
import { buildWater, DEEP } from "./water";

// Ink: the calendar let go like pigment in water. Click a day and the space floods with clear water, the surface rising up
// past the eye, light rippling over everything under it. Then each tile gives up its colour, its poster's ink billowing
// off it in slow curling clouds, the tile thinning and going where the colour has left it, one after another outward
// from the day clicked. The plate, frame and title melt last, like sugar. When all of it is gone the clouds turn together
// round the middle and clear, and the thanks is left written in pale glowing ink in the water.

// The whole of it runs on one clock from the click, so running the clock back brings it all back the way it went.
const FLOOD = { start: 0.2, end: 5.8, from: -5.8, to: 9 };
const CHAIN = { start: 3.4, step: 0.42, each: 6.5 };
const MELT = 6;
const REWIND = 5;
const TAP = 0.35;

const AIR_REST = new THREE.Color("#d8c8b4");
// How thick the air is before the flood: as near as this stack's rate allows to the base calendar's.
const AIR_DRY = 0.008;

const ease = (x: number) => THREE.MathUtils.smoothstep(x, 0, 1);
const clamp01 = (x: number) => Math.min(1, Math.max(0, x));

function Scene() {
  const calendar = useCalendar("ink");
  useFocusOnCalendar();
  const gl = useThree((state) => state.gl) as unknown as THREE.WebGPURenderer;
  const camera = useThree((state) => state.camera) as THREE.PerspectiveCamera;
  const soluble = useMemo(() => makeSoluble(calendar), [calendar]);
  const waterWorld = useMemo(() => buildWater(), []);
  const message = useMemo(() => buildMessage(), []);
  const ink = useMemo(() => buildInk(calendar, textPoints(MESSAGE.lines, 1400, MESSAGE.width)), [calendar]);
  useEffect(
    () => () => {
      soluble.dispose();
      waterWorld.dispose();
      message.dispose();
      ink.dispose();
    },
    [soluble, waterWorld, message, ink]
  );

  const state = useRef({
    T: 0,
    // 1 running on, -1 coming back, 0 at rest.
    dir: 0,
    starts: new Array(30).fill(1e4) as number[],
    melt: 1e4,
    swirl: 1e4,
    words: 1e4,
    bloomed: new Array(30).fill(false) as boolean[],
    fade: 1,
    rewind: 1,
    earned: false,
    press: null as null | { id: number; x: number; y: number; t: number },
    gone: new Array(30).fill(0) as number[]
  });

  // Start from a tile: the chain runs outward from it, a little slower across the rows.
  const start = (origin: number) => {
    const s = state.current;
    if (s.dir !== 0 || s.T > 0) return;
    const o = calendar.tiles[origin];
    calendar.tiles.forEach((t, i) => {
      const d = Math.hypot(t.column - o.column, (t.row - o.row) * 1.15);
      s.starts[i] = CHAIN.start + d * CHAIN.step + (i === origin ? 0 : 0.15);
      ink.u.starts.array[i] = s.starts[i];
    });
    const last = Math.max(...s.starts);
    s.melt = last + 4.5;
    s.swirl = s.melt + 3.5;
    s.words = s.swirl + 3;
    ink.u.starts.array[SUGAR] = s.melt;
    ink.u.starts.array[WISPS] = s.words;
    s.bloomed.fill(false);
    s.dir = 1;
    s.fade = 1;
    dismissPrompt();
    flood();
  };
  const bringBack = () => {
    const s = state.current;
    if (s.T <= 0) return;
    s.T = Math.min(s.T, s.words + 10);
    s.rewind = s.T / REWIND;
    s.dir = -1;
  };

  useSettingAction("dissolve", () => start(11));
  useSettingAction("again", bringBack);

  // A click on a day starts it from there; on the plate or the title, from the nearest day. A press that moves is the
  // orbit, not a click.
  const pickable = useMemo(() => {
    const owner = new Map<THREE.Object3D, number>();
    calendar.tiles.forEach((t, i) => {
      owner.set(t.body, i);
      owner.set(t.face, i);
    });
    return { owner, all: [...owner.keys(), calendar.plate, calendar.frame, calendar.title], caster: new THREE.Raycaster(), ndc: new THREE.Vector2() };
  }, [calendar]);
  useEffect(() => {
    const el = gl.domElement;
    const s = state.current;
    const down = (e: PointerEvent) => {
      if (e.pointerType === "mouse" && e.button !== 0) return;
      s.press = { id: e.pointerId, x: e.clientX, y: e.clientY, t: performance.now() };
    };
    const up = (e: PointerEvent) => {
      const p = s.press;
      if (!p || p.id !== e.pointerId) return;
      s.press = null;
      if (Math.hypot(e.clientX - p.x, e.clientY - p.y) > 8 || (performance.now() - p.t) / 1000 > TAP) return;
      const rect = el.getBoundingClientRect();
      pickable.ndc.set(((e.clientX - rect.left) / rect.width) * 2 - 1, -((e.clientY - rect.top) / rect.height) * 2 + 1);
      pickable.caster.setFromCamera(pickable.ndc, camera);
      const hit = pickable.caster.intersectObjects(pickable.all, false).find((h) => h.object.visible);
      if (!hit) return;
      let index = pickable.owner.get(hit.object);
      if (index === undefined) {
        let best = Infinity;
        calendar.tiles.forEach((t, i) => {
          const d = t.centre.distanceToSquared(hit.point);
          if (d < best) {
            best = d;
            index = i;
          }
        });
      }
      if (index !== undefined) start(index);
    };
    el.addEventListener("pointerdown", down, true);
    window.addEventListener("pointerup", up);
    return () => {
      el.removeEventListener("pointerdown", down, true);
      window.removeEventListener("pointerup", up);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [gl, camera, pickable]);

  useEffect(() => {
    if (process.env.NODE_ENV === "production") return;
    Object.assign(globalThis, { __ink: { start, again: bringBack, state: state.current, ink, camera } });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(
    () => () => {
      airTint.value.copy(AIR_REST);
      airAmount.value = 1;
    },
    []
  );

  const wash = useWash();
  const scratch = useMemo(() => ({ tint: new THREE.Color(), right: new THREE.Vector3(), up: new THREE.Vector3() }), []);

  useFrame((_, raw) => {
    const s = state.current;
    const dt = Number.isFinite(raw) && raw > 0 ? Math.min(raw, 1 / 10) : 0;
    let step = 0;
    if (s.dir === 1) step = dt;
    else if (s.dir === -1) {
      step = -dt * s.rewind;
      if (s.T + step <= 0) {
        step = -s.T;
        s.dir = 0;
      }
    }
    s.T += step;
    const T = s.T;

    // The water: up from under the plate to over the eye.
    const level = T > 0 ? THREE.MathUtils.lerp(FLOOD.from, FLOOD.to, ease((T - FLOOD.start) / (FLOOD.end - FLOOD.start))) : -6;
    const under = waterWorld.update(level, camera.position);
    airAmount.value = THREE.MathUtils.lerp(AIR_DRY, 1, under);
    airTint.value.copy(scratch.tint.copy(AIR_REST).lerp(DEEP, under));
    wash(under * 0.5);

    // The tiles, then the sugar.
    for (let i = 0; i < 30; i++) {
      s.gone[i] = clamp01((T - s.starts[i]) / CHAIN.each);
      if (s.dir === 1 && !s.bloomed[i] && T > s.starts[i]) {
        s.bloomed[i] = true;
        bloom(0.8 + Math.random() * 0.3, calendar.tiles[i].centre.x / 6);
      }
    }
    soluble.apply(s.gone, clamp01((T - s.melt) / MELT));

    // The ink: at rest when nothing has happened, let go as each tile starts, gathered and cleared at the end, put away
    // quickly when it all comes back.
    s.fade += ((s.dir === -1 ? 0 : 1) - s.fade) * (1 - Math.exp(-dt * 3));
    const u = ink.u;
    u.now.value = T;
    u.dt.value = Math.abs(step);
    u.swirl.value = ease((T - s.swirl) / 4);
    u.clear.value = ease((T - s.swirl - 1.5) / 8);
    u.melt.value = clamp01((T - s.melt) / MELT);
    const words = ease((T - s.words) / 7);
    u.message.value = words;
    u.fade.value = s.fade;
    u.eye.value.copy(camera.position);
    camera.matrixWorld.extractBasis(scratch.right, scratch.up, new THREE.Vector3());
    u.camRight.value.copy(scratch.right);
    u.camUp.value.copy(scratch.up);
    ink.mesh.visible = T > 0;
    if (T > 0) gl.compute(ink.update);
    message.update(words);

    // The moment: the thanks written.
    if (!s.earned && words > 0.6) {
      s.earned = true;
      followPrompt.earn("thanks");
      shareResult.set("I let the whole Codevember calendar go like ink in water.");
    }
  });

  return (
    <>
      <Space />
      <CalendarLights />
      <primitive object={calendar.group} />
      <primitive object={waterWorld.group} />
      <primitive object={ink.mesh} />
      <primitive object={message.mesh} />
    </>
  );
}

const day: DayDefinition = {
  ...BASE,
  // The air the lens sees through, thin as the base's until the water comes, then the water's blue-grey falling off with
  // depth.
  passes: { ...BASE.passes, depthOfField: { ...BASE.passes!.depthOfField!, air: 1, airRate: 0.05 } },
  settings: {
    dissolve: { type: "action", label: "Dissolve it all" },
    again: { type: "action", label: "Bring it back" }
  },
  prompt: { title: "Let it go", detail: "Click a day" },
  hint: "Click a day and the calendar floods with water; each tile's colour bleeds away like ink, one after another, until only the thanks is left. Bring it back from the settings.",
  notes: "The Codevember calendar let go like pigment in water, ending on a thank-you written in ink.",
  Scene
};

export default day;
