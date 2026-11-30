"use client";

import { useFrame, useThree } from "@react-three/fiber";
import { useEffect, useMemo, useRef } from "react";
import * as THREE from "three/webgpu";
import { useGrabbable } from "../../shared/engine/controls";
import { useDispose } from "../../shared/engine/dispose";
import { dismissPrompt } from "../../shared/engine/prompt";
import { useSettingAction } from "../../shared/engine/settings";
import { StudioEnvironment } from "../../shared/engine/studio";
import type { DayDefinition } from "../../shared/engine/types";
import { followPrompt } from "../../shared/ui/Follow";
import { shareResult } from "../../shared/ui/Share";
import { textPoints, PLATE, TILE, type Calendar } from "../calendar/build";
import { BASE, Space, useCalendar, useFocusOnCalendar } from "../calendar/stage";
import { buildBurn, curledFace, FIRES, NOISE_MOST, setAlight, SPEED, type Burn } from "./burn";
import { buildMessage, buildSmoke, buildSparks, MESSAGE, MESSAGE_LINES } from "./fire";
import { useFire, whoosh } from "./sound";

// Ember: the calendar burns. Click it and a fire takes hold there, its ragged front running out across tiles, posters,
// plate, frame and title, each charring black ahead of a white-hot line and then gone, sparks, ash and smoke going up
// from the edge and the fire's own flickering light on what is left. When all of it has burned, the thanks is left in
// the dark, written in embers. Units as the calendar's: a tile is 1 across, its face toward +z.

// The fire, and the calendar set burning by it, made once for each calendar (React may run a memo twice).
const lit = new WeakMap<Calendar, { burn: Burn; curled: THREE.BufferGeometry }>();
function alight(calendar: Calendar) {
  let made = lit.get(calendar);
  if (!made) {
    made = { burn: buildBurn(), curled: curledFace() };
    setAlight(calendar, made.burn, made.curled);
    lit.set(calendar, made);
  }
  return made;
}

type Rect = { x0: number; x1: number; y0: number; y1: number };
const inside = (rects: Rect[], x: number, y: number) => rects.some((r) => x > r.x0 && x < r.x1 && y > r.y0 && y < r.y1);

function Scene() {
  const calendar = useCalendar("ember");
  useFocusOnCalendar();
  const scene = useThree((state) => state.scene);
  const { burn, curled } = useMemo(() => alight(calendar), [calendar]);
  const sparks = useMemo(() => buildSparks(burn), [burn]);
  const smoke = useMemo(() => buildSmoke(burn), [burn]);
  const message = useMemo(() => buildMessage(burn), [burn]);
  useDispose(sparks.geometry, sparks.material, smoke.geometry, smoke.material, message.geometry, message.material, message.words);
  useEffect(() => () => curled.dispose(), [curled]);

  // What burns, as rectangles on the plane: the plate in its frame, the title, the line under it.
  const { rects, grid, letters } = useMemo(() => {
    const t = calendar.title;
    t.geometry.computeBoundingBox();
    const box = t.geometry.boundingBox!;
    const s = calendar.subtitle.position;
    const rects: Rect[] = [
      { x0: -PLATE.w / 2 - 0.18, x1: PLATE.w / 2 + 0.18, y0: -PLATE.h / 2 - 0.18, y1: PLATE.h / 2 + 0.18 },
      { x0: t.position.x + box.min.x, x1: t.position.x + box.max.x, y0: t.position.y + box.min.y, y1: t.position.y + box.max.y },
      { x0: s.x - 3.2, x1: s.x + 3.2, y0: s.y - 0.25, y1: s.y + 0.25 }
    ];
    // Points over all of it, for knowing when it has all gone.
    const grid: number[] = [];
    for (const r of rects) for (let x = r.x0; x <= r.x1; x += 0.4) for (let y = r.y0; y <= r.y1; y += 0.4) grid.push(x, y);
    const letters = textPoints(MESSAGE_LINES, 800, MESSAGE.w);
    return { rects, grid, letters };
  }, [calendar]);

  // The light: the calendar's own key, fill and studio, dimmed as it burns away; and the fire's, two warm points that
  // follow the front.
  const lights = useMemo(() => {
    const key = new THREE.DirectionalLight("#fff4e6", 2.4);
    key.position.set(-6, 8, 10);
    key.castShadow = true;
    key.shadow.mapSize.setScalar(2048);
    const c = key.shadow.camera as THREE.OrthographicCamera;
    c.left = -8;
    c.right = 8;
    c.top = 7;
    c.bottom = -7;
    c.near = 1;
    c.far = 40;
    key.shadow.bias = -0.0004;
    key.shadow.normalBias = 0.02;
    key.shadow.radius = 4;
    const sky = new THREE.HemisphereLight("#d8dcef", "#3a3530", 0.5);
    const flames = [0, 1].map(() => {
      const light = new THREE.PointLight("#ff7a2a", 0, 0, 2);
      light.position.set(0, 0, 1);
      return light;
    });
    return { key, sky, flames };
  }, []);

  const state = useRef({
    time: 0,
    lastLit: new THREE.Vector2(1e5, 1e5),
    level: 0,
    gone: 0,
    done: false,
    check: 0,
    carry: { sparks: 0, flakes: 0, smoke: 0, letters: 0 },
    centre: new THREE.Vector2(),
    roam: new THREE.Vector2(),
    roamTo: new THREE.Vector2(),
    roamAt: 0,
    front: [] as number[]
  });
  const fire = useFire();

  const ignite = (x: number, y: number) => {
    const s = state.current;
    const slot = burn.list.findIndex((f) => !f.lit);
    if (slot < 0 || s.done) return;
    burn.list[slot] = { x, y, start: s.time, lit: true };
    burn.fires[slot].value.set(x, y, s.time, 1);
    s.lastLit.set(x, y);
    dismissPrompt();
    whoosh(x / 7);
    for (let k = 0; k < 40; k++) sparks.emit(x + (Math.random() - 0.5) * 0.2, y + (Math.random() - 0.5) * 0.2, TILE.d + 0.05, k % 4 === 0, 1.4);
  };

  const reset = () => {
    const s = state.current;
    burn.list.forEach((f, i) => {
      f.lit = false;
      burn.fires[i].value.set(0, 0, 0, 0);
    });
    s.done = false;
    s.gone = 0;
    s.level = 0;
    s.lastLit.set(1e5, 1e5);
    calendar.group.visible = true;
    sparks.clear();
    smoke.clear();
  };

  useSettingAction("dissolve", () => ignite(-PLATE.w / 2 + 0.25, -PLATE.h / 2 + 0.25));
  useSettingAction("again", reset);

  // A press anywhere on what is left lights it there; dragging on lays a trail of fires.
  const plane = useMemo(() => new THREE.Plane(new THREE.Vector3(0, 0, 1), -TILE.d), []);
  const hit = useMemo(() => new THREE.Vector3(), []);
  useGrabbable({
    pick: (ray) => {
      if (state.current.done || !ray.intersectPlane(plane, hit) || !inside(rects, hit.x, hit.y)) return null;
      return { distance: ray.origin.distanceTo(hit), point: hit.clone() };
    },
    grab: (point) => ignite(point.x, point.y),
    drag: (point) => {
      if (state.current.lastLit.distanceTo(new THREE.Vector2(point.x, point.y)) > 1.6 && inside(rects, point.x, point.y)) ignite(point.x, point.y);
    },
    release: () => {}
  });

  // How far the furthest-run fire is past a point, leaving the noise aside.
  const past = (x: number, y: number, skip = -1) => {
    let best = -1e4;
    const t = state.current.time;
    burn.list.forEach((f, i) => {
      if (f.lit && i !== skip) best = Math.max(best, Math.max(0, t - f.start) * SPEED - Math.hypot(x - f.x, y - f.y));
    });
    return best;
  };

  useEffect(() => {
    if (process.env.NODE_ENV === "production") return;
    Object.assign(globalThis, { __ember: { ignite, reset, skip: (seconds: number) => (state.current.time += seconds), state: state.current, burn } });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useFrame((_, raw) => {
    const s = state.current;
    const dt = Number.isFinite(raw) && raw > 0 ? Math.min(raw, 1 / 20) : 0;
    s.time += dt;
    burn.clock.value = s.time;
    const t = s.time;
    const burning = burn.list.some((f) => f.lit);

    // The front, found by trying points round each fire's circle and keeping those still on something not yet burned by
    // another; how long it is overall says how much is alight.
    const front = s.front;
    front.length = 0;
    let length = 0;
    if (burning && !s.done) {
      burn.list.forEach((f, i) => {
        if (!f.lit) return;
        const r = Math.max(0, t - f.start) * SPEED;
        let kept = 0;
        const tries = 16;
        for (let k = 0; k < tries; k++) {
          const a = Math.random() * Math.PI * 2;
          const rr = r + (Math.random() - 0.6) * 1.3 * Math.min(1, r / 1.2);
          const x = f.x + Math.cos(a) * rr;
          const y = f.y + Math.sin(a) * rr;
          if (!inside(rects, x, y) || past(x, y, i) > -0.2) continue;
          kept++;
          front.push(x, y);
        }
        length += (kept / tries) * Math.PI * 2 * Math.max(r, 0.3);
      });
    }
    const level = Math.min(1, length / 14);
    s.level += (level - s.level) * (1 - Math.exp(-dt * 3));

    // Sparks, flakes and smoke off the front, as many as it is long.
    const spots = front.length / 2;
    const throwOff = (key: "sparks" | "flakes" | "smoke", rate: number, make: (x: number, y: number) => void) => {
      s.carry[key] += rate * dt;
      while (s.carry[key] >= 1) {
        s.carry[key] -= 1;
        if (!spots) continue;
        const k = Math.floor(Math.random() * spots) * 2;
        make(front[k], front[k + 1]);
      }
    };
    throwOff("sparks", 320 * s.level, (x, y) => sparks.emit(x, y, 0.05 + Math.random() * TILE.d, false));
    throwOff("flakes", 110 * s.level, (x, y) => sparks.emit(x, y, 0.05 + Math.random() * TILE.d, true));
    throwOff("smoke", 12 * s.level, (x, y) => smoke.emit(x, y, 0.2, Math.min(1, s.level * 1.5)));
    // The message, once uncovered, lets go of the odd spark and flake as it cools.
    s.carry.letters += dt * (burning ? 9 : 0);
    while (s.carry.letters >= 1) {
      s.carry.letters -= 1;
      const k = Math.floor(Math.random() * (letters.length / 2)) * 2;
      const x = letters[k];
      const y = letters[k + 1] + MESSAGE.y;
      if (past(x, y) > 0.6) sparks.emit(x, y, MESSAGE.z, Math.random() < 0.5, 0.35);
    }
    sparks.update(dt, t);
    smoke.update(dt, t);

    // The fire's light: one on the middle of the front, one wandering along it, flickering.
    if (spots) {
      let cx = 0;
      let cy = 0;
      for (let k = 0; k < front.length; k += 2) {
        cx += front[k];
        cy += front[k + 1];
      }
      s.centre.lerp(new THREE.Vector2(cx / spots, cy / spots), 1 - Math.exp(-dt * 2));
      if (t > s.roamAt) {
        const k = Math.floor(Math.random() * spots) * 2;
        s.roamTo.set(front[k], front[k + 1]);
        s.roamAt = t + 0.4 + Math.random() * 0.5;
      }
      s.roam.lerp(s.roamTo, 1 - Math.exp(-dt * 3));
    }
    const flicker = (p: number) => 0.75 + 0.15 * Math.sin(t * 13 + p) + 0.1 * Math.sin(t * 29 + p * 2) + 0.08 * Math.sin(t * 5.3 + p * 3);
    lights.flames[0].position.set(s.centre.x, s.centre.y, 1.1);
    lights.flames[0].intensity = 26 * s.level * flicker(0);
    lights.flames[1].position.set(s.roam.x, s.roam.y, 0.8);
    lights.flames[1].intensity = 14 * s.level * flicker(4);

    // Now and then, how much has gone, to dim the room as it goes and to know when it is over.
    if (burning && !s.done && t > s.check) {
      s.check = t + 0.25;
      let gone = 0;
      let all = true;
      for (let k = 0; k < grid.length; k += 2) {
        const v = past(grid[k], grid[k + 1]);
        if (v > 0) gone++;
        if (v < NOISE_MOST + 0.4) all = false;
      }
      s.gone = gone / (grid.length / 2);
      if (all) {
        s.done = true;
        calendar.group.visible = false;
        followPrompt.earn("burned");
        shareResult.set("I burned the whole Codevember calendar down on its last day, and found a thank-you in the embers.");
      }
    }
    const dim = s.done ? 1 : s.gone;
    lights.key.intensity = 2.4 * (1 - 0.8 * dim);
    lights.sky.intensity = 0.5 * (1 - 0.8 * dim);
    scene.environmentIntensity = 0.7 * (1 - 0.75 * dim);

    // The roar with the blaze, a little crackle left in the embers.
    fire(burning ? Math.max(s.level, s.done ? 0.04 : 0) : 0, dt, (s.centre.x / 6) * (spots ? 1 : 0));
  });

  return (
    <>
      <Space />
      <StudioEnvironment
        ambient="#3a3a44"
        intensity={0.7}
        boxes={[
          { position: [-6, 6, 8], scale: [6, 4, 1], color: "#fff1dd", intensity: 2.2 },
          { position: [6, 2, 8], scale: [4, 6, 1], color: "#dfe6f5", intensity: 1 },
          { position: [0, 10, 2], scale: [14, 1, 6], color: "#ffffff", intensity: 0.8 }
        ]}
      />
      <primitive object={lights.key} />
      <primitive object={lights.key.target} />
      <primitive object={lights.sky} />
      <primitive object={lights.flames[0]} />
      <primitive object={lights.flames[1]} />
      <primitive object={calendar.group} />
      <primitive object={message.mesh} />
      <primitive object={smoke.mesh} />
      <primitive object={sparks.mesh} />
    </>
  );
}

const day: DayDefinition = {
  ...BASE,
  look: { ...BASE.look, bloom: 0.45, bloomThreshold: 0.8 },
  settings: {
    dissolve: { type: "action", label: "Set it alight" },
    again: { type: "action", label: "Bring it back" }
  },
  prompt: { title: "Light it up", detail: "Click the calendar", high: true },
  hint: "Click anywhere on the calendar to start a fire there, or drag to lay a trail of them; it burns until nothing is left. Drag off it to look around.",
  hintControls: "",
  notes: "The Codevember calendar, burning on the last day of the month. Set it alight and watch it all go.",
  overview: [
    {
      title: "The fire",
      points: [
        `Up to ${FIRES} fires, each a circle growing from where it was lit; fractal noise fixed in place makes the front ragged.`,
        "Every surface reads the same field: it toasts, chars, glows white hot at the line and is cut away, faces first.",
        "Sparks, ash and smoke rise from points found along the front; two warm lights follow it."
      ]
    }
  ],
  Scene
};

export default day;
