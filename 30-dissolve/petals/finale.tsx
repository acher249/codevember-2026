"use client";

import { useThree } from "@react-three/fiber";
import { useEffect, useMemo, useRef } from "react";
import * as THREE from "three/webgpu";
import type { CalendarBuilt } from "../../shared/hub/spaces/calendar";
import { finaleHook } from "../../shared/hub/spaces/calendar";
import { finaleActions } from "../../shared/hub/hub/state";
import { unfold } from "../../shared/hub/spaces/kit";
import { loadFonts, textPoints } from "../calendar/build";
import { FLAKES, bakeFaces, buildFlock, sampleFront } from "./butterflies";
import { CRACK, CRUMBLED, buildCrumbs } from "./crumbs";
import { flutter, useAir } from "./sound";

// Fly away, on the hub's own calendar. Let go (or touched), a day's face comes apart along crooked cuts into two dozen paper
// butterflies, each a scrap of that day's face with a pale back, that fold, beat and spiral up and away on a warm breeze;
// the tile under it cracks and crumbles once its face has flown, and the flock leaving startles its neighbours, so the
// month goes from where it was first touched outward. When every day has gone the title, the badges, the slab and its frame
// peel away as pale flakes, left to right, and then the whole flock comes back round as one murmuration and settles on the
// air into a thank-you, the letters made of the butterflies themselves, blushing in the month's colours, wings slowly
// opening and closing. Bring it back flies every one home and puts the calendar back together under them.

// How long after the last day the slab starts to peel, and how long it takes, left to right; then the message.
const PLATE_AFTER = 1.4;
const PLATE_SPAN = 4;
const GATHER_AFTER = 0.6;
// The message, in the calendar's frame: how wide its lines are, and how many of the flock make the smaller line.
const MESSAGE = {
  width: 8.8,
  small: 560,
  lines: [
    { text: "Thanks so much", size: 0.31 },
    { text: "for following along", size: 0.31 }
  ],
  line: [{ text: "30 days, 30 worlds. See you next November.", size: 0.155, weight: 600, family: "body" as const }],
  below: 1.05
};
// Pale paper, from what each flake is cut from.
const PAPER = new THREE.Color("#f6f1e8");
const SOURCES = { slab: ["#f2ece2", "#d8cdbb"], frame: ["#c2a77f"], title: ["#f2efe9"], badges: ["#ece8f6"] };

export default function Petals({ built }: { built: CalendarBuilt }) {
  const camera = useThree((state) => state.camera);
  const gl = useThree((state) => state.gl) as unknown as THREE.WebGPURenderer;
  // The bed's level setter, made afresh each render, held so the finale is set up only once.
  const air = useRef(useAir());

  const parts = useMemo(() => {
    const atlas = bakeFaces(built.tiles);
    const flock = buildFlock(built.tiles, atlas.texture);
    const crumbs = buildCrumbs(built.tiles);
    return { atlas, flock, crumbs };
  }, [built]);

  useEffect(() => {
    const { atlas, flock, crumbs } = parts;
    const { tiles, group, place } = built;
    group.add(flock.mesh, crumbs.mesh);
    // Not drawn (nor their shaders made) until the month is let go: until then the calendar is exactly the hub's.
    flock.mesh.visible = crumbs.mesh.visible = false;
    const n = tiles.length;
    const s = {
      now: 0,
      // How fast its time runs (for looking at it in a slow test browser).
      rate: 1,
      baked: false,
      released: new Float64Array(n).fill(-1),
      pendingAt: new Float64Array(n).fill(Infinity),
      pendingFrom: tiles.map(() => new THREE.Vector2(0.5, 0.5)),
      // Each tile's clock since its face flew, for its body to crumble by (and run back to put it together).
      clock: new Float32Array(n),
      bodyBack: new Float64Array(n).fill(Infinity),
      lastRelease: 0,
      plateAt: -1,
      flakesOut: false,
      plate: 0,
      hidHeader: false,
      plateFrom: 0,
      gatherAt: -1,
      homeAt: -1,
      big: null as Float32Array | null,
      small: null as Float32Array | null
    };
    const shown = { header: place.header.visible, next: place.next.visible };
    // Whatever else stands on the month (in place, the page's buttons and the countdown), found as the slab goes.
    const extras: THREE.Object3D[] = [];
    
    // The letters, ready for when they are wanted.
    let alive = true;
    void loadFonts().then(() => {
      if (!alive) return;
      s.big = textPoints(MESSAGE.lines, flock.count - MESSAGE.small, MESSAGE.width);
      s.small = textPoints(MESSAGE.line, MESSAGE.small, MESSAGE.width);
    });

    // A day set free: its face goes up as butterflies, nearest where it was touched first, and startles its neighbours,
    // which follow from the side nearest it a moment later.
    const free = (t: number) => {
      if (s.released[t] >= 0 || s.homeAt >= 0) return;
      if (!s.baked) {
        // The faces as they look now, for the butterflies to be printed with, and the roosts found from the slab.
        atlas.bake(gl);
        s.baked = true;
        flock.mesh.visible = crumbs.mesh.visible = true;
        flock.centre.set(place.slab.position.x, place.slab.position.y, 0);
      }
      const tile = tiles[t];
      s.released[t] = s.now;
      s.pendingAt[t] = Infinity;
      s.lastRelease = s.now;
      s.clock[t] = 0;
      tile.pivot.updateMatrix();
      flock.releaseTile(t, s.now, s.pendingFrom[t], tile.pivot.matrix);
      flutter(0.7, tile.home.x / 5);
      // Its neighbours as the tiles stand now (in weeks, or as the page's cards are laid out): those within a tile and a
      // half, sooner the nearer.
      for (let k = 0; k < n; k++) {
        if (k === t || s.released[k] >= 0 || s.pendingAt[k] < Infinity) continue;
        const dx = tiles[k].home.x - tile.home.x;
        const dy = tiles[k].home.y - tile.home.y;
        const apart = Math.hypot(dx / 1.14, dy / 1.39);
        if (apart > 1.5) continue;
        s.pendingAt[k] = s.now + 0.42 * apart + Math.random() * 0.35;
        // Startled from the side the flock left by (v runs up the face).
        s.pendingFrom[k].set(THREE.MathUtils.clamp(0.5 - dx, 0, 1), THREE.MathUtils.clamp(0.5 - dy, 0, 1));
      }
    };
    const start = (t: number, from: THREE.Vector2) => {
      if (s.homeAt >= 0 || s.released[t] >= 0) return;
      s.pendingAt[t] = s.now;
      s.pendingFrom[t].copy(from);
    };

    // The pill: from today, or the middle of the month, outward.
    finaleActions.dissolve = () => {
      if (s.homeAt >= 0 || s.released.some((r) => r >= 0) || s.pendingAt.some((p) => p < Infinity)) return;
      const today = tiles.findIndex((tile) => tile.day.today);
      start(today >= 0 ? today : Math.min(n - 1, 16), new THREE.Vector2(0.5, 0.5));
    };
    // Everything flies back to where it came from and lies down; the slab and the tiles come back under them.
    finaleActions.again = () => {
      s.pendingAt.fill(Infinity);
      if (s.homeAt >= 0 || !s.released.some((r) => r >= 0)) return;
      s.homeAt = s.now;
      s.plateFrom = s.plate;
      flock.goHome(s.now);
      for (let t = 0; t < n; t++) {
        if (s.released[t] < 0) continue;
        s.clock[t] = Math.min(s.clock[t], CRUMBLED);
        // Put back together just before its first butterflies land.
        s.bodyBack[t] = s.now + Math.max(0, Math.min(6, flock.firstHome(t)) - s.clock[t] / 2.4 - 0.4);
      }
      flutter(1, 0, 2.2);
    };
    // A day whose face has flown is not pointed at any more, until it is home again.
    finaleActions.gone = (day) => {
      const t = tiles.findIndex((tile) => tile.day.number === day);
      return t >= 0 && s.released[t] >= 0;
    };
    finaleActions.dissolveLabel = "Let them fly";
    finaleActions.hint = "Hover a day · drag to turn the month · click a day, or let them all fly";

    // A day clicked (not dragged): it goes first, from where it was touched.
    const dom = gl.domElement;
    const raycaster = new THREE.Raycaster();
    const ndc = new THREE.Vector2();
    let down: { x: number; y: number } | null = null;
    const onDown = (event: PointerEvent) => (down = { x: event.clientX, y: event.clientY });
    const onUp = (event: PointerEvent) => {
      const from = down;
      down = null;
      if (!from || Math.hypot(event.clientX - from.x, event.clientY - from.y) > 6 || !unfold.inWorld || s.homeAt >= 0) return;
      const bounds = dom.getBoundingClientRect();
      ndc.set(((event.clientX - bounds.left) / bounds.width) * 2 - 1, -((event.clientY - bounds.top) / bounds.height) * 2 + 1);
      raycaster.setFromCamera(ndc, camera);
      const faces = tiles.filter((tile, i) => s.released[i] < 0 && tile.face.visible).map((tile) => tile.face);
      const hit = raycaster.intersectObjects(faces, false)[0];
      if (!hit || !hit.uv) return;
      const t = tiles.findIndex((tile) => tile.face === hit.object);
      if (t >= 0) start(t, hit.uv.clone());
    };
    if (process.env.NODE_ENV !== "production") Object.assign(globalThis, { __petals: s });
    dom.addEventListener("pointerdown", onDown);
    window.addEventListener("pointerup", onUp);

    // Each tile as the calendar placed it: its face gone once flown, its body gone once cracked into chunks.
    finaleHook.tile = (tile, i) => {
      if (s.released[i] >= 0) tile.face.visible = false;
      if (s.clock[i] >= CRACK) tile.pivot.scale.setScalar(1e-4);
    };

    const smooth = THREE.MathUtils.smoothstep;
    const zero = new THREE.Matrix4().makeScale(0, 0, 0);
    finaleHook.frame = (b, delta) => {
      const dt = Math.min(delta, 1 / 20) * s.rate;
      s.now += dt;
      for (let t = 0; t < n; t++) if (s.pendingAt[t] <= s.now) free(t);

      // The bodies: crumbling on their own clocks after their faces, and run back together when brought back.
      for (let t = 0; t < n; t++) {
        if (s.released[t] < 0) continue;
        const before = s.clock[t];
        if (s.homeAt < 0) s.clock[t] = Math.min(before + dt, CRUMBLED + 1);
        else if (s.now >= s.bodyBack[t]) s.clock[t] = Math.max(0, before - dt * 2.4);
        if (before < CRACK && s.clock[t] >= CRACK) crumbs.poses[t].copy(tiles[t].pivot.matrix);
      }

      // Once every day has flown: the slab, its frame, the title and the badges, as flakes, left to right.
      const allGone = s.released.every((r) => r >= 0);
      if (s.homeAt < 0 && allGone && s.plateAt < 0) s.plateAt = s.lastRelease + PLATE_AFTER;
      if (s.homeAt < 0 && s.plateAt >= 0 && !s.flakesOut && s.now >= s.plateAt) {
        s.flakesOut = true;
        group.updateMatrixWorld(true);
        const points: THREE.Vector3[] = [];
        const colours: THREE.Color[] = [];
        const add = (found: THREE.Vector3[], wanted: number, from: string[]) => {
          for (let k = 0; k < wanted; k++) {
            points.push(found[k] ?? place.slab.position);
            colours.push(new THREE.Color(from[k % from.length]).lerp(PAPER, 0.35));
          }
        };
        add(sampleFront(place.slab, group, FLAKES.slab), FLAKES.slab, SOURCES.slab);
        add(sampleFront(place.frame, group, FLAKES.frame), FLAKES.frame, SOURCES.frame);
        add(sampleFront(b.title, group, FLAKES.title), FLAKES.title, SOURCES.title);
        // The badges; or in place, where the page's own buttons and the countdown stand on the month instead, those.
        const known = new Set<THREE.Object3D>([...tiles.map((tile) => tile.pivot), b.bodies, b.shadows, place.slab, place.header, place.next, place.badgeGroup, b.title, flock.mesh, crumbs.mesh]);
        extras.length = 0;
        extras.push(...group.children.filter((child) => !known.has(child) && child.visible));
        const sources: THREE.Mesh[] = [];
        if (place.badgeGroup.visible) sources.push(...b.badges.map((badge) => badge.body));
        for (const extra of extras) extra.traverseVisible((o) => (o as THREE.Mesh).isMesh && sources.push(o as THREE.Mesh));
        const each = Math.floor(FLAKES.badges / Math.max(1, sources.length));
        const badgePoints = sources.flatMap((mesh, k) => sampleFront(mesh, group, k === sources.length - 1 ? FLAKES.badges - each * k : each));
        add(badgePoints, FLAKES.badges, SOURCES.badges);
        flock.setFlakes(points, colours, place.slab.position);
        flock.releaseFlakes(s.now, PLATE_SPAN, place.slab.position.x - place.slabSize.w / 2, place.slabSize.w);
        flutter(0.9, -0.6, 3.5);
      }
      if (s.homeAt >= 0) s.plate = s.plateFrom * (1 - smooth(s.now - s.homeAt, 0.6, 2.8));
      else if (s.plateAt >= 0) s.plate = THREE.MathUtils.clamp((s.now - s.plateAt) / PLATE_SPAN, 0, 1);
      const p = s.plate;
      // Gone as their flakes lift: the title first, at the left, the badges at the right last, the slab under them all.
      b.place.fade.value *= 1 - smooth(p, 0.1, 0.9);
      const title = Math.max(1 - smooth(p, 0.04, 0.42), 1e-3);
      b.title.scale.y *= title;
      b.title.scale.z *= title;
      if (title < 0.01) b.title.visible = false;
      for (const badge of b.badges) badge.pivot.scale.multiplyScalar(Math.max(1 - smooth(p, 0.62, 0.86), 1e-3));
      for (const extra of extras) extra.visible = p < 0.8;
      // The weekdays and December's ghost days, only while the slab is going or gone (the calendar sets them as it lays out).
      if (p > 0) {
        if (!s.hidHeader) {
          s.hidHeader = true;
          shown.header = place.header.visible;
          shown.next = place.next.visible;
        }
        place.header.visible = shown.header && p < 0.25;
        place.next.visible = shown.next && p < 0.7;
      } else if (s.hidHeader) {
        s.hidHeader = false;
        place.header.visible = shown.header;
        place.next.visible = shown.next;
      }

      // When the air is full of them: the message.
      if (s.homeAt < 0 && s.plateAt >= 0 && s.gatherAt < 0 && s.big && s.small && s.now > s.plateAt + PLATE_SPAN + GATHER_AFTER) {
        s.gatherAt = s.now;
        // As wide as the slab was, at most MESSAGE.width, where the slab stood and a little in front.
        const k = Math.min(1, (place.slabSize.w * 1.05) / MESSAGE.width);
        const scaled = (points: Float32Array) => points.map((v) => v * k);
        flock.gather(s.now, new THREE.Vector3(place.slab.position.x, place.slab.position.y + 0.2 * k, place.plateFront + 0.75), scaled(s.big), scaled(s.small), MESSAGE.below * k, k);
        flutter(1, 0, 2.6);
      }

      // Home: each day's face back once all its butterflies have landed, and done when the last has.
      if (s.homeAt >= 0) {
        for (let t = 0; t < n; t++) {
          if (s.released[t] < 0 || !flock.tileAtRest(t) || s.clock[t] > 0) continue;
          flock.hideTile(t);
          s.released[t] = -1;
          s.bodyBack[t] = Infinity;
        }
        if (s.now - s.homeAt > 1 && !flock.busy() && s.released.every((r) => r < 0) && s.plate <= 0) {
          s.homeAt = s.plateAt = s.gatherAt = -1;
          s.flakesOut = s.baked = false;
          flock.reset();
          flock.mesh.visible = crumbs.mesh.visible = false;
          for (const extra of extras) extra.visible = true;
          extras.length = 0;
        }
      }

      // The tiles' shadows on the slab go with their bodies.
      let shadowed = false;
      for (let t = 0; t < n; t++)
        if (s.clock[t] >= CRACK) {
          b.shadows.setMatrixAt(t, zero);
          shadowed = true;
        }
      if (shadowed) b.shadows.instanceMatrix.needsUpdate = true;

      flock.update(dt, s.now);
      crumbs.update(s.clock);
      air.current(0.05 + flock.flying(s.now) * 0.2);
    };

    return () => {
      alive = false;
      delete finaleHook.tile;
      delete finaleHook.frame;
      delete finaleActions.dissolve;
      delete finaleActions.again;
      delete finaleActions.gone;
      delete finaleActions.dissolveLabel;
      delete finaleActions.hint;
      dom.removeEventListener("pointerdown", onDown);
      window.removeEventListener("pointerup", onUp);
      if (s.hidHeader) {
        place.header.visible = shown.header;
        place.next.visible = shown.next;
      }
      for (const extra of extras) extra.visible = true;
      group.remove(flock.mesh, crumbs.mesh);
      atlas.dispose();
      for (const thing of [flock.geometry, flock.material, crumbs.geometry, crumbs.material]) thing.dispose();
      crumbs.mesh.dispose();
    };
  }, [built, parts, gl, camera]);

  return null;
}
