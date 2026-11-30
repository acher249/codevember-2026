/* eslint-disable @typescript-eslint/no-explicit-any -- TSL's node types do not model every operator. */

import { useFrame, useThree } from "@react-three/fiber";
import { useEffect, useMemo, useRef } from "react";
import * as THREE from "three/webgpu";
import { Fn, abs, exp, float, positionWorld, smoothstep, texture, uniform, uv, vec2, vec3, vec4 } from "three/tsl";
import { fractal, noise } from "./noise";
import type { CalendarBuilt } from "../../shared/hub/spaces/calendar";
import { finaleHook } from "../../shared/hub/spaces/calendar";
import { finaleActions } from "../../shared/hub/hub/state";
import { useDispose } from "../../shared/engine/dispose";
import { lightHub } from "../../shared/hub/budget";
import { textPoints, textTexture } from "../calendar/build";
import { buildField, LATE, MARGIN, type Field } from "./field";
import { buildAir } from "./air";
import { buildSmoke, buildSparks } from "./fire";
import { release, useFire, whoosh } from "./sound";

// Ember: the hub's own calendar burns. A click anywhere on it lights it there (Dissolve, its bottom left corner);
// a ragged front runs out across the month, every face toasting, charring and curling just ahead of a white-hot line and
// then gone, the tiles' bodies blackening and crumbling after them, then the title and the badges, the slab and its frame.
// Sparks and glowing flakes of ash go up from the edge, and the fire's flickering light falls on what is left as the
// world darkens round it. When all of it has burned, the thanks is left in the dark where the month was, written in
// embers, slowly cooling; clicked, it burns away too. Then, after a while or at a click on the dark, the fire runs
// backward to where it was lit and gives the hub back exactly.

const TILE = { w: 1, h: 1.25, d: 0.3 };
const FACE = { w: 0.97, h: 1.22 };
// Running the fire back, this many times as fast as it went.
const BACK = 3.5;

const LINES = [
  { text: "Thanks for following along", size: 0.22, weight: 800 },
  { text: "30 days, 30 worlds. See you next November.", size: 0.075, weight: 600, family: "body" as const }
];
// The thanks, in the month's units, standing where the month was.
const THANKS = { w: 8.6, h: 2.15, z: -0.05 };
// Once everything has burned, a fuse runs along each line from the left, this far across the plane a second, the second
// line this long after the first.
const FUSE = { speed: 0.36, start: 0.08, second: 0.7 };
// Where the second line ends and the first begins, from the bottom of the plane (as textTexture lays them out).
const SPLIT = 0.417;
// The thanks burning once clicked: how fast its line runs, and how far round it (in screen pixels) a click still counts.
const ASH = { speed: 1.5, reach: 48 };
const fuseAt = (u: number, second: boolean, fuse: number) => (fuse - (second ? FUSE.second : 0)) * FUSE.speed + FUSE.start - u;

// The thanks, written in embers once the month has burned: a fuse runs along each line, the letters catching white hot
// behind it and cooling to a deep breathing orange that never goes out, glinting unevenly through each stroke, with a
// glow round them; and where the pointer passes, as if blown on, they flare up again.
function buildThanks(fire: Field) {
  // On a phone (a light hub, budget.ts) at half the size each way, a quarter of the memory, and half the taps round each
  // letter for its glow: a few hundred pixels across there, it reads the same.
  const light = lightHub();
  const words = light ? textTexture(LINES, 1024, 256) : textTexture(LINES, 2048, 512);
  const taps = light ? 6 : 8;
  // The wider glow nearer in there, so too few taps never show as ghost copies of the words.
  const spread = light ? 0.5 : 1;
  const fuse = uniform(-10);
  // The pointer over the plane, in the month's units (x, y), and how hard it is blowing (z).
  const breath = uniform(new THREE.Vector3(0, 0, 0));
  // Where it was clicked, in the month's units (x, y), when (z), and whether it has been (w).
  const ash = uniform(new THREE.Vector4(0, 0, 0, 0));
  const material = new THREE.MeshBasicNodeMaterial({ transparent: true, depthWrite: false, blending: THREE.AdditiveBlending });
  material.fog = false;
  material.colorNode = Fn(() => {
    const p = uv() as any;
    const ink = texture(words, p).a as any;
    let halo: any = float(0);
    let wide: any = float(0);
    for (let k = 0; k < taps; k++) {
      const a = (k / taps) * Math.PI * 2;
      halo = halo.add(texture(words, p.add(vec2(Math.cos(a) * 0.005, Math.sin(a) * 0.02))).a);
      wide = wide.add(texture(words, p.add(vec2(Math.cos(a + 0.4) * 0.018 * spread, Math.sin(a + 0.4) * 0.072 * spread))).a);
    }
    halo = halo.div(taps);
    wide = wide.div(taps);
    const q = fire.toGroup.mul(vec4(positionWorld, 1)).xy as any;
    // How long since the fuse passed here, in plane widths: negative still to come.
    const second = p.y.lessThan(SPLIT) as any;
    const along = p.x.add(noise(q.mul(6)).mul(0.012)) as any;
    const lit = fuse.sub(second.select(float(FUSE.second), float(0))).mul(FUSE.speed).add(FUSE.start).sub(along) as any;
    const shown = smoothstep(0, 0.012, lit) as any;
    const flash = exp(lit.max(0).mul(-7)) as any;
    const cool = float(0.62).add(exp(lit.max(0).mul(-2.2)).mul(0.45)) as any;
    const breathe = noise(q.mul(0.9), fire.clock.mul(0.3)).mul(0.16).add(1) as any;
    const grain = noise(q.mul(22), fire.clock.mul(0.7)).mul(0.3).add(0.85) as any;
    const glint = smoothstep(0.45, 0.8, noise(q.mul(9), fire.clock.mul(1.3))).mul(0.3) as any;
    const b = breath as any;
    const blown = exp(q.sub(b.xy).dot(q.sub(b.xy)).mul(-1.6)).mul(b.z) as any;
    // Clicked, the thanks burns too, from where it was clicked: the letters flaring white-gold as the ragged line comes, a
    // glow running along it through the dark, and behind it a last red smoulder going out.
    const c = ash as any;
    const fromClick = q.sub(c.xy).length() as any;
    const ragged = fractal(q.mul(2.6)).mul(0.4).mul(fromClick.div(0.8).clamp(0, 1)) as any;
    const burnt = c.w.greaterThan(0.5).select(fire.clock.sub(c.z).max(0).mul(ASH.speed).sub(fromClick).add(ragged), float(-1e4)) as any;
    const flare = smoothstep(-0.22, 0, burnt).mul(burnt.lessThan(0).select(float(1), float(0))) as any;
    const smoulder = burnt.greaterThan(0).select(exp(burnt.mul(-4)), float(0)) as any;
    const line = exp(abs(burnt).mul(-9)) as any;
    const heat = cool.mul(breathe).mul(grain).add(glint).add(blown.mul(0.5)).add(flash.mul(0.6)).add(flare.mul(0.7)) as any;
    const there = burnt.lessThan(0).select(float(1), float(0)) as any;
    const rgb = fire
      .ramp(heat.min(1))
      .mul(ink.mul(heat.mul(3.2)).mul(there))
      .add(vec3(1, 0.9, 0.7).mul(ink.mul(flash.add(flare.mul(flare)).mul(2.5)).mul(there)))
      .add(fire.ramp(heat.mul(0.6)).mul(halo.mul(0.8)).mul(there))
      .add(vec3(0.95, 0.24, 0.04).mul(wide.mul(heat.mul(0.4)).mul(breathe)).mul(there))
      .add(vec3(0.8, 0.12, 0.02).mul(ink.mul(smoulder).mul(1.2)))
      .add(vec3(1.0, 0.5, 0.12).mul(line.mul(halo.mul(0.9).add(wide.mul(0.5)).add(0.04)))) as any;
    return vec4(rgb.mul(shown), 1);
  })() as any;
  const geometry = new THREE.PlaneGeometry(THANKS.w, THANKS.h);
  const mesh = new THREE.Mesh(geometry, material);
  mesh.renderOrder = 4;
  // Points on the letters, in the plane's own units, for embers to lift off.
  const points = textPoints(LINES, 1400, THANKS.w);
  return { mesh, geometry, material, words, points, fuse, breath, ash };
}

// Each swap belongs to one of the warm-up's steps (below).
type Swap = { mesh: THREE.Mesh; was: THREE.Material | THREE.Material[]; now: THREE.Material | THREE.Material[]; step: number; geometry?: [THREE.BufferGeometry, THREE.BufferGeometry] };
// The warm-up, over the first frames after this mounts: step by step, each putting the next part of the calendar into its
// burning materials (as yet looking exactly as before, no fire being lit), then the fire's own things at no size, each
// step held until it has truly been drawn twice (behind the loader the calendar may be hidden, or its frames held), then
// everything as the hub had it. So every shader the first fire needs is built here, through the hub's own passes, and the
// fire only changes what is already built. A step never drawn is given up after `patience` frames.
const WARM = { steps: 5, done: 100, patience: 240 };
const CORNERS = [
  [-1, -1],
  [1, -1],
  [-1, 1],
  [1, 1]
];

// Mounted with the other versions behind the loader and kept (codevember-hub/spaces/finale.tsx): built and warmed at once
// whether picked or not, then calling `onWarm`; only while `active` does it touch the calendar, listen, sound or draw.
export default function Ember({ built, active, onWarm }: { built: CalendarBuilt; active: boolean; onWarm: () => void }) {
  const dom = useThree((state) => state.gl.domElement);
  const camera = useThree((state) => state.camera);

  const made = useMemo(() => {
    const fire = buildField();
    // Fewer on a phone or a slow machine, as the hub itself goes lighter there (budget.ts).
    const sparks = buildSparks(fire, lightHub() ? 1500 : 3000);
    const smoke = buildSmoke(fire, lightHub() ? 24 : 50);
    const thanks = buildThanks(fire);
    const air = buildAir(fire);
    // The world going dark round the fire: a sphere round the eye, over the sky and behind everything else.
    const darkness = uniform(0);
    const nightMaterial = new THREE.MeshBasicNodeMaterial({ side: THREE.BackSide, transparent: true, depthWrite: false });
    nightMaterial.fog = false;
    nightMaterial.colorNode = vec4(0.014, 0.009, 0.007, darkness) as any;
    const night = new THREE.Mesh(new THREE.SphereGeometry(30, 32, 16), nightMaterial);
    nightMaterial.name = "ember-night";
    thanks.material.name = "ember-thanks";
    sparks.material.name = "ember-sparks";
    smoke.material.name = "ember-smoke";
    air.materials.forEach((m, i) => (m.name = `ember-air-${i}`));
    night.frustumCulled = false;
    night.renderOrder = -9;
    // The calendar's materials set burning, made at mount and built in the warm-up.
    const swaps: Swap[] = [];
    const curled = new THREE.PlaneGeometry(FACE.w, FACE.h, 14, 18);
    const disposables = [
      sparks.geometry,
      sparks.material,
      smoke.geometry,
      smoke.material,
      thanks.geometry,
      thanks.material,
      thanks.words,
      air.geometry,
      ...air.materials,
      night.geometry,
      nightMaterial,
      curled,
      { dispose: () => swaps.forEach((s) => (Array.isArray(s.now) ? s.now : [s.now]).forEach((m) => m.dispose())) }
    ];
    return { fire, sparks, smoke, thanks, air, darkness, night, swaps, curled, disposables };
  }, []);
  useDispose(...made.disposables);
  const play = useFire();
  const sound = useRef(play);
  sound.current = play;
  const warmed = useRef(onWarm);
  warmed.current = onWarm;
  // What the warm-up needs from the effect below: putting the calendar's parts into their burning materials and back, and
  // showing the fire's own things.
  const tools = useRef<{ apply: (step: number) => void; show: (how: "on" | "tiny" | "off") => void } | null>(null);

  const state = useRef({ active: false, going: 1, clock: 0, ended: false, endedAt: Infinity, ashAt: Infinity, warm: 0, embers: 0, blow: 0, words: 1, fit: 1, tx: 0, ty: 0 });

  useEffect(() => {
    const s = state.current;
    const { fire, sparks, smoke, thanks, air, darkness, night, swaps, curled } = made;
    const { group, tiles, place } = built;
    group.add(thanks.mesh, ...air.meshes);
    const lights: { light: THREE.Light; intensity: number }[] = [];
    (built as unknown as { lights?: THREE.Object3D }).lights?.traverse((o) => {
      if ((o as THREE.Light).isLight) lights.push({ light: o as THREE.Light, intensity: (o as THREE.Light).intensity });
    });
    const hint = "Hover a day · drag to turn the month · click anywhere on the month to set it alight";
    const HINTS = {
      burning: "Click the month again to light another fire",
      ended: "Thank you · move over the embers · click them to let them go",
      back: "The month comes back"
    };

    if (!swaps.length) {
      const add = (step: number, mesh: THREE.Mesh, now: THREE.Material | THREE.Material[], geometry?: THREE.BufferGeometry) => swaps.push({ mesh, was: mesh.material, now, step, geometry: geometry ? [mesh.geometry, geometry] : undefined });
      for (const tile of tiles) {
        const m = fire.alight(tile.face.material as THREE.Material, LATE.face, { four: true });
        fire.curl(m, LATE.face, FACE.w, FACE.h);
        add(0, tile.face, m, curled);
      }
      add(1, built.bodies, fire.alight(built.bodies.material as THREE.Material, LATE.body, { lit: true, double: true }));
      add(1, built.shadows, fire.alight(built.shadows.material as THREE.Material, LATE.body, { four: true }));
      add(2, place.slab, fire.alight(place.slab.material as THREE.Material, LATE.slab, { lit: true }));
      add(2, place.frame, fire.alight(place.frame.material as THREE.Material, LATE.frame, { lit: true }));
      for (const printed of [place.header, place.next]) if ((printed as THREE.Mesh).isMesh) add(2, printed as THREE.Mesh, fire.alight((printed as THREE.Mesh).material as THREE.Material, LATE.slab, { four: true }));
      const [face, side] = built.title.material as THREE.Material[];
      add(3, built.title, [fire.alight(face, LATE.title), fire.alight(side, LATE.title, { lit: true, double: true })]);
      let mark: THREE.Material | null = null;
      for (const badge of built.badges) {
        add(3, badge.body, fire.alight(badge.body.material as THREE.Material, LATE.title, { lit: true, double: true }));
        const markMesh = badge.pivot.children.find((c) => c !== badge.body) as THREE.Mesh | undefined;
        if (markMesh) {
          mark ??= fire.alight(markMesh.material as THREE.Material, LATE.title, { lit: true, double: true });
          add(3, markMesh, mark);
        }
      }
    }
    // Up to and including `step` burning, the rest as the hub had them.
    const apply = (step: number) => {
      for (const swap of swaps) {
        const burning = swap.step <= step;
        swap.mesh.material = burning ? swap.now : swap.was;
        if (swap.geometry) swap.mesh.geometry = swap.geometry[burning ? 1 : 0];
      }
    };
    // The fire's own things: drawn for real, at no size (warming), or not at all.
    const extras = [thanks.mesh, ...air.meshes, night];
    // Never culled: warmed at no size wherever the month's middle is, which on a phone may be out of view; and as drawn
    // for real, each covers the month anyway.
    for (const mesh of [...extras, sparks.mesh, smoke.mesh]) mesh.frustumCulled = false;
    const show = (how: "on" | "tiny" | "off") => {
      for (const mesh of [...extras, sparks.mesh, smoke.mesh]) mesh.visible = how !== "off";
      for (const mesh of extras) if (how === "tiny") mesh.scale.setScalar(1e-4);
      if (how === "on") night.scale.setScalar(1);
    };
    show("off");
    // Everything as the hub had it.
    const restore = () => {
      apply(-1);
      show("off");
      s.active = false;
      s.clock = 0;
      s.ended = false;
      s.endedAt = Infinity;
      s.going = 1;
      for (const f of fire.list) f.lit = false;
      for (const u of fire.fires) u.value.set(0, 0, 0, 0);
      fire.clock.value = 0;
      fire.blaze.value = 0;
      thanks.fuse.value = -10;
      thanks.ash.value.set(0, 0, 0, 0);
      s.ashAt = Infinity;
      s.words = 1;
      darkness.value = 0;
      for (const { light, intensity } of lights) light.intensity = intensity;
      sparks.clear();
      smoke.clear();
      finaleActions.hint = hint;
    };
    tools.current = { apply, show };
    // (Outside production, for a test to look in.)
    if (process.env.NODE_ENV !== "production") (window as unknown as { __ember?: unknown }).__ember = { swaps, state: s, fire, made };
    // Waiting, built and warmed, for its turn: nothing more.
    if (!active) return () => void group.remove(thanks.mesh, ...air.meshes);
    finaleActions.dissolveLabel = "Dissolve";
    finaleActions.hint = hint;
    finaleActions.words = () => (s.active ? s.words : 1);

    const ignite = (x: number, y: number) => {
      if (!s.active) {
        apply(Infinity);
        show("on");
        s.active = true;
        s.clock = 0;
      }
      s.going = 1;
      const slot = fire.list.findIndex((f) => !f.lit);
      if (slot < 0) return;
      // Not twice in the same place: a click on what is already burning only stokes it.
      if (fire.fieldAt(x, y, s.clock) > -0.2) return;
      const f = fire.list[slot];
      Object.assign(f, { x, y, start: s.clock, lit: true });
      fire.fires[slot].value.set(x, y, s.clock, 1);
      whoosh(THREE.MathUtils.clamp(x / 5, -1, 1));
      finaleActions.hint = HINTS.burning;
      // A burst of sparks where it takes.
      const at = new THREE.Vector3();
      for (let k = 0; k < 70; k++) {
        group.localToWorld(at.set(x + (Math.random() - 0.5) * 0.3, y + (Math.random() - 0.5) * 0.3, TILE.d / 2 + 0.05));
        sparks.emit(at.x, at.y, at.z, k % 4 === 0, 1.6);
      }
    };

    // Dissolve: the month's bottom left corner, on the first day of its last week.
    finaleActions.dissolve = () => {
      if (s.active && s.going > 0) return;
      if (s.active) {
        s.going = 1;
        return;
      }
      const first = tiles.reduce((a, t) => (t.home.x + t.home.y < a.home.x + a.home.y ? t : a), tiles[0]);
      ignite(first.home.x - TILE.w * 0.35, first.home.y - TILE.h * 0.35);
    };
    // A day mostly burned (four of nine points over its tile past the front) is no longer hovered; restored, it is again.
    finaleActions.gone = (n) => {
      const tile = tiles.find((t) => t.day.number === n);
      if (!s.active || !tile) return false;
      let burned = 0;
      for (let u = -1; u <= 1; u++) for (let v = -1; v <= 1; v++) if (fire.fieldAt(tile.home.x + u * TILE.w * 0.4, tile.home.y + v * TILE.h * 0.4, s.clock) > LATE.face) burned++;
      return burned >= 4;
    };
    finaleActions.again = () => {
      if (!s.active || s.going < 0) return;
      s.going = -1;
      finaleActions.hint = HINTS.back;
    };
    // With no button to bring it back, the month comes back by itself: once the thanks has shown a while, once it has
    // been clicked away, or when the burnt-out dark is clicked.
    const SHOWN_FOR = 16;

    // A click (not a drag) on the month lights it there; the pointer moving stirs the air.
    const raycaster = new THREE.Raycaster();
    const ndc = new THREE.Vector2();
    const pointer = { ndc: new THREE.Vector2(), seen: false };
    let down: { x: number; y: number } | null = null;
    const toNdc = (event: PointerEvent, out: THREE.Vector2) => {
      const bounds = dom.getBoundingClientRect();
      return out.set(((event.clientX - bounds.left) / bounds.width) * 2 - 1, -((event.clientY - bounds.top) / bounds.height) * 2 + 1);
    };
    const onDown = (event: PointerEvent) => (down = { x: event.clientX, y: event.clientY });
    const onMove = (event: PointerEvent) => {
      toNdc(event, pointer.ndc);
      pointer.seen = true;
    };
    // The thanks' letters, in its plane's units, for knowing where a click on it lands.
    let [left, right, bottom, top] = [Infinity, -Infinity, Infinity, -Infinity];
    for (let k = 0; k < thanks.points.length; k += 2) {
      left = Math.min(left, thanks.points[k]);
      right = Math.max(right, thanks.points[k]);
      bottom = Math.min(bottom, thanks.points[k + 1]);
      top = Math.max(top, thanks.points[k + 1]);
    }
    const corner = new THREE.Vector3();
    const onPlane = new THREE.Plane();
    // A click on or near the written thanks (within ASH.reach pixels of its letters' box on screen) sets it burning there.
    const burnThanks = (event: PointerEvent) => {
      if (!s.active || s.going < 0 || !s.ended || s.ashAt !== Infinity || s.clock - s.endedAt < 0.6) return false;
      const bounds = dom.getBoundingClientRect();
      let [x0, x1, y0, y1] = [Infinity, -Infinity, Infinity, -Infinity];
      for (const [cx, cy] of CORNERS) {
        group.localToWorld(corner.set(s.tx + (cx < 0 ? left : right) * s.fit, s.ty + (cy < 0 ? bottom : top) * s.fit, THANKS.z)).project(camera);
        const px = bounds.left + ((corner.x + 1) / 2) * bounds.width;
        const py = bounds.top + ((1 - corner.y) / 2) * bounds.height;
        [x0, x1, y0, y1] = [Math.min(x0, px), Math.max(x1, px), Math.min(y0, py), Math.max(y1, py)];
      }
      if (event.clientX < x0 - ASH.reach || event.clientX > x1 + ASH.reach || event.clientY < y0 - ASH.reach || event.clientY > y1 + ASH.reach) return false;
      raycaster.setFromCamera(toNdc(event, ndc), camera);
      group.getWorldQuaternion(quaternion);
      onPlane.setFromNormalAndCoplanarPoint(normal.set(0, 0, 1).applyQuaternion(quaternion), group.localToWorld(corner.set(0, 0, THANKS.z)));
      if (!raycaster.ray.intersectPlane(onPlane, corner)) return false;
      group.worldToLocal(corner);
      // Kept on the letters, however generous the box round them.
      const x = THREE.MathUtils.clamp(corner.x, s.tx + left * s.fit, s.tx + right * s.fit);
      const y = THREE.MathUtils.clamp(corner.y, s.ty + bottom * s.fit, s.ty + top * s.fit);
      s.ashAt = s.clock;
      thanks.ash.value.set(x, y, s.clock, 1);
      release(THREE.MathUtils.clamp(x / 4, -1, 1));
      return true;
    };
    const onUp = (event: PointerEvent) => {
      const from = down;
      down = null;
      if (!from || Math.hypot(event.clientX - from.x, event.clientY - from.y) > 6) return;
      if (s.active && s.going < 0) return;
      if (burnThanks(event)) return;
      if (s.active && s.ended) {
        finaleActions.again?.();
        return;
      }
      raycaster.setFromCamera(toNdc(event, ndc), camera);
      const targets: THREE.Object3D[] = tiles.filter((t) => t.face.visible).map((t) => t.face);
      if (place.slab.visible) targets.push(place.slab);
      if (built.title.visible) targets.push(built.title);
      const hit = raycaster.intersectObjects(targets, false)[0];
      if (!hit) return;
      const local = group.worldToLocal(hit.point.clone());
      ignite(local.x, local.y);
    };
    dom.addEventListener("pointerdown", onDown);
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);

    // Each tile, once the calendar has placed it: crumbling as its body burns, and gone once all of it surely has.
    finaleHook.tile = (tile, i) => {
      if (!s.active) return;
      const { x, y } = tile.home;
      const v = fire.fieldAt(x, y, s.clock);
      const k = THREE.MathUtils.smoothstep(v - LATE.body, -0.4, 0.9);
      tile.pivot.scale.multiplyScalar(1 - 0.16 * k);
      tile.pivot.position.z -= 0.14 * k;
      tile.pivot.rotation.z += 0.06 * k * (i % 2 ? 1 : -1);
      let least = Infinity;
      for (const [cx, cy] of CORNERS) least = Math.min(least, fire.fieldAt(x + (cx * TILE.w) / 2, y + (cy * TILE.h) / 2, s.clock));
      if (least > LATE.face + MARGIN) tile.face.visible = false;
      if (least > LATE.body + MARGIN) tile.pivot.scale.setScalar(1e-3);
    };

    const at = new THREE.Vector3();
    const inverse = new THREE.Matrix4();
    const plane = new THREE.Plane();
    const normal = new THREE.Vector3();
    const quaternion = new THREE.Quaternion();
    const hand = { at: new THREE.Vector3(), last: new THREE.Vector3(), local: new THREE.Vector3(), v: new THREE.Vector3(), on: false };
    const stir = { x: 0, y: 0, z: 0, vx: 0, vy: 0, vz: 0, reach: 0.9 };
    // Each frame, after the calendar has done everything: the fire's clock, the dark, the light, what comes off it.
    finaleHook.frame = (b, delta) => {
      if (!s.active) return;
      // (Outside production a test can run the fire faster through window.__emberRate.)
      const rate = process.env.NODE_ENV === "production" ? 1 : ((window as unknown as { __emberRate?: number }).__emberRate ?? 1);
      const real = Math.min(delta, 0.1);
      const dt = real * rate;
      s.clock += dt * (s.going > 0 ? 1 : -BACK);
      if (s.going < 0 && s.clock <= 0) {
        restore();
        sound.current(0, dt, 0);
        return;
      }
      const t = s.clock;
      fire.clock.value = t;
      b.group.updateMatrixWorld();
      night.position.copy(camera.position);
      fire.toGroup.value.copy(inverse.copy(b.group.matrixWorld).invert());
      // Lights the fire was started with and the dark that comes in round it, both run back with the clock.
      const first = Math.min(...fire.list.filter((f) => f.lit).map((f) => f.start));
      const dark = THREE.MathUtils.smoothstep(t - first, 0.5, 8);
      darkness.value = dark * 0.97;
      for (const { light, intensity } of lights) light.intensity = intensity * (1 - 0.8 * dark);

      // The pointer in the air just in front of the month, and how it is moving.
      b.group.getWorldQuaternion(quaternion);
      normal.set(0, 0, 1).applyQuaternion(quaternion);
      plane.setFromNormalAndCoplanarPoint(normal, b.group.localToWorld(at.set(0, 0, TILE.d / 2 + 0.15)));
      raycaster.setFromCamera(pointer.ndc, camera);
      const was = hand.on;
      hand.on = pointer.seen && raycaster.ray.intersectPlane(plane, hand.at) !== null;
      if (hand.on && was && real > 0) hand.v.subVectors(hand.at, hand.last).divideScalar(real).clampLength(0, 12);
      else hand.v.set(0, 0, 0);
      hand.last.copy(hand.at);
      Object.assign(stir, { x: hand.at.x, y: hand.at.y, z: hand.at.z, vx: hand.v.x, vy: hand.v.y, vz: hand.v.z });
      const speed = hand.on ? hand.v.length() : 0;
      s.blow += (Math.min(1, speed * 0.3) - s.blow) * (1 - Math.exp(-real * (speed * 0.3 > s.blow ? 10 : 1.5)));
      b.group.worldToLocal(hand.local.copy(hand.at));
      thanks.breath.value.set(hand.local.x, hand.local.y, s.blow);

      // How much is burning, from points over the tiles, the slab and the title.
      const sx = place.slab.position.x;
      const sy = place.slab.position.y;
      const span = place.slabSpan.value;
      let burning = 0;
      let samples = 0;
      let sumX = 0;
      const band = (e: number) => e > -0.25 && e < 0.35;
      const emitAt = (x: number, y: number, z: number, e: number, flakes: number) => {
        if (!band(e) || s.going < 0) return;
        b.group.localToWorld(at.set(x, y, z));
        if (Math.random() < 0.75) sparks.emit(at.x, at.y, at.z, false);
        if (Math.random() < flakes) sparks.emit(at.x, at.y, at.z, true);
        if (Math.random() < 0.012) smoke.emit(at.x, at.y, at.z, 1);
      };
      for (let k = 0; k < 90; k++) {
        const tile = tiles[(Math.random() * tiles.length) | 0];
        if (!tile.face.visible && tile.pivot.scale.x < 0.01) continue;
        const x = tile.home.x + (Math.random() - 0.5) * TILE.w;
        const y = tile.home.y + (Math.random() - 0.5) * TILE.h;
        const v = fire.fieldAt(x, y, t);
        samples++;
        if (band(v - LATE.face) || band(v - LATE.body)) {
          burning++;
          sumX += x;
        }
        emitAt(x, y, tile.pivot.position.z + TILE.d / 2, v - LATE.face, 0.2);
        emitAt(x, y, tile.pivot.position.z, v - LATE.body, 0.45);
      }
      for (let k = 0; k < 45; k++) {
        const x = sx + (Math.random() - 0.5) * span.x;
        const y = sy + (Math.random() - 0.5) * span.y;
        const v = fire.fieldAt(x, y, t);
        samples++;
        if (band(v - LATE.slab) || band(v - LATE.frame)) {
          burning++;
          sumX += x;
        }
        emitAt(x, y, place.plateFront + 0.02, v - LATE.slab, 0.55);
      }
      const box = place.box;
      const scale = b.title.scale.x;
      for (let k = 0; k < 16; k++) {
        const x = b.title.position.x + (box.min.x + Math.random() * (box.max.x - box.min.x)) * scale;
        const y = b.title.position.y + (box.min.y + Math.random() * (box.max.y - box.min.y)) * scale;
        const v = fire.fieldAt(x, y, t);
        if (band(v - LATE.title)) burning++;
        emitAt(x, y, b.title.position.z, v - LATE.title, 0.35);
      }
      // The page's words under the title, going as the title does.
      let words = 0;
      for (let k = 0; k < 5; k++) {
        const x = b.title.position.x + (box.min.x + ((k + 0.5) / 5) * (box.max.x - box.min.x)) * scale;
        words += 1 - THREE.MathUtils.smoothstep(fire.fieldAt(x, b.title.position.y - 0.25, t) - LATE.title, -0.35, 0.3);
      }
      s.words = words / 5;
      const level = Math.min(1, (burning / Math.max(1, samples)) * 4.5);
      fire.blaze.value = level * (0.75 + 0.25 * Math.sin(t * 17) * Math.sin(t * 7.3 + 1));

      // Done once the frame, the last to go, has surely burned at its far corners; the fuse is lit then.
      let least = Infinity;
      for (const [cx, cy] of CORNERS) least = Math.min(least, fire.fieldAt(sx + (cx * (span.x + 0.3)) / 2, sy + (cy * (span.y + 0.3)) / 2 + (cy > 0 ? 1.4 : 0), t));
      const ended = least > LATE.frame + MARGIN;
      if (ended && s.endedAt === Infinity) {
        s.endedAt = t;
        // Written where the eye is looking, on the month's plane a little above the middle of the view: on a phone the
        // view is close on part of the month, and its middle may be far from the slab's.
        raycaster.setFromCamera(ndc.set(0, 0.06), camera);
        b.group.getWorldQuaternion(quaternion);
        plane.setFromNormalAndCoplanarPoint(normal.set(0, 0, 1).applyQuaternion(quaternion), b.group.localToWorld(at.set(0, 0, THANKS.z)));
        if (raycaster.ray.intersectPlane(plane, at)) {
          b.group.worldToLocal(at);
          s.tx = at.x;
          s.ty = at.y;
        } else {
          s.tx = sx;
          s.ty = sy + 0.2;
        }
      }
      if (ended !== s.ended) {
        s.ended = ended;
        if (s.going > 0) finaleActions.hint = ended ? HINTS.ended : HINTS.burning;
      }
      const fuse = t - s.endedAt;
      thanks.fuse.value = Number.isFinite(fuse) ? fuse : -10;

      // The thanks and the air over the month, where the slab is.
      const tx = Number.isFinite(s.endedAt) ? s.tx : sx;
      const ty = Number.isFinite(s.endedAt) ? s.ty : sy + 0.2;
      // As wide as most of the view at the month's distance, however the month is laid out, up to a little over its own size.
      b.group.getWorldPosition(at);
      const eye = camera as THREE.PerspectiveCamera;
      const across = 2 * camera.position.distanceTo(at) * Math.tan(THREE.MathUtils.degToRad((eye.fov ?? 40) / 2)) * (eye.aspect ?? 1);
      // (In the group's own units, which the page may have scaled.)
      const grown = b.group.getWorldScale(corner).x || 1;
      const fit = Math.min(1.6, (across * ((eye.aspect ?? 1) < 1 ? 0.88 : 0.7)) / grown / THANKS.w);
      thanks.mesh.position.set(tx, ty, THANKS.z);
      thanks.mesh.scale.setScalar(fit);
      Object.assign(s, { fit, tx, ty });
      // How far the thanks has burned at one of its letters, from the click, as the shader has it but for its raggedness.
      const ashed = (x: number, y: number) => (s.ashAt === Infinity ? -1e4 : Math.max(0, t - s.ashAt) * ASH.speed - Math.hypot(x - thanks.ash.value.x, y - thanks.ash.value.y));
      air.place(sx, sy, span.x, span.y, TILE.d / 2 + 0.12);
      // Each drawn only while it can show anything: the thanks once its fuse is lit, the air while something burns.
      thanks.mesh.visible = fuse > 0;
      for (const mesh of air.meshes) mesh.visible = !ended;
      // Embers lifting off the letters: a burst along the fuse as it runs, a few always, more where the pointer blows.
      const points = thanks.points;
      const n = points.length / 2;
      if (s.going > 0 && fuse > 0) {
        s.embers += dt * (8 + s.blow * 90);
        let tries = 0;
        while (s.embers > 1 && tries++ < 60) {
          const p = (Math.random() * n) | 0;
          const px = points[p * 2];
          const py = points[p * 2 + 1];
          const u = px / THANKS.w + 0.5;
          const lit = fuseAt(u, py / THANKS.h + 0.5 < SPLIT, fuse);
          if (lit < 0) continue;
          const x = tx + px * fit;
          const y = ty + py * fit;
          if (ashed(x, y) > -0.1) continue;
          const nearFuse = lit < 0.025;
          const nearHand = s.blow > 0.05 && Math.hypot(x - hand.local.x, y - hand.local.y) < 0.8;
          if (!nearFuse && !nearHand && Math.random() > 0.15) continue;
          s.embers--;
          b.group.localToWorld(at.set(x, y, THANKS.z + 0.03));
          sparks.emit(at.x, at.y, at.z, !nearFuse && Math.random() < 0.6, nearFuse ? 0.9 : 0.35);
        }
        // The fuse itself spits as it goes.
        for (let k = 0; k < 30; k++) {
          const p = (Math.random() * n) | 0;
          const lit = fuseAt(points[p * 2] / THANKS.w + 0.5, points[p * 2 + 1] / THANKS.h + 0.5 < SPLIT, fuse);
          if (lit < 0 || lit > 0.02 || ashed(tx + points[p * 2] * fit, ty + points[p * 2 + 1] * fit) > -0.1) continue;
          b.group.localToWorld(at.set(tx + points[p * 2] * fit, ty + points[p * 2 + 1] * fit, THANKS.z + 0.03));
          sparks.emit(at.x, at.y, at.z, false, 0.8);
        }
      } else s.embers = 0;
      // The thanks burning away: its letters going up in sparks and flakes all along the line.
      let ashing = 0;
      if (s.going > 0 && s.ashAt !== Infinity) {
        for (let k = 0; k < 160; k++) {
          const p = (Math.random() * n) | 0;
          const x = tx + points[p * 2] * fit;
          const y = ty + points[p * 2 + 1] * fit;
          const e = ashed(x, y);
          if (e < -0.2 || e > 0.3) continue;
          ashing++;
          b.group.localToWorld(at.set(x, y, THANKS.z + 0.03));
          sparks.emit(at.x, at.y, at.z, Math.random() < 0.45, 0.7 + Math.random() * 0.6);
        }
      }

      sparks.update(dt, t, hand.on ? stir : undefined);
      smoke.update(dt, t);
      const writing = fuse > 0 && fuse < 3.5 ? 0.3 : 0;
      const gone = s.ashAt !== Infinity && ashing === 0 && t - s.ashAt > 1;
      if (s.going > 0 && ((gone && t - s.ashAt > 3.5) || (s.ashAt === Infinity && fuse > SHOWN_FOR))) finaleActions.again?.();
      const embers = gone ? 0.02 : 0.05 + s.blow * 0.3;
      sound.current(s.going > 0 ? Math.max(level, writing, Math.min(0.8, ashing / 40), ended ? embers : 0) : 0, dt, THREE.MathUtils.clamp(burning ? sumX / burning / 5 : 0, -1, 1));
    };

    const tile = finaleHook.tile;
    const frame = finaleHook.frame;
    const actions = { ...finaleActions };
    // Handed on, or gone: the calendar back whole at once, quiet, and no longer listening. Only what is still this
    // version's is let go, the next version having perhaps set its own already.
    return () => {
      if (s.active) restore();
      if (s.warm >= WARM.done) {
        apply(-1);
        show("off");
      }
      sound.current(0, 0, 0);
      group.remove(thanks.mesh, ...air.meshes);
      dom.removeEventListener("pointerdown", onDown);
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      if (finaleHook.tile === tile) delete finaleHook.tile;
      if (finaleHook.frame === frame) delete finaleHook.frame;
      for (const key of ["dissolve", "again", "gone", "dissolveLabel", "hint", "words"] as const) if (finaleActions[key] === actions[key]) delete finaleActions[key];
    };
  }, [built, made, dom, camera, active]);

  // The warm-up (WARM above), from mount, picked or not; then `onWarm`. Cut short by a fire lit first.
  const warmth = useRef({ step: -1, drawn: 0, frames: 0, probe: null as THREE.Object3D | null });
  useFrame(() => {
    const s = state.current;
    const t = tools.current;
    const w = warmth.current;
    if (!t || s.warm >= WARM.done) return;
    const finish = () => {
      if (w.probe) w.probe.onAfterRender = () => {};
      w.probe = null;
      s.warm = WARM.done;
      // (Outside production, when it finished and how many frames it took, for a test to read.)
      if (process.env.NODE_ENV !== "production") (window as unknown as { __emberWarm?: unknown }).__emberWarm = { at: performance.now(), step: w.step, frames: w.frames };
      warmed.current();
    };
    if (s.active) return finish();
    // Whatever the calendar hides as it stands (behind the loader, before it has come out of the page), drawn at no size.
    for (const tile of built.tiles) tile.face.visible = true;
    if (!built.title.visible) {
      built.title.visible = true;
      built.title.scale.setScalar(1e-4);
    }
    if (w.step !== s.warm) {
      w.step = s.warm;
      w.drawn = w.frames = 0;
      if (w.probe) w.probe.onAfterRender = () => {};
      if (s.warm < WARM.steps - 1) t.apply(s.warm);
      else t.show("tiny");
      w.probe = s.warm < WARM.steps - 1 ? (made.swaps.find((swap) => swap.step === s.warm)?.mesh ?? null) : made.thanks.mesh;
      if (w.probe) w.probe.onAfterRender = () => void w.drawn++;
    }
    if (w.drawn < 2 && ++w.frames < WARM.patience && w.probe) return;
    if (++s.warm < WARM.steps) return;
    t.apply(-1);
    t.show("off");
    finish();
  });

  return (
    <>
      <primitive object={made.night} />
      <primitive object={made.sparks.mesh} />
      <primitive object={made.smoke.mesh} />
    </>
  );
}
