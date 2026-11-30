"use client";

import { useFrame, useThree } from "@react-three/fiber";
import { useEffect, useMemo, useRef } from "react";
import * as THREE from "three/webgpu";
import { useGrabbable } from "../../shared/engine/controls";
import { useDispose } from "../../shared/engine/dispose";
import { focusBlur, focusDistance } from "../../shared/engine/Post";
import { dismissPrompt } from "../../shared/engine/prompt";
import { useSettingAction } from "../../shared/engine/settings";
import type { DayDefinition } from "../../shared/engine/types";
import { followPrompt } from "../../shared/ui/Follow";
import { shareResult } from "../../shared/ui/Share";
import { PLATE } from "../calendar/build";
import { BASE, CalendarLights, Space, useCalendar } from "../calendar/stage";
import { clock, HEADING_PIECE, heading, makeMaterials, makePieces, NEVER, PLATE_PIECE, pieceEnds, rebuilding, setPiece, TILES, touch, type Piece } from "./field";
import { createGrains } from "./grains";
import { chime, crumbleSound, useHiss } from "./sound";

// Dust: the calendar turned to sand. Drag across it and every tile the pointer sweeps crumbles from that point, its edge
// eating outward with a thin bright rim, the grains coming free in the poster's own colours and carried off on a slow,
// swirling wind; once the tiles are gone the plate and its frame follow, and the title. When it has all gone the drifting
// dust gathers, a grain at a time, into a thank-you. Bring it back and every grain flies home and the calendar is laid
// down again. Units as the calendar's: a tile is 1 across, its face toward +z.

// The plane the sweep is read on: the tiles' faces.
const FACE_Z = 0.3;
// How near the pointer's path must come to a tile to set it going.
const BRUSH = 0.1;
const GUST = new THREE.Vector3(1.1, 0.45, 0.8);

function Scene() {
  const calendar = useCalendar("dust");
  const camera = useThree((state) => state.camera);
  const gl = useThree((state) => state.gl) as unknown as THREE.WebGPURenderer;

  const parts = useMemo(() => {
    const pieces = makePieces(calendar);
    const skin = makeMaterials(calendar, pieces);
    const grains = createGrains(calendar, pieces);
    return { pieces, skin, grains, box: heading(calendar) };
  }, [calendar]);
  const { pieces, skin, grains, box } = parts;
  useDispose(grains, ...skin.materials);
  useEffect(() => {
    skin.wear(true);
    return () => skin.wear(false);
  }, [skin]);

  const state = useRef({
    time: 0,
    sweeping: false,
    last: null as THREE.Vector2 | null,
    lastOrigin: new THREE.Vector2(),
    velocity: new THREE.Vector3(),
    speed: 0,
    // Once everything is gone: when the gathering began, and whether the chime has sounded.
    gatherFrom: -1,
    chimed: false,
    earned: false,
    rebuildEnds: -1,
    gustBoost: 0,
    blur: 3
  });

  const started = (piece: Piece) => piece.start < NEVER * 0.5;
  const tilesStarted = () => pieces.slice(0, TILES).filter(started).length;

  const ignite = (piece: Piece, origin: THREE.Vector2, at: number, loud = true) => {
    if (started(piece)) return;
    setPiece(piece, at, origin);
    state.current.lastOrigin.copy(origin);
    if (loud) crumbleSound(piece.index >= TILES ? 1 : 0.7, THREE.MathUtils.clamp(origin.x / 7, -1, 1));
  };

  // Everything the pointer's path from a to b came near, set going from where it was touched.
  const sweep = (a: THREE.Vector2, b: THREE.Vector2) => {
    const s = state.current;
    const at = new THREE.Vector2();
    let any = false;
    for (let i = 0; i < TILES; i++) {
      const piece = pieces[i];
      if (!started(piece) && touch(a, b, piece, at) < BRUSH) {
        ignite(piece, at, s.time);
        any = true;
      }
    }
    // The plate only once most tiles have gone, and only where none still stands over it.
    const plate = pieces[PLATE_PIECE];
    if (!started(plate) && tilesStarted() >= 20 && touch(a, b, plate, at) === 0) {
      const covered = pieces.slice(0, TILES).some((t) => !started(t) && Math.abs(at.x - t.centre.x) < t.half.x && Math.abs(at.y - t.centre.y) < t.half.y);
      if (!covered) ignite(plate, at, s.time);
    }
    const head = pieces[HEADING_PIECE];
    if (!started(head) && touch(a, b, head, at) < BRUSH) ignite(head, at, s.time);
    if (any) dismissPrompt();
  };

  // Where the line from the eye through a point meets the tiles' faces.
  const onFace = (point: THREE.Vector3) => {
    const dir = point.clone().sub(camera.position);
    const t = (FACE_Z - camera.position.z) / (Math.abs(dir.z) > 1e-6 ? dir.z : -1e-6);
    return camera.position.clone().addScaledVector(dir, t);
  };

  useGrabbable({
    pick: (ray) => {
      if (rebuilding.value > 0.5 || Math.abs(ray.direction.z) < 1e-4) return null;
      const t = (FACE_Z - ray.origin.z) / ray.direction.z;
      if (t <= 0) return null;
      const point = ray.origin.clone().addScaledVector(ray.direction, t);
      const onPlate = Math.abs(point.x) < PLATE.w / 2 + 0.25 && Math.abs(point.y) < PLATE.h / 2 + 0.25;
      const onHeading = point.x > box.min.x - 0.2 && point.x < box.max.x + 0.2 && point.y > box.min.y - 0.2 && point.y < box.max.y + 0.2;
      return onPlate || onHeading ? { distance: t, point } : null;
    },
    grab: (point) => {
      const s = state.current;
      const p = onFace(point);
      s.sweeping = true;
      s.last = new THREE.Vector2(p.x, p.y);
      s.velocity.set(0, 0, 0);
      sweep(s.last, s.last);
      grains.u.pointer.value.copy(p);
    },
    drag: (point) => {
      const s = state.current;
      if (!s.last) return;
      const p = onFace(point);
      const now = new THREE.Vector2(p.x, p.y);
      sweep(s.last, now);
      s.velocity.lerp(new THREE.Vector3(now.x - s.last.x, now.y - s.last.y, 0).multiplyScalar(60), 0.35);
      s.last = now;
      grains.u.pointer.value.copy(p);
    },
    release: () => {
      const s = state.current;
      s.sweeping = false;
      s.last = null;
    }
  });

  // Every piece still standing set going in a wave from the left, as if a gust came across the table.
  const dissolveAll = () => {
    const s = state.current;
    if (rebuilding.value > 0.5) return;
    dismissPrompt();
    let r = 1;
    const random = () => ((r = (r * 16807) % 2147483647) - 1) / 2147483646;
    calendar.tiles.forEach((tile, i) => {
      const at = s.time + tile.column * 0.22 + tile.row * 0.07 + random() * 0.15;
      ignite(pieces[i], new THREE.Vector2(tile.centre.x - 0.5, tile.centre.y + (random() - 0.5) * 0.8), at, false);
    });
    ignite(pieces[HEADING_PIECE], new THREE.Vector2(box.min.x, (box.min.y + box.max.y) / 2), s.time + 0.5, false);
    ignite(pieces[PLATE_PIECE], new THREE.Vector2(-PLATE.w / 2 - 0.2, 0), s.time + 2.2, false);
    crumbleSound(1, -0.6);
    s.gustBoost = 1;
  };

  // Every grain flown home and the calendar laid down again from wherever each piece broke: the plate first, then the
  // heading, then the tiles.
  const again = () => {
    const s = state.current;
    if (rebuilding.value > 0.5 || !pieces.some(started)) return;
    let r = 7;
    const random = () => ((r = (r * 16807) % 2147483647) - 1) / 2147483646;
    let ends = s.time;
    for (const piece of pieces) {
      if (!started(piece)) {
        setPiece(piece, -NEVER);
        continue;
      }
      const delay = piece.index === PLATE_PIECE ? 0.8 : piece.index === HEADING_PIECE ? 1.2 : 1.6 + random() * 1.2;
      setPiece(piece, s.time + delay);
      ends = Math.max(ends, pieceEnds(piece));
    }
    rebuilding.value = 1;
    grains.u.rebuildStart.value = s.time;
    s.rebuildEnds = ends + 0.3;
  };

  useSettingAction("dissolve", dissolveAll);
  useSettingAction("again", again);

  const hiss = useHiss();

  useEffect(() => {
    if (process.env.NODE_ENV === "production") return;
    Object.assign(globalThis, {
      __dust: {
        // A sweep along points in the calendar's frame, as if dragged there.
        sweep: (points: number[][]) => {
          for (let k = 1; k < points.length; k++) sweep(new THREE.Vector2(points[k - 1][0], points[k - 1][1]), new THREE.Vector2(points[k][0], points[k][1]));
        },
        all: dissolveAll,
        again,
        state: state.current,
        pieces,
        grains
      }
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pieces, grains]);

  useEffect(
    () => () => {
      clock.value = 0;
      rebuilding.value = 0;
      focusBlur.value = 1;
    },
    []
  );

  const m = new THREE.Matrix4();
  useFrame((_, raw) => {
    const s = state.current;
    const dt = Number.isFinite(raw) && raw > 0 ? Math.min(raw, 1 / 20) : 0;
    s.time += dt;
    clock.value = s.time;
    grains.bake(gl);

    // Once every tile has gone the plate follows from where the last one broke, and then the heading.
    const plate = pieces[PLATE_PIECE];
    const head = pieces[HEADING_PIECE];
    if (rebuilding.value < 0.5) {
      if (!started(plate) && tilesStarted() === TILES) ignite(plate, s.lastOrigin.clone().clampScalar(-PLATE.w / 2, PLATE.w / 2), s.time + 0.5);
      if (started(plate) && !started(head) && s.time > plate.start + 1.2) ignite(head, new THREE.Vector2(THREE.MathUtils.clamp(plate.origin.x, box.min.x, box.max.x), box.min.y), s.time);
      // All gone: a breath, then the dust gathers into the message.
      const gone = pieces.every((p) => started(p) && s.time > pieceEnds(p));
      if (gone && s.gatherFrom < 0) s.gatherFrom = s.time + 1.5;
    } else if (s.time > s.rebuildEnds) {
      // Laid down again: every piece back to untouched, the dust all home.
      rebuilding.value = 0;
      for (const piece of pieces) setPiece(piece, NEVER);
      s.gatherFrom = -1;
      s.chimed = false;
    }
    const gather = s.gatherFrom < 0 ? 0 : THREE.MathUtils.clamp((s.time - s.gatherFrom) / 8, 0, 1);
    grains.u.gather.value = gather;
    grains.u.glint.value = 0.6 + gather * 1.4;
    if (gather > 0.8 && !s.chimed) {
      s.chimed = true;
      chime();
      if (!s.earned) {
        s.earned = true;
        followPrompt.earn("message");
        shareResult.set("I swept the whole Codevember calendar away into sand in Dissolve, and it said thank you.");
      }
    }

    // The wind: its gust stronger for a while after everything is blown at once.
    s.gustBoost = Math.max(0, s.gustBoost - dt / 6);
    grains.u.gust.value.copy(GUST).add(new THREE.Vector3(1.6, 0.1, 0.3).multiplyScalar(s.gustBoost));
    s.speed += (s.velocity.length() - s.speed) * (1 - Math.exp(-dt * 8));
    if (!s.sweeping) s.velocity.multiplyScalar(Math.exp(-dt * 6));
    grains.u.pointerVel.value.copy(s.velocity);
    grains.u.stirring.value = s.sweeping ? 1 : 0;
    grains.u.eye.value.copy(camera.position);
    grains.u.dt.value = dt;
    m.copy(camera.matrixWorld);
    grains.u.camRight.value.setFromMatrixColumn(m, 0);
    grains.u.camUp.value.setFromMatrixColumn(m, 1);
    grains.sync();
    gl.compute(grains.update);

    // The hiss: the more is crumbling at once the louder, a little for the hand moving through the dust, and a long
    // pour while it all comes home.
    let crumbling = 0;
    for (const piece of pieces) if (s.time > piece.start && s.time < pieceEnds(piece)) crumbling += piece.index >= TILES ? 3 : 1;
    hiss(Math.min(0.6, crumbling * 0.09) + (s.sweeping ? Math.min(0.15, s.speed * 0.02) : 0) + rebuilding.value * 0.3);

    // The lens on the calendar, opening a little once there is dust in the air for it to blur.
    const d = camera.position.length();
    focusDistance.value += (d - focusDistance.value) * (1 - Math.exp(-dt * 4));
    s.blur += ((pieces.some(started) ? 4.5 : 3) - s.blur) * (1 - Math.exp(-dt * 1.5));
    focusBlur.value = s.blur;
  });

  return (
    <>
      <Space />
      <CalendarLights />
      <primitive object={calendar.group} />
      <primitive object={grains.mesh} />
    </>
  );
}

const day: DayDefinition = {
  ...BASE,
  // Edges smoothed within each frame: the grains are positioned by the compute pass, so they leave no motion for a
  // temporal filter to follow and would smear.
  passes: { ...BASE.passes, temporal: false },
  settings: {
    dissolve: { type: "action", label: "Dissolve it all" },
    again: { type: "action", label: "Bring it back" }
  },
  prompt: { title: "Sweep it away", detail: "Drag across the calendar" },
  hint: "Drag across the calendar and each tile you sweep crumbles into sand in its own poster's colours, carried off on the wind; when it has all gone, the dust has something to say. Drag through the dust to stir it.",
  notes: "The whole month's calendar, swept away into sand that gathers into a thank-you.",
  overview: [
    {
      title: "Crumbling",
      points: [
        "Each tile, the plate and the title break from where they were touched, a ragged front of noise eating outward with a thin bright rim.",
        "The same sum frees each grain, so the sand leaves exactly as the surface it sat in goes; run backward, it lays the calendar down again."
      ]
    },
    {
      title: "Sand",
      points: [
        "Over 160,000 grains moved by one compute pass a frame and drawn in one call, each the colour of the spot it came from.",
        "The posters are baked once into an atlas for the grains to read; a swirling curl-noise wind carries them, and the lens blurs the near and far ones.",
        "Once everything has gone, every grain is given a place in the message and drawn into it on a damped spring, a few at a time."
      ]
    }
  ],
  Scene
};

export default day;
