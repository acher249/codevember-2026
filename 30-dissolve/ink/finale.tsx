import { useFrame, useThree } from "@react-three/fiber";
import { useEffect, useMemo, useRef } from "react";
import * as THREE from "three/webgpu";
import type { CalendarBuilt } from "../../shared/hub/spaces/calendar";
import { finaleHook } from "../../shared/hub/spaces/calendar";
import { finaleActions } from "../../shared/hub/hub/state";
import { textPoints } from "../calendar/build";
import { buildClouds, MESSAGE, SUGAR, WISPS, type Clouds, type Sources } from "./clouds";
import { buildDeep } from "./deep";
import { makeSoluble } from "./soluble";
import { bloom, useWash } from "./sound";
import { buildThanks } from "./thanks";

// Ink: the hub's own calendar let go like pigment in water. Dissolve (or a click on a day) and the water comes in softly
// round it, light rippling over the tiles and specks hung in it; then each tile gives up its colour, its poster's ink
// billowing off it in slow curling clouds, the tile thinning and going where the colour has left it, one after another
// outward from day 1 or the day clicked. The slab, its frame, the title and the badges melt last, like sugar. When all of
// it is gone the clouds turn together round the middle and clear, and the thanks is left written in pale glowing ink.
// The whole of it runs on one clock from the start, so running the clock back brings it all back the way it went.

// The tile measures the ink is let go from (as calendar.tsx has them).
const TILE_D = 0.3;
const FACE = { w: 0.97, h: 1.22 };
const WINDOW = { w: FACE.w - 0.1, h: FACE.h - 0.27 - 0.05, y: (0.05 - 0.27) / 2, beyond: 1.65 };

const WATER = 2.6;
const CHAIN = { start: 0.8, step: 0.36, each: 6 };
const MELT = 6;
const REWIND = 4.5;
const TAP = { move: 6, time: 0.35 };

const ease = (x: number) => THREE.MathUtils.smoothstep(x, 0, 1);
const clamp01 = (x: number) => Math.min(1, Math.max(0, x));

// Where the ink comes from, as the calendar stands now in the month's frame.
function sourcesOf(built: CalendarBuilt): Sources {
  const { place, title } = built;
  const span = place.slabSpan.value;
  const slab = { x: place.slab.position.x, y: place.slab.position.y, z: place.slab.position.z + 0.06, w: span.x, h: span.y };
  const k = title.scale.x || 1;
  const box = place.box;
  const middle = new THREE.Vector3(slab.x, slab.y, 0.6);
  return {
    tiles: built.tiles.map((tile) => ({ centre: tile.home.clone().setZ(TILE_D / 2), poster: tile.day.poster, open: tile.day.open, tint: tile.day.tint })),
    window: WINDOW,
    face: FACE,
    slab,
    title: { x0: title.position.x + box.min.x * k, x1: title.position.x + box.max.x * k, y0: title.position.y + box.min.y * k, y1: title.position.y + box.max.y * k, z: title.position.z + 0.05 },
    badges: built.badges.map((badge) => badge.pivot.position.clone()),
    message: new THREE.Vector3(slab.x, slab.y + 0.15, 0.3),
    middle,
    floor: place.plateFront + 0.05
  };
}

export default function Ink({ built }: { built: CalendarBuilt }) {
  const gl = useThree((state) => state.gl) as unknown as THREE.WebGPURenderer;
  const camera = useThree((state) => state.camera);
  const deep = useMemo(() => buildDeep(), []);
  const state = useRef({
    T: 0,
    // 1 running on, -1 coming back, 0 at rest.
    dir: 0,
    rewind: 1,
    starts: new Array(built.tiles.length).fill(1e4) as number[],
    melt: 1e4,
    swirl: 1e4,
    words: 1e4,
    bloomed: new Array(built.tiles.length).fill(false) as boolean[],
    gone: new Array(built.tiles.length).fill(0) as number[],
    meltNow: 0,
    fade: 1,
    water: 0,
    // What is hidden for now, and whether it was showing: the hub's other things on and round the month.
    hidden: new Map<THREE.Object3D, boolean>(),
    // Made at the first start, when the calendar stands where it will be let go from.
    clouds: null as null | { ink: Clouds; thanks: ReturnType<typeof buildThanks> }
  });
  const wash = useWash();

  // Start from a tile: the chain runs outward from it, a little slower across the rows.
  const start = useMemo(
    () => (origin: number) => {
      const s = state.current;
      if (s.dir !== 0 || s.T > 0) return;
      if (!s.clouds) {
        const from = sourcesOf(built);
        const ink = buildClouds(from, textPoints(MESSAGE.lines, 1400, MESSAGE.width));
        const thanks = buildThanks(from.message);
        built.group.add(ink.mesh, thanks.mesh);
        s.clouds = { ink, thanks };
      }
      const o = built.tiles[origin];
      built.tiles.forEach((t, i) => {
        const d = Math.hypot(t.column - o.column, (t.row - o.row) * 1.15);
        s.starts[i] = CHAIN.start + d * CHAIN.step + (i === origin ? 0 : 0.15);
        s.clouds!.ink.u.starts.array[i] = s.starts[i];
      });
      const last = Math.max(...s.starts);
      s.melt = last + 4;
      s.swirl = s.melt + 3.5;
      s.words = s.swirl + 3;
      s.clouds.ink.u.starts.array[SUGAR] = s.melt;
      s.clouds.ink.u.starts.array[WISPS] = s.words;
      s.bloomed.fill(false);
      s.fade = 1;
      s.dir = 1;
    },
    [built]
  );

  useEffect(() => {
    const s = state.current;
    const soluble = makeSoluble(built);
    finaleActions.dissolve = () => start(0);
    finaleActions.again = () => {
      if (s.T <= 0) return;
      s.T = Math.min(s.T, s.words + 8);
      s.rewind = s.T / REWIND;
      s.dir = -1;
      bloom(0.5, 0);
    };
    // A day mostly gone is pointed at no more, until it is brought back.
    finaleActions.gone = (n) => (s.gone[n - 1] ?? 0) > 0.4;
    finaleActions.dissolveLabel = "Dissolve";
    finaleActions.hint = "Hover a day · drag to turn the month · press Dissolve, or click a day to let it go first";

    finaleHook.tile = (tile, i) => {
      const g = s.gone[i];
      if (g <= 0) return;
      // Thinning toward the slab as the colour leaves it, and gone with the last of it.
      const thin = 1 - 0.7 * THREE.MathUtils.smoothstep(g, 0.25, 0.95);
      tile.pivot.scale.z *= thin;
      if (g >= 0.999) tile.pivot.scale.multiplyScalar(1e-3);
      tile.face.visible = tile.face.visible && g < 0.999;
    };
    const shadow = new THREE.Matrix4();
    const shrink = new THREE.Vector3();
    finaleHook.frame = (b) => {
      soluble.apply(s.gone, s.meltNow);
      // The soft shadows under the tiles go with them.
      if (s.T > 0) {
        for (let i = 0; i < b.tiles.length; i++) {
          const k = Math.max(1 - THREE.MathUtils.smoothstep(s.gone[i], 0.2, 0.9), 1e-3);
          b.shadows.getMatrixAt(i, shadow);
          b.shadows.setMatrixAt(i, shadow.scale(shrink.set(k, k, 1)));
        }
        b.shadows.instanceMatrix.needsUpdate = true;
      }
      const m = s.meltNow;
      // Sugar: the badges shrink away as the slab under them goes, the title and the slab cut away in their own shaders,
      // and drawn no more once gone.
      const badge = Math.max(1 - THREE.MathUtils.smoothstep(m, 0.15, 0.7), 1e-3);
      for (const item of b.badges) item.pivot.scale.multiplyScalar(badge);
      if (m >= 0.999) {
        b.title.scale.multiplyScalar(1e-3);
        b.place.fade.value = 0;
      }
      // The weekdays and December's first days, faint on the slab, and whatever else the hub stands on the month (the
      // page's buttons and countdown) leave with the slab; the floor, the motes and the far lights round it as the water
      // closes over.
      const mine = new Set<THREE.Object3D>([b.bodies, b.shadows, b.place.slab, b.title, b.place.badgeGroup, ...b.tiles.map((t) => t.pivot)]);
      if (s.clouds) mine.add(s.clouds.ink.mesh).add(s.clouds.thanks.mesh);
      const onMonth = b.group.children.filter((c) => !mine.has(c));
      const round = b.group.parent ? b.group.parent.children.filter((c) => c !== b.group) : [];
      hideWhile(onMonth, m > 0.3);
      hideWhile(round, s.water > 0.6);
    };
    const hideWhile = (objects: THREE.Object3D[], hide: boolean) => {
      for (const object of objects) {
        if (hide) {
          if (!s.hidden.has(object)) s.hidden.set(object, object.visible);
          object.visible = false;
        } else if (s.hidden.has(object)) {
          object.visible = s.hidden.get(object)!;
          s.hidden.delete(object);
        }
      }
    };

    // A click on a day starts it from there; a press that moves is the turn of the month, not a click.
    const el = gl.domElement;
    const caster = new THREE.Raycaster();
    const ndc = new THREE.Vector2();
    let press: null | { id: number; x: number; y: number; t: number } = null;
    const down = (e: PointerEvent) => {
      if (e.pointerType === "mouse" && e.button !== 0) return;
      press = { id: e.pointerId, x: e.clientX, y: e.clientY, t: performance.now() };
    };
    const up = (e: PointerEvent) => {
      const p = press;
      press = null;
      if (!p || p.id !== e.pointerId || s.T > 0) return;
      if (Math.hypot(e.clientX - p.x, e.clientY - p.y) > TAP.move || (performance.now() - p.t) / 1000 > TAP.time) return;
      const rect = el.getBoundingClientRect();
      ndc.set(((e.clientX - rect.left) / rect.width) * 2 - 1, -((e.clientY - rect.top) / rect.height) * 2 + 1);
      caster.setFromCamera(ndc, camera);
      const faces = built.tiles.filter((t) => t.face.visible).map((t) => t.face);
      const hit = caster.intersectObjects(faces, false)[0];
      if (!hit) return;
      const index = built.tiles.findIndex((t) => t.face === hit.object);
      if (index >= 0) start(index);
    };
    el.addEventListener("pointerdown", down);
    window.addEventListener("pointerup", up);

    if (process.env.NODE_ENV !== "production") Object.assign(globalThis, { __ink: { start, state: s } });

    return () => {
      el.removeEventListener("pointerdown", down);
      window.removeEventListener("pointerup", up);
      delete finaleHook.tile;
      delete finaleHook.frame;
      delete finaleActions.dissolve;
      delete finaleActions.again;
      delete finaleActions.gone;
      delete finaleActions.dissolveLabel;
      delete finaleActions.hint;
      soluble.restore();
      for (const [object, visible] of s.hidden) object.visible = visible;
      s.hidden.clear();
      if (s.clouds) {
        built.group.remove(s.clouds.ink.mesh, s.clouds.thanks.mesh);
        s.clouds.ink.dispose();
        s.clouds.thanks.dispose();
        s.clouds = null;
      }
      s.T = 0;
      s.dir = 0;
      s.gone.fill(0);
      s.meltNow = 0;
    };
  }, [built, camera, gl, start]);
  useEffect(() => () => deep.dispose(), [deep]);

  const scratch = useMemo(() => ({ q: new THREE.Quaternion(), v: new THREE.Vector3(), month: new THREE.Vector3() }), []);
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

    // The water, in softly over the sky; the tiles one after another; then the sugar.
    const water = (s.water = ease(T / WATER));
    built.group.getWorldPosition(scratch.month);
    deep.update(water, camera.position, scratch.month);
    wash(water * 0.45);
    for (let i = 0; i < s.gone.length; i++) {
      s.gone[i] = clamp01((T - s.starts[i]) / CHAIN.each);
      if (s.dir === 1 && !s.bloomed[i] && T > s.starts[i]) {
        s.bloomed[i] = true;
        bloom(0.75 + Math.random() * 0.3, built.tiles[i].home.x / 5);
      }
    }
    s.meltNow = T > 0 ? clamp01((T - s.melt) / MELT) : 0;

    // The ink: let go as each tile starts, gathered and cleared at the end, put away quickly when it all comes back.
    const c = s.clouds;
    if (!c) return;
    s.fade += ((s.dir === -1 ? 0 : 1) - s.fade) * (1 - Math.exp(-dt * 3));
    const u = c.ink.u;
    u.now.value = T;
    u.dt.value = Math.abs(step);
    u.swirl.value = ease((T - s.swirl) / 4);
    u.clear.value = ease((T - s.swirl - 1.5) / 10);
    u.melt.value = s.meltNow;
    const words = ease((T - s.words) / 7);
    u.message.value = words;
    u.fade.value = s.fade;
    // The eye and the camera's right and up, in the month's own frame.
    const group = built.group;
    group.updateMatrixWorld();
    group.getWorldQuaternion(scratch.q).invert();
    u.eye.value.copy(camera.position);
    group.worldToLocal(u.eye.value);
    u.camRight.value.set(1, 0, 0).applyQuaternion(camera.quaternion).applyQuaternion(scratch.q);
    u.camUp.value.set(0, 1, 0).applyQuaternion(camera.quaternion).applyQuaternion(scratch.q);
    c.ink.mesh.visible = T > 0;
    if (T > 0 && step !== 0) gl.compute(c.ink.update);
    // The thanks turned square to the eye wherever the month has drifted or been turned to, and the wisps off it with it.
    c.thanks.mesh.quaternion.copy(scratch.q).multiply(camera.quaternion);
    u.thanksRight.value.set(1, 0, 0).applyQuaternion(c.thanks.mesh.quaternion);
    u.thanksUp.value.set(0, 1, 0).applyQuaternion(c.thanks.mesh.quaternion);
    u.thanksOut.value.set(0, 0, 1).applyQuaternion(c.thanks.mesh.quaternion);
    c.thanks.update(words);
  });

  return <primitive object={deep.group} />;
}
