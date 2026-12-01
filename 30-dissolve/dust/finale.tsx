import { useFrame, useThree } from "@react-three/fiber";
import { useEffect, useMemo, useRef } from "react";
import * as THREE from "three/webgpu";
import type { CalendarBuilt } from "../../shared/hub/spaces/calendar";
import { finaleHook } from "../../shared/hub/spaces/calendar";
import { finaleActions } from "../../shared/hub/hub/state";
import { BADGE_PIECE, BODY_LAG, createSand, PIECES, SLAB_PIECE, TITLE_PIECE } from "./sand";
import { burstSound, chime, crumbleSound, useHiss } from "./sound";

// Dust: the hub's own calendar turned to sand. Press Turn to dust, or click a day, and a wave runs across the month from
// there: each tile crumbles from the edge it was reached at, its front ragged and lit, the grains coming free in its
// poster's colours and carried off on a slow swirling wind; then the title, the badges, and the slab with its frame go
// the same way. When it has all gone the drifting dust gathers, a grain at a time, into a thank-you where the month hung.
// Bring it back and every grain flies home and the calendar is laid down again, the slab first, then the days.
//
// Kept mounted beside the other versions (codevember-hub/spaces/finale.tsx): built and warmed once behind the loader, every
// pipeline and pass drawn or run once at no size, then dormant, touching nothing, until it is the one picked; and put
// back whole at once when another is.

const TILE = { w: 1, h: 1.25 };
// How fast the wave crosses the month, in tiles a second, and how fast each kind of piece then crumbles.
const WAVE = 5;
const SPEED = { tile: 1.3, title: 2.2, badge: 0.9, slab: 2.5 };
// The noise can pull the front this far either way; a piece starts that far back and runs that far past its far edge.
const RAGGED = 0.45;
const IDLE = -10;
const BADGE_HALF = 0.31;
// How long, in seconds, before the calendar comes back by itself: after the thank-you is clicked away, and after
// everything went if it is left alone (the message gathers over the first six or so).
const BACK = { blown: 4.5, standing: 22 };

// `cut`: how far a piece's front runs in sight before the rest of it, out of view, goes at once unseen, its grains left
// parked (sand.ts); NO_CUT for a piece wholly in view, CUT_ALL for one wholly out of it.
type Piece = { origin: THREE.Vector2; start: number; speed: number; reach: number; cut: number; mode: 0 | 1 | 2; from: number; sounded: boolean; skip: boolean };
const NO_CUT = 1e6;
const CUT_ALL = -1e3;

export default function Dust({ built, active, onWarm }: { built: CalendarBuilt; active: boolean; onWarm: () => void }) {
  const gl = useThree((state) => state.gl) as unknown as THREE.WebGPURenderer;
  const camera = useThree((state) => state.camera);
  const sand = useMemo(() => createSand(built), [built]);
  const warmed = useRef(onWarm);
  warmed.current = onWarm;
  // Warming: the atlas drawn, the grains laid and painted, the pass run, and then for a few frames the grains drawn at no
  // size and the crumbling copies worn (drawing exactly as the hub's own), so every pipeline is built; then all put away.
  // `going` is whether the picked version has something under way, which keeps them on.
  const warming = useRef(0);
  const going = useRef(false);
  useEffect(() => {
    sand.warm(gl);
    sand.wear(true);
    warming.current = 4;
  }, [sand, gl]);
  useFrame(() => {
    if (warming.current <= 0 || --warming.current > 0) return;
    if (!going.current) {
      sand.wear(false);
      sand.mesh.visible = false;
    }
    warmed.current();
  });
  // The hiss's setter is made afresh each render; the frame reads whichever is current.
  const hissing = useHiss();
  const hissRef = useRef(hissing);
  hissRef.current = hissing;

  useEffect(() => {
    if (!active) return;
    const { tiles, place, title, badges, group } = built;
    const pieces: Piece[] = Array.from({ length: PIECES }, () => ({ origin: new THREE.Vector2(), start: 0, speed: 1, reach: 1, cut: NO_CUT, mode: 0, from: 0, sounded: false, skip: false }));
    const rowsA = new Float32Array(PIECES * 4);
    const rowsB = new Float32Array(PIECES * 4);
    const frames = new Float32Array(PIECES * 16);
    const s = { touch: false, finger: false, burst: false, messageScale: 1, frame: new THREE.Matrix4(), frameInverse: new THREE.Matrix4(), time: 0, goneAt: -1, gather: 0, chimed: false, gust: 0, lastSound: -1, pointer: new THREE.Vector2(0, 0), lastPoint: null as THREE.Vector3 | null, stir: new THREE.Vector3() };

    const hiss = (level: number) => hissRef.current(level);
    const unit = (k: number) => (k === TITLE_PIECE ? place.titleScale : 1);
    const front = (piece: Piece) => {
      if (piece.mode === 2) return s.time < piece.start ? piece.from : piece.from - (s.time - piece.start) * piece.speed;
      if (piece.mode === 0 || s.time < piece.start) return IDLE;
      // Past what was in view, all the rest at once.
      const reached = (s.time - piece.start) * piece.speed - RAGGED;
      return reached >= piece.cut ? Math.max(reached, piece.reach) : reached;
    };
    const gone = (piece: Piece) => piece.mode === 1 && front(piece) >= piece.reach;
    const idle = () => pieces.every((piece) => piece.mode === 0);
    const write = () => {
      pieces.forEach((piece, k) => {
        rowsA[k * 4] = piece.origin.x;
        rowsA[k * 4 + 1] = piece.origin.y;
        rowsA[k * 4 + 2] = front(piece);
        rowsA[k * 4 + 3] = unit(k);
        rowsB[k * 4] = piece.start;
        rowsB[k * 4 + 1] = piece.speed;
        rowsB[k * 4 + 2] = piece.from;
        rowsB[k * 4 + 3] = piece.mode;
      });
    };
    // The frames each piece's grains live in: a tile's pivot, the title, a badge, and the month for the slab.
    const matrix = (k: number, object: THREE.Object3D) => frames.set(object.matrixWorld.elements, k * 16);
    const writeFrames = () => {
      group.updateMatrixWorld(true);
      tiles.forEach((tile, i) => matrix(i, tile.pivot));
      matrix(TITLE_PIECE, title);
      badges.forEach((badge, b) => matrix(BADGE_PIECE + b, badge.pivot));
      matrix(SLAB_PIECE, group);
      // Each piece's cut rides in its frame's spare corner (the first column's w, always 0 in a transform).
      pieces.forEach((piece, k) => (frames[k * 16 + 3] = piece.cut));
    };

    // The nearest point of a box (centre, half sizes) to a point, and how far.
    const nearest = (p: THREE.Vector2, cx: number, cy: number, hx: number, hy: number, out: THREE.Vector2) => {
      out.set(THREE.MathUtils.clamp(p.x - cx, -hx, hx), THREE.MathUtils.clamp(p.y - cy, -hy, hy));
      return Math.hypot(p.x - cx - out.x, p.y - cy - out.y);
    };
    // Sets a piece going from a point (in its own frame, in metres) at a moment; the furthest corner of its box from
    // there, plus the most the noise can add, is how far its front has to travel.
    const set = (piece: Piece, origin: THREE.Vector2, at: number, speed: number, cx: number, cy: number, hx: number, hy: number) => {
      piece.origin.copy(origin);
      piece.start = at;
      piece.speed = speed;
      piece.mode = 1;
      piece.sounded = false;
      let far = 0;
      for (const sx of [-1, 1]) for (const sy of [-1, 1]) far = Math.max(far, Math.hypot(cx + sx * hx - origin.x, cy + sy * hy - origin.y));
      piece.reach = far + RAGGED + BODY_LAG + 0.05;
      piece.cut = NO_CUT;
    };

    // Whether any of a box (corners in an object's frame) is on screen now.
    const seen = new THREE.Vector3();
    const inView = (object: THREE.Object3D, cx: number, cy: number, z: number, hx: number, hy: number) => {
      let [x0, x1, y0, y1] = [Infinity, -Infinity, Infinity, -Infinity];
      for (const sx of [-1, 1])
        for (const sy of [-1, 1]) {
          seen.set(cx + sx * hx, cy + sy * hy, z).applyMatrix4(object.matrixWorld).project(camera);
          [x0, x1, y0, y1] = [Math.min(x0, seen.x), Math.max(x1, seen.x), Math.min(y0, seen.y), Math.max(y1, seen.y)];
        }
      return x1 > -1.02 && x0 < 1.02 && y1 > -1.02 && y0 < 1.02;
    };
    // Out of view when it starts: it goes at once, unseen, its grains kept back.
    const unseen = (piece: Piece, at: number) => {
      piece.start = at;
      piece.cut = CUT_ALL;
      piece.sounded = true;
    };
    // The part of the slab's face in view: the screen's corners carried onto its plane, in the month's frame, and cut to
    // the slab (with its frame). Null if none of it is.
    const slabInView = (w: number, h: number) => {
      const back = group.matrixWorld.clone().invert();
      const eye = camera.position.clone().applyMatrix4(back);
      const plane = place.slab.position.z + 0.06;
      const slab = place.slab.position;
      let [x0, x1, y0, y1] = [slab.x - w / 2 - 0.14, slab.x + w / 2 + 0.14, slab.y - h / 2 - 0.14, slab.y + h / 2 + 0.14];
      let [v0, v1, u0, u1] = [Infinity, -Infinity, Infinity, -Infinity];
      for (const sx of [-1, 1])
        for (const sy of [-1, 1]) {
          const way = new THREE.Vector3(sx, sy, 0.5).unproject(camera).applyMatrix4(back).sub(eye);
          // A corner looking away from the plane: the view is open that way, so nothing is cut there.
          if (way.z * (plane - eye.z) <= 1e-6) return { x0, x1, y0, y1 };
          const p = eye.clone().addScaledVector(way, (plane - eye.z) / way.z);
          [v0, v1, u0, u1] = [Math.min(v0, p.x), Math.max(v1, p.x), Math.min(u0, p.y), Math.max(u1, p.y)];
        }
      [x0, x1, y0, y1] = [Math.max(x0, v0), Math.min(x1, v1), Math.max(y0, u0), Math.min(y1, u1)];
      return x0 < x1 && y0 < y1 ? { x0, x1, y0, y1 } : null;
    };

    // The wave from a point in the month: every tile from its edge nearest it, later the further off; then the title and
    // the badges as the wave reaches them, and the slab once the days are mostly gone.
    const dissolveFrom = (source: THREE.Vector2) => {
      if (!idle()) return;
      // The crumbling copies on only while something is under way: standing, the calendar costs what the hub's does.
      sand.wear(true);
      going.current = true;
      // The slab's grains laid as it now stands, then every grain on a day given its poster's colour.
      // (Laid, drawn and painted ahead in `warm`; again here only if the month has been laid out afresh since.)
      if (sand.lay()) sand.bake(gl);
      // The message laid out for this screen's shape, now rather than as it gathers.
      sand.layout((camera as THREE.PerspectiveCamera).aspect < 0.9);
      const at = s.time;
      const o = new THREE.Vector2();
      let latest = 0;
      // Only what is on screen crumbles; the rest of the month (most of it, on a phone) goes at once, unseen.
      group.updateMatrixWorld(true);
      tiles.forEach((tile, i) => {
        const delay = nearest(source, tile.home.x, tile.home.y, TILE.w / 2, TILE.h / 2, o) / WAVE + Math.random() * 0.08;
        set(pieces[i], o, at + delay, SPEED.tile * (0.9 + Math.random() * 0.2), 0, 0, TILE.w / 2, TILE.h / 2);
        if (inView(group, tile.home.x, tile.home.y, 0.15, TILE.w / 2, TILE.h / 2)) latest = Math.max(latest, delay);
        else unseen(pieces[i], at);
      });
      // The title in its own type's frame, scaled to metres.
      const k = place.titleScale;
      const box = place.box;
      const local = new THREE.Vector2((source.x - title.position.x) / k, (source.y - title.position.y) / k);
      const cx = ((box.min.x + box.max.x) / 2) * k;
      const cy = ((box.min.y + box.max.y) / 2) * k;
      const hx = ((box.max.x - box.min.x) / 2) * k;
      const hy = ((box.max.y - box.min.y) / 2) * k;
      const toTitle = nearest(local.multiplyScalar(k), cx, cy, hx, hy, o);
      set(pieces[TITLE_PIECE], o.add(new THREE.Vector2(cx, cy)), at + toTitle / WAVE + 0.5, SPEED.title, cx, cy, hx, hy);
      if (!inView(title, cx / k, cy / k, 0, hx / k, hy / k)) unseen(pieces[TITLE_PIECE], at);
      badges.forEach((badge, b) => {
        const piece = pieces[BADGE_PIECE + b];
        piece.skip = !place.badgeGroup.visible;
        if (piece.skip) return;
        const d = nearest(source, badge.pivot.position.x, badge.pivot.position.y, BADGE_HALF, BADGE_HALF, o);
        set(piece, o, at + d / WAVE + 0.5 + b * 0.15, SPEED.badge, 0, 0, BADGE_HALF, BADGE_HALF);
        if (!inView(badge.pivot, 0, 0, 0, BADGE_HALF, BADGE_HALF)) unseen(piece, at);
      });
      const { x: w, y: h } = place.slabSpan.value;
      const slab = place.slab.position;
      const shown = slabInView(w, h);
      const slabPiece = pieces[SLAB_PIECE];
      if (shown) {
        // From the point of what is in view nearest where it started, across that much of it, then the rest unseen.
        const mid = { x: (shown.x0 + shown.x1) / 2, y: (shown.y0 + shown.y1) / 2, hx: (shown.x1 - shown.x0) / 2, hy: (shown.y1 - shown.y0) / 2 };
        nearest(source, mid.x, mid.y, mid.hx, mid.hy, o);
        o.add(new THREE.Vector2(mid.x, mid.y));
        set(slabPiece, o, at + latest + 1.0, SPEED.slab, slab.x, slab.y, w / 2 + 0.14, h / 2 + 0.14);
        let far = 0;
        for (const x of [shown.x0, shown.x1]) for (const y of [shown.y0, shown.y1]) far = Math.max(far, Math.hypot(x - o.x, y - o.y));
        if (far + RAGGED + 0.1 < slabPiece.reach) slabPiece.cut = far + RAGGED + 0.1;
      } else {
        set(slabPiece, o.set(slab.x, slab.y), at, SPEED.slab, slab.x, slab.y, w / 2 + 0.14, h / 2 + 0.14);
        unseen(slabPiece, at);
      }
      s.goneAt = -1;
      s.gust = 1;
      unburst();
      sand.mesh.visible = true;
    };

    // Every grain flown home and the calendar laid down again from wherever each piece broke: the slab first, then the
    // title and the badges, then the days in the order they went.
    const again = () => {
      if (idle()) return;
      const at = s.time;
      pieces.forEach((piece, k) => {
        if (piece.mode !== 1) return;
        if (s.time < piece.start) {
          piece.mode = 0;
          return;
        }
        // What went unseen stands again at once, out of sight; what was seen comes back as it went.
        piece.from = Math.min(front(piece), piece.reach, piece.cut);
        const delay = k === SLAB_PIECE ? 0.3 : k >= TITLE_PIECE ? 0.9 : 1.3 + (piece.start - pieces[0].start) * 0.6;
        piece.start = at + delay;
        piece.speed *= 1.25;
        piece.mode = 2;
      });
      sand.u.rebuildStart.value = at;
      s.goneAt = -1;
    };

    // Clicking a day (pressed and let go without dragging the month) starts the wave there.
    const dom = gl.domElement;
    const raycaster = new THREE.Raycaster();
    const ndc = new THREE.Vector2();
    let down: { x: number; y: number } | null = null;
    // A finger stirs only while it is on the glass, and picks up from where it lands rather than flinging the dust there.
    const onDown = (event: PointerEvent) => {
      down = { x: event.clientX, y: event.clientY };
      s.touch = event.pointerType !== "mouse";
      s.finger = true;
      onMove(event);
      if (s.touch) s.lastPoint = null;
    };
    const lift = () => (s.finger = false);
    const onUp = (event: PointerEvent) => {
      lift();
      const from = down;
      down = null;
      if (!from || Math.hypot(event.clientX - from.x, event.clientY - from.y) > 6) return;
      const bounds = dom.getBoundingClientRect();
      ndc.set(((event.clientX - bounds.left) / bounds.width) * 2 - 1, -((event.clientY - bounds.top) / bounds.height) * 2 + 1);
      if (!idle()) {
        burst(event.clientX - bounds.left, event.clientY - bounds.top, bounds);
        return;
      }
      raycaster.setFromCamera(ndc, camera);
      const hit = raycaster.intersectObjects(
        tiles.filter((tile) => tile.face.visible).map((tile) => tile.face),
        false
      )[0];
      const tile = hit && tiles.find((t) => t.face === hit.object);
      if (!tile || !hit.uv) return;
      dissolveFrom(new THREE.Vector2(tile.home.x + (hit.uv.x - 0.5) * 0.97, tile.home.y + (hit.uv.y - 0.5) * 1.22));
    };
    // Clicking the thank-you once it stands (anywhere in a generous box round it on screen) blows it back to dust, from
    // where it was touched; it does not gather again by itself.
    const burst = (x: number, y: number, bounds: DOMRect) => {
      if (s.goneAt < 0 || s.gather < 0.6 || s.burst) return;
      const corner = new THREE.Vector3();
      let [x0, x1, y0, y1] = [Infinity, -Infinity, Infinity, -Infinity];
      for (const sx of [-1, 1])
        for (const sy of [-1, 1]) {
          corner.set(sx * sand.messageHalf.x * s.messageScale, sy * sand.messageHalf.y * s.messageScale, 0);
          corner.applyMatrix4(s.frame).project(camera);
          const px = ((corner.x + 1) / 2) * bounds.width;
          const py = ((1 - corner.y) / 2) * bounds.height;
          [x0, x1, y0, y1] = [Math.min(x0, px), Math.max(x1, px), Math.min(y0, py), Math.max(y1, py)];
        }
      const room = 48;
      if (x < x0 - room || x > x1 + room || y < y0 - room || y > y1 + room) return;
      // Where the click meets the message's plane, in its frame and in the message as laid out.
      const eye = camera.position.clone().applyMatrix4(s.frameInverse);
      const way = new THREE.Vector3(ndc.x, ndc.y, 0.5).unproject(camera).applyMatrix4(s.frameInverse).sub(eye);
      const at = eye.addScaledVector(way, Math.abs(way.z) > 1e-4 ? -eye.z / way.z : 0);
      sand.u.burstXY.value.set(at.x / s.messageScale, at.y / s.messageScale);
      sand.u.burstPoint.value.copy(at.applyMatrix4(s.frame));
      sand.u.burstAt.value = s.time;
      s.burst = true;
      s.gust = 0.6;
      burstSound(THREE.MathUtils.clamp((x / bounds.width) * 2 - 1, -1, 1));
    };
    const unburst = () => {
      s.burst = false;
      sand.u.burstAt.value = 1e9;
    };
    function onMove(event: PointerEvent) {
      s.pointer.set((event.clientX / window.innerWidth) * 2 - 1, -(event.clientY / window.innerHeight) * 2 + 1);
    }
    dom.addEventListener("pointerdown", onDown);
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointercancel", lift);

    finaleActions.dissolve = () => {
      // From beyond the first day's top left corner, so the wave comes across the month like a gust.
      const first = tiles[0].home;
      dissolveFrom(new THREE.Vector2(first.x - 0.9, first.y + 0.8));
    };
    finaleActions.again = again;
    // A day mostly gone to sand is no longer there to be pointed at; laid down again, it is.
    finaleActions.gone = (number) => {
      const i = tiles.findIndex((tile) => tile.day.number === number);
      const piece = pieces[i];
      return !!piece && piece.mode !== 0 && front(piece) / piece.reach > 0.4;
    };
    // The page's words under the title go as the wave reaches the title, and come back with it.
    finaleActions.words = () => {
      const piece = pieces[TITLE_PIECE];
      if (piece.mode === 0) return 1;
      return 1 - THREE.MathUtils.clamp((front(piece) + RAGGED) / (piece.reach * 0.5), 0, 1);
    };
    finaleActions.dissolveLabel = "Turn to dust";
    // On a touch screen nothing hovers, and the line has to fit a narrow screen.
    finaleActions.hint = window.matchMedia("(pointer: coarse)").matches ? "Tap a day to turn it all to dust · drag to turn the month" : "Hover a day · drag to turn the month · click a day to turn it all to dust";

    write();
    writeFrames();
    sand.sync(rowsA, rowsB, frames);

    const shadow = new THREE.Matrix4();
    const scale = new THREE.Vector3();
    const toward = new THREE.Vector3();
    const point = new THREE.Vector3();
    const moved = new THREE.Vector3();
    finaleHook.tile = (tile, i) => {
      const piece = pieces[i];
      if (piece.mode === 0) return;
      if (gone(piece)) {
        tile.pivot.scale.multiplyScalar(1e-3);
        tile.face.visible = false;
        return;
      }
      // Wearing away, it settles a little smaller as it goes.
      const going = THREE.MathUtils.clamp(front(piece) / piece.reach, 0, 1);
      tile.pivot.scale.multiplyScalar(1 - 0.1 * going);
    };
    const step = (b: CalendarBuilt, delta: number) => {
      s.time += delta;
      const active = !idle() || s.gather > 0.001;
      if (!active) return;
      const t = s.time;
      sand.u.clock.value = t;
      sand.u.dt.value = delta;

      // Once all is gone, a breath, then the dust gathers into the message.
      const everything = pieces.every((piece) => piece.skip || gone(piece));
      if (everything && s.goneAt < 0) {
        s.goneAt = t;
        // Written square to the eye, in the middle of the view, as far off as the month hung: its own frame in the world,
        // fixed as it gathers, so it reads straight on however the month was turned.
        const eye = camera as THREE.PerspectiveCamera;
        const middle = group.localToWorld(place.slab.position.clone());
        const forward = camera.getWorldDirection(new THREE.Vector3());
        const away = Math.max(1, middle.sub(camera.position).dot(forward));
        s.frame.compose(camera.position.clone().addScaledVector(forward, away), camera.getWorldQuaternion(new THREE.Quaternion()), new THREE.Vector3(1, 1, 1));
        s.frameInverse.copy(s.frame).invert();
        sand.u.frame.value.copy(s.frame);
        sand.u.toFrame.value.copy(s.frameInverse);
        // Its widest line across 85% of the view, whatever the words, unless that would make it taller than 60% of the
        // view; measured once.
        const across = 2 * away * Math.tan(THREE.MathUtils.degToRad(eye.fov / 2)) * eye.aspect;
        const high = across / eye.aspect;
        s.messageScale = THREE.MathUtils.clamp(Math.min((0.85 * across) / (2 * sand.messageHalf.x), (0.6 * high) / (2 * sand.messageHalf.y)), 0.2, 6);
        sand.u.messageScale.value = s.messageScale;
      }
      const target = s.goneAt >= 0 ? THREE.MathUtils.clamp((t - s.goneAt - 0.8) / 5, 0, 1) : 0;
      s.gather = target > s.gather ? target : Math.max(target, s.gather - delta * 0.8);
      sand.u.gather.value = s.gather;
      sand.u.glint.value = 0.6 + s.gather * 0.6;
      sand.u.clear.value = s.burst ? 0 : s.gather;
      if (s.gather > 0.75 && !s.chimed) {
        s.chimed = true;
        chime();
      }
      if (s.gather < 0.1) s.chimed = false;
      // With no button to bring it back, it comes back by itself: a few seconds after the thank-you is blown away, or once
      // it has stood a good while untouched.
      if (s.goneAt >= 0 && (s.burst ? t - sand.u.burstAt.value > BACK.blown : t - s.goneAt > BACK.standing)) again();

      // Laid down again: every piece back to standing, the dust all home.
      if (pieces.every((piece) => piece.mode !== 1) && pieces.every((piece) => piece.mode === 0 || front(piece) < -RAGGED - 0.2)) {
        pieces.forEach((piece) => (piece.mode = 0));
        write();
        sand.sync(rowsA, rowsB, frames);
        s.gather = 0;
        sand.u.gather.value = 0;
        unburst();
        sand.mesh.visible = false;
        sand.wear(false);
        going.current = false;
      }

      // The days' shadows on the slab go with them; the badges, once gone, no longer there to be pointed at.
      tiles.forEach((tile, i) => {
        const piece = pieces[i];
        if (piece.mode === 0) return;
        const left = 1 - THREE.MathUtils.clamp(front(piece) / piece.reach, 0, 1);
        b.shadows.getMatrixAt(i, shadow);
        b.shadows.setMatrixAt(i, shadow.scale(scale.set(left, left, 1)));
      });
      b.shadows.instanceMatrix.needsUpdate = true;
      badges.forEach((badge, k) => gone(pieces[BADGE_PIECE + k]) && badge.pivot.scale.multiplyScalar(1e-3));

      // The air the dust is kept in, round the month and toward the eye; the month's frame, for the message and the slab.
      const { x: w, y: h } = place.slabSpan.value;
      writeFrames();
      // Round the slab while it goes, round the message once it gathers.
      if (s.goneAt >= 0) sand.u.air.value.setFromMatrixPosition(s.frame);
      else group.localToWorld(sand.u.air.value.copy(place.slab.position).setZ(0.8));
      sand.u.airRadii.value.set(Math.max(w * 0.7, sand.messageHalf.x * s.messageScale * 1.25), h * 0.72, 4.2);
      sand.u.toMonth.value.copy(group.matrixWorld).invert();
      // The wind, its gust stronger for a while after the wave sets off.
      s.gust = Math.max(0, s.gust - delta / 6);
      sand.u.gust.value.set(1.1 + 1.4 * s.gust, 0.45 + 0.1 * s.gust, 0.6 + 0.3 * s.gust);
      // The pointer stirring the dust it passes over.
      camera.updateMatrixWorld();
      sand.u.eye.value.copy(camera.position);
      sand.u.focus.value = camera.position.distanceTo(sand.u.air.value);
      const eyeCamera = camera as THREE.PerspectiveCamera;
      sand.u.pixel.value = (2 * camera.position.distanceTo(point.setFromMatrixPosition(s.frame)) * Math.tan(THREE.MathUtils.degToRad(eyeCamera.fov / 2))) / Math.max(1, dom.clientHeight);
      toward.set(s.pointer.x, s.pointer.y, 0.5).unproject(camera).sub(camera.position).normalize();
      point.copy(camera.position).addScaledVector(toward, camera.position.distanceTo(sand.u.air.value));
      sand.u.pointer.value.copy(point);
      if (s.lastPoint && delta > 0) {
        const v = moved.copy(point).sub(s.lastPoint).divideScalar(delta);
        if (v.length() > 14) v.setLength(14);
        s.stir.lerp(v, 0.3);
      }
      s.lastPoint = s.lastPoint ? s.lastPoint.copy(point) : point.clone();
      s.stir.multiplyScalar(Math.exp(-delta * 4));
      sand.u.pointerVel.value.copy(s.stir);
      sand.u.hand.value = !s.touch || s.finger ? 1 : 0;
      sand.u.camRight.value.setFromMatrixColumn(camera.matrixWorld, 0);
      sand.u.camUp.value.setFromMatrixColumn(camera.matrixWorld, 1);

      write();
      sand.sync(rowsA, rowsB, frames);
      gl.compute(sand.update);

      // The sound: a dry crumble as each piece gives way, and under it the hiss, louder the more is going at once, and a
      // long pour while it all comes home.
      let crumbling = 0;
      let coming = 0;
      pieces.forEach((piece, k) => {
        if (piece.mode === 1 && t >= piece.start && !gone(piece)) {
          crumbling += k >= TITLE_PIECE ? 3 : 1;
          if (!piece.sounded && t - s.lastSound > 0.07) {
            piece.sounded = true;
            s.lastSound = t;
            crumbleSound(k >= TITLE_PIECE ? 0.9 : 0.5, THREE.MathUtils.clamp(piece.origin.x / 5, -1, 1));
          }
        }
        if (piece.mode === 2) coming++;
      });
      hiss(Math.min(0.5, crumbling * 0.05) + (coming ? 0.25 : 0));
    };
    // For a throttled test browser, which draws a few frames a second: ?dustSpeed=3 (or window.__dustSpeed) steps the
    // finale three times a frame. Never in production.
    const asked = Math.round(Number(new URLSearchParams(window.location.search).get("dustSpeed"))) || 1;
    finaleHook.frame = (b, delta) => {
      const speed = process.env.NODE_ENV === "production" ? 1 : Math.round((window as unknown as { __dustSpeed?: number }).__dustSpeed ?? asked);
      for (let k = 0; k < speed; k++) step(b, delta);
    };

    // Handed on, or gone: the calendar put back whole at once, the dust put away, all quiet.
    const ownTile = finaleHook.tile;
    const ownFrame = finaleHook.frame;
    return () => {
      going.current = false;
      if (warming.current <= 0) sand.wear(false);
      sand.mesh.visible = false;
      sand.rest();
      sand.settle(gl);
      sand.u.gather.value = 0;
      sand.u.clear.value = 0;
      unburst();
      dom.removeEventListener("pointerdown", onDown);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointercancel", lift);
      if (finaleHook.tile === ownTile) delete finaleHook.tile;
      if (finaleHook.frame === ownFrame) delete finaleHook.frame;
      delete finaleActions.dissolve;
      delete finaleActions.again;
      delete finaleActions.gone;
      delete finaleActions.words;
      delete finaleActions.dissolveLabel;
      delete finaleActions.hint;
      hiss(0);
    };
  }, [active, built, sand, gl, camera]);
  useEffect(() => () => sand.dispose(), [sand]);

  return <primitive object={sand.mesh} />;
}
