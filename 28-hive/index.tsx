"use client";

import { useFrame, useThree } from "@react-three/fiber";
import { useEffect, useMemo, useRef } from "react";
import * as THREE from "three/webgpu";
import { cameraTaken, orbitControls, orbitPoint, useGrabbable } from "../shared/engine/controls";
import { useDispose } from "../shared/engine/dispose";
import { airTint, focusBlur, focusDistance } from "../shared/engine/Post";
import { dismissPrompt } from "../shared/engine/prompt";
import { narrowScreen, useQuality } from "../shared/engine/quality";
import { loadRetried, suspendRetried } from "../shared/engine/retry";
import { useSettingAction } from "../shared/engine/settings";
import { useMusic } from "../shared/engine/sound";
import { StudioEnvironment } from "../shared/engine/studio";
import type { DayDefinition } from "../shared/engine/types";
import { followPrompt } from "../shared/ui/Follow";
import { shareResult } from "../shared/ui/Share";
import { Air } from "./air";
import { buildBees } from "./bees";
import { buildComb, cellAt, COMB } from "./comb";
import { buildHoney } from "./honey";
import { buildKnife } from "./knife";
import { lighting } from "./light";
import { buildSetting, type Scans } from "./setting";
import { crackle, plop, useSwarm } from "./sound";

// A frame of capped honey standing over a tray on a bench in the apiary, the low sun behind it so the wax glows, bees
// crawling all over it. Drag the hot knife across the comb and the caps come away under it; the honey wells out of the
// open cells, runs down the face, gathers on the bottom bar and falls in long strings that coil into the tray.
// Centimetres; the comb's middle at the origin, its face toward +z.

// Close in at the right, the eye just off the comb's face, looking along it: bees large in front, the cells running away.
// The owner's two tracks, played in turn.
const MUSIC = ["/codevember/music/daytime-flower-garden.mp3", "/codevember/music/ancient-world-greek.mp3"];

const START = new THREE.Vector3(27.5, -2.4, 7.1);
const TARGET = new THREE.Vector3(15.7, -1.1, 0);
const FOV = 34;
// On an upright phone the same line of sight, wider, lower and further back until the whole comb spans the narrow frame,
// with the strings falling into the tray under it.
const PHONE_FOV = 50;
function phoneView() {
  const aspect = typeof window === "undefined" ? 390 / 844 : Math.min(0.75, window.innerWidth / window.innerHeight);
  const target = new THREE.Vector3(TARGET.x * 0.3, TARGET.y - 6, TARGET.z);
  const away = START.clone().sub(TARGET);
  const eye = new THREE.PerspectiveCamera(PHONE_FOV, aspect, 1, 1000);
  const corner = new THREE.Vector3();
  const fits = () => [-1, 1].every((sx) => [-1, 1].every((sy) => Math.abs(corner.set((sx * COMB.width) / 2, (sy * COMB.height) / 2, 0).project(eye).x) < 0.98));
  for (let k = 1; k < 6; k += 0.05) {
    eye.position.copy(target).addScaledVector(away, k);
    eye.lookAt(target);
    eye.updateMatrixWorld();
    if (fits()) break;
  }
  return { position: eye.position.toArray() as [number, number, number], target: target.toArray() as [number, number, number], fov: PHONE_FOV, back: eye.position.distanceTo(target) - START.distanceTo(TARGET) };
}
const PHONE_VIEW = phoneView();
// A phone, for what it cannot afford: the same test as the engine's for its framing, and a coarse pointer.
const PHONE = narrowScreen() && window.matchMedia("(pointer: coarse)").matches;
// How wide a stroke of the knife takes the caps off.
const CUT = 1.25;
const AIR_TINT = new THREE.Color("#d8c8b4");

function useScans(): Scans {
  const files = ["kitchen_wood_diff_2k.jpg", "kitchen_wood_nor_gl_1k.jpg", "kitchen_wood_rough_1k.jpg", "wood_table_worn_diff_2k.jpg", "wood_table_worn_nor_gl_1k.jpg", "wood_table_worn_rough_1k.jpg"];
  const urls = files.map((f) => `/assets/28-hive/${f}`);
  const loaded = suspendRetried(() => Promise.all(urls.map((url) => loadRetried(new THREE.TextureLoader(), url))), ["hive", ...urls]);
  loaded.forEach((t, i) => {
    t.wrapS = t.wrapT = THREE.RepeatWrapping;
    t.colorSpace = i % 3 === 0 ? THREE.SRGBColorSpace : THREE.NoColorSpace;
    t.anisotropy = 8;
    t.needsUpdate = true;
  });
  const [pine, pineNormal, pineRough, bench, benchNormal, benchRough] = loaded;
  return { pine, pineNormal, pineRough, bench, benchNormal, benchRough };
}

function Scene() {
  const { tier } = useQuality();
  const startTier = useRef(tier).current;
  const low = startTier === "low";
  const camera = useThree((state) => state.camera) as THREE.PerspectiveCamera;
  const scene = useThree((state) => state.scene);
  const gl = useThree((state) => state.gl) as unknown as THREE.WebGPURenderer;
  const scans = useScans();
  const l = useMemo(() => lighting(), []);
  const comb = useMemo(() => buildComb(l), [l]);
  const setting = useMemo(() => buildSetting(l, scans, low), [l, scans, low]);
  const honey = useMemo(() => buildHoney(l, comb, low && PHONE), [l, comb, low]);
  const bees = useMemo(() => buildBees(l, low ? 200 : 420, low ? 18 : 40, low && PHONE, low ? 40 : 80, PHONE ? 30 : low ? 60 : 100), [l, low]);
  const knife = useMemo(() => buildKnife(), []);
  useDispose(...comb.geometries, ...comb.materials, ...comb.textures, ...setting.geometries, ...setting.materials, ...honey.geometries, ...honey.materials, ...honey.textures, ...bees.geometries, ...bees.materials, ...knife.geometries, ...knife.materials);

  // The sun low behind the comb, and a soft warm bounce in front of it (the bees' shadows fall on the comb from it).
  const lights = useMemo(() => {
    const sun = new THREE.DirectionalLight(0xffffff, 1);
    sun.color.copy(l.sun.value);
    sun.position.copy(l.toSun.value).multiplyScalar(200);
    sun.target.position.set(0, -6, 0);
    sun.castShadow = true;
    // On Low, the bees cast none (their alpha-cut fur is most of the shadow pass) and the map is half the size.
    sun.shadow.mapSize.setScalar(low && PHONE ? 1024 : 2048);
    const sc = sun.shadow.camera as THREE.OrthographicCamera;
    sc.left = sc.bottom = -45;
    sc.right = sc.top = 45;
    sc.near = 100;
    sc.far = 320;
    sun.shadow.bias = -0.0004;
    sun.shadow.normalBias = 0.03;
    sun.shadow.radius = 3;
    const bounce = new THREE.DirectionalLight("#ffd7a8", 0.55);
    bounce.position.set(40, 45, 90);
    bounce.target.position.set(0, -4, 0);
    bounce.castShadow = !low;
    bounce.shadow.mapSize.set(2048, 2048);
    const bc = bounce.shadow.camera as THREE.OrthographicCamera;
    bc.left = bc.bottom = -30;
    bc.right = bc.top = 30;
    bc.near = 40;
    bc.far = 200;
    bounce.shadow.bias = -0.0003;
    bounce.shadow.normalBias = 0.02;
    bounce.shadow.radius = 4;
    const fill = new THREE.HemisphereLight("#b9c6da", "#3a2614", 0.3);
    return { sun, bounce, fill };
  }, [l, low]);
  useDispose(lights.sun, lights.bounce, lights.fill);

  const state = useRef({
    time: 0,
    cutting: false,
    last: null as THREE.Vector2 | null,
    hover: null as THREE.Vector3 | null,
    lifting: [] as number[],
    torn: new Uint8Array(4000),
    cut: 0,
    nextCrackle: 0,
    landed: 0,
    earned: false,
    shown: 0,
    point: new THREE.Vector3(),
    knifeAt: new THREE.Vector3(),
    knifeDown: 0
  });
  const scratch = useMemo(() => ({ plane: new THREE.Plane(new THREE.Vector3(0, 0, 1), -0.05), ray: new THREE.Ray(), hit: new THREE.Vector3(), a: new THREE.Vector2(), b: new THREE.Vector2(), caster: new THREE.Raycaster(), ndc: new THREE.Vector2(), basis: new THREE.Matrix4(), x: new THREE.Vector3(), y: new THREE.Vector3(), z: new THREE.Vector3() }), []);
  const onFace = (ray: THREE.Ray, out: THREE.Vector3) => {
    const at = ray.intersectPlane(scratch.plane, out);
    if (!at || Math.abs(at.x) > COMB.width / 2 + 0.3 || Math.abs(at.y) > COMB.height / 2 + 0.3) return null;
    return at;
  };

  // The knife through the caps from a to b: every capped cell within reach of the stroke starts to come away.
  const cutAlong = (a: THREE.Vector2, b: THREE.Vector2) => {
    const s = state.current;
    const data = comb.data;
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const len2 = dx * dx + dy * dy || 1e-9;
    let fresh = 0;
    for (let n = 0; n < comb.count; n++) {
      const o = n * 4;
      if (data[o] < 1) continue;
      const cx = comb.cells[n * 4];
      const cy = comb.cells[n * 4 + 1];
      const t = Math.max(0, Math.min(1, ((cx - a.x) * dx + (cy - a.y) * dy) / len2));
      const ex = a.x + dx * t - cx;
      const ey = a.y + dy * t - cy;
      if (ex * ex + ey * ey > CUT * CUT) continue;
      data[o] = 0.999;
      data[o + 2] = 1;
      // About one cap in twelve tears and hangs on by an edge, crumpled, instead of coming away clean.
      s.lifting.push(n);
      s.torn[n] = (n * 2654435761) % 97 < 8 ? 1 : 0;
      fresh++;
      if ((n * 7) % 3 !== 0) honey.shed(cx, cy, Math.sign(dx));
    }
    if (fresh) {
      comb.state.needsUpdate = true;
      s.cut += fresh;
      if (s.time > s.nextCrackle) {
        s.nextCrackle = s.time + 0.045;
        crackle(Math.min(1, 0.35 + fresh * 0.08), b.x / 30);
      }
    }
  };

  useGrabbable({
    pick: (ray) => {
      const at = onFace(ray, scratch.hit);
      if (!at) return null;
      return { distance: ray.origin.distanceTo(at), point: at.clone() };
    },
    grab: (point) => {
      const s = state.current;
      s.cutting = true;
      s.last = new THREE.Vector2(point.x, point.y);
      s.point.copy(point);
      cutAlong(s.last, s.last);
      dismissPrompt();
    },
    drag: (point) => {
      const s = state.current;
      // The rig's point lies on a plane facing the camera: cast from the eye through it onto the comb's face.
      scratch.ray.origin.copy(camera.position);
      scratch.ray.direction.copy(point).sub(camera.position).normalize();
      const at = onFace(scratch.ray, scratch.hit);
      if (!at) return;
      s.point.copy(at);
      scratch.b.set(at.x, at.y);
      if (s.last) cutAlong(s.last, scratch.b);
      (s.last ??= new THREE.Vector2()).copy(scratch.b);
    },
    release: () => {
      state.current.cutting = false;
      state.current.last = null;
    },
    hover: (hovering) => {
      gl.domElement.style.cursor = hovering ? "none" : "";
    }
  });

  // Where the pointer is over the comb, for the knife to hover there before a press.
  useEffect(() => {
    const dom = gl.domElement;
    const move = (event: PointerEvent) => {
      const rect = dom.getBoundingClientRect();
      scratch.ndc.set(((event.clientX - rect.left) / rect.width) * 2 - 1, -((event.clientY - rect.top) / rect.height) * 2 + 1);
      scratch.caster.setFromCamera(scratch.ndc, camera);
      const at = onFace(scratch.caster.ray, new THREE.Vector3());
      state.current.hover = event.pointerType === "mouse" ? at : null;
    };
    const leave = () => (state.current.hover = null);
    dom.addEventListener("pointermove", move);
    dom.addEventListener("pointerleave", leave);
    return () => {
      dom.removeEventListener("pointermove", move);
      dom.removeEventListener("pointerleave", leave);
      dom.style.cursor = "";
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [gl, camera]);

  // Two tracks in turn, a little louder than most days, the swarm still clear under them (owner, 28 Nov).
  useMusic(MUSIC, 0.4);

  // A fresh frame: every cap back on, every cell full.
  useSettingAction("fresh", () => {
    const data = comb.data;
    for (let n = 0; n < comb.count; n++) {
      const o = n * 4;
      if (data[o] < 1 || data[o + 2] > 0) data.set([1, 1, 0, 0], o);
    }
    comb.state.needsUpdate = true;
    state.current.lifting.length = 0;
    honey.reset();
  });

  const swarm = useSwarm();

  useEffect(() => {
    if (process.env.NODE_ENV === "production") return;
    Object.assign(globalThis, {
      __hive: {
        debug: () => honey.debug(),
        // The view as it is now, as START and TARGET, copied to the clipboard.
        where: () => {
          const r = (v: THREE.Vector3) => v.toArray().map((n) => +n.toFixed(2));
          const view = JSON.stringify({ position: r(camera.position), target: r(orbitControls.current?.target ?? TARGET) });
          void navigator.clipboard?.writeText(view).catch(() => {});
          return view;
        }, orbit: orbitControls, phoneView: PHONE_VIEW, state: state.current, comb, honey, bees, knife, lights, l, camera, scene, cutAlong: (a: number[], b: number[]) => cutAlong(new THREE.Vector2(a[0], a[1]), new THREE.Vector2(b[0], b[1])) },
      __view: (from: number[] | null, to?: number[]) => {
        if (!from || !to) return void (cameraTaken.current = false);
        cameraTaken.current = true;
        camera.position.set(from[0], from[1], from[2]);
        orbitPoint.current?.set(to[0], to[1], to[2]);
        camera.lookAt(to[0], to[1], to[2]);
      }
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const honeyAt = (x: number, y: number) => {
    const n = cellAt(x, y);
    if (n < 0) return 0;
    return comb.data[n * 4] < 0.5 ? comb.data[n * 4 + 1] : 0;
  };

  useFrame((_, raw) => {
    const s = state.current;
    const dt = Number.isFinite(raw) && raw > 0 ? Math.min(raw, 1 / 20) : 0;
    s.time += dt;
    l.clock.value = s.time;

    // Caps under the blade lift and go, in a quarter of a second.
    if (s.lifting.length) {
      const data = comb.data;
      for (let k = s.lifting.length - 1; k >= 0; k--) {
        const o = s.lifting[k] * 4;
        const stop = s.torn[s.lifting[k]] ? 0.42 : 0;
        data[o] = Math.max(stop, data[o] - dt * 4);
        if (data[o] === stop) s.lifting.splice(k, 1);
      }
      comb.state.needsUpdate = true;
    }
    honey.update(dt, s.time);

    // The knife: on the face while cutting, a little off it while hovering, put away otherwise. Its blade lies nearly
    // flat on the comb, running out to the lower right with the handle lifting toward the hand.
    const want = s.cutting ? s.point : s.hover;
    s.knifeDown += ((s.cutting ? 1 : 0) - s.knifeDown) * (1 - Math.exp(-dt * 18));
    const k = knife.group;
    if (want) {
      if (!k.visible) s.knifeAt.copy(want);
      s.knifeAt.lerp(want, 1 - Math.exp(-dt * 30));
      k.visible = true;
      scratch.x.set(0.82, -0.52, 0.16 + (1 - s.knifeDown) * 0.12).normalize();
      scratch.z.set(0, 0, 1).addScaledVector(scratch.x, -scratch.x.z).normalize();
      // Rolled a little onto its edge.
      scratch.y.crossVectors(scratch.z, scratch.x).normalize();
      scratch.z.applyAxisAngle(scratch.x, -0.18);
      scratch.y.crossVectors(scratch.z, scratch.x).normalize();
      scratch.basis.makeBasis(scratch.x, scratch.y, scratch.z);
      k.quaternion.setFromRotationMatrix(scratch.basis);
      // The tip a couple of centimetres past the point, so the blade's working edge is on it.
      k.position.copy(s.knifeAt).addScaledVector(scratch.x, -2.4);
      k.position.z += 0.06 + (1 - s.knifeDown) * 0.9;
    } else k.visible = false;

    bees.update(dt, s.time, s.cutting ? s.point : null, honeyAt);

    // The swarm's hum, more of it with more in the air, kept under the music (the owner found it too loud, 28 Nov); a plop
    // as each string reaches the pool.
    swarm(0.22 + Math.min(1, bees.flying() / 28) * 0.3);
    const landed = honey.landings();
    if (landed > s.landed) plop(0.8, (Math.random() - 0.5) * 0.6);
    s.landed = landed;

    // The moment: the first string of honey reaching the tray.
    if (!s.earned && landed > 0) {
      s.earned = true;
      followPrompt.earn("honey");
      shareResult.set("I uncapped a frame of honey in Hive and watched it pour into the tray.");
    }

    // Focus on the comb, where the eye's line meets it.
    const d = camera.position.distanceTo(orbitPoint.current ?? TARGET);
    focusDistance.value += (d - focusDistance.value) * (1 - Math.exp(-dt * 4));
    focusBlur.value = 6;
  });

  useEffect(() => {
    airTint.value.set("#c98a48");
    return () => {
      focusBlur.value = 1;
      airTint.value.copy(AIR_TINT);
    };
  }, []);

  return (
    <>
      <StudioEnvironment
        ambient="#2c2218"
        intensity={0.55}
        boxes={[
          { position: [-3, 4, -10], scale: [5, 3, 1], color: "#ffcf8a", intensity: 3 },
          { position: [0, 9, 4], scale: [12, 1, 8], color: "#dfe6f0", intensity: 1.1 },
          { position: [6, 2, 10], scale: [6, 4, 1], color: "#ffe2bf", intensity: 0.8 }
        ]}
      />
      <primitive object={lights.sun} />
      <primitive object={lights.sun.target} />
      <primitive object={lights.bounce} />
      <primitive object={lights.bounce.target} />
      <primitive object={lights.fill} />
      <primitive object={setting.group} />
      <primitive object={comb.group} />
      <primitive object={honey.group} />
      <primitive object={bees.bodies} />
      <primitive object={bees.wings} />
      <primitive object={knife.group} />
      <Air l={l} motes={low ? 400 : 1100} />
    </>
  );
}

const day: DayDefinition = {
  camera: {
    position: [START.x, START.y, START.z],
    target: [TARGET.x, TARGET.y, TARGET.z],
    fov: FOV,
    // On a narrow screen the start is further back, and a pinch may come as close as a desktop's can.
    limits: { turn: { left: 60, right: 60, up: 30, down: 22 }, move: { left: 32, right: 8, down: 6, up: 8, nearer: 4 + (narrowScreen() ? PHONE_VIEW.back : 0), further: 40 } },
    phone: { position: PHONE_VIEW.position, target: PHONE_VIEW.target, fov: PHONE_VIEW.fov }
  },
  look: { background: "#000000", exposure: 1.05, bloom: 0.35, bloomThreshold: 0.85, gi: 0, ao: 0.8, vignette: 0.45, grain: 0.03, haze: 0 },
  passes: { haze: false, bounce: false, overlay: true, depthOfField: { range: 12, air: 0.3, airRate: 0.004, airBehindFocus: 10, onLow: true, blurScale: PHONE ? 0.25 : undefined } },
  maxDpr: PHONE ? 1.25 : undefined,
  settings: {
    fresh: { type: "action", label: "New frame" }
  },
  phonePills: ["fresh"],
  // On a phone, small in the top left, clear of the comb the finger has to reach.
  prompt: { title: "Cut the comb", detail: "Drag the knife across the wax", high: !PHONE, low: PHONE },
  hint: "Drag across the comb to cut the wax caps off with the hot knife; the honey runs out and pours into the tray. Drag anywhere else to look around, scroll to come closer.",
  notes: "A frame of capped honey in the late sun, bees crawling all over it. Drag the hot knife across the comb and watch the honey pour.",
  overview: [
    {
      title: "The comb",
      points: [
        "Thousands of cells in one instanced draw (walls, rim, wax cap, honey), each placed and coloured from per-cell data.",
        "Cutting only writes a small texture of each cell's state, cap on or cut, how full, that every cell's shader reads.",
        "The low sun sits behind the frame, so wax and honey glow through; every honey surface shares one hand-made shade."
      ]
    },
    {
      title: "Honey",
      points: [
        "A thin-film grid on the CPU, from the comb's top to the tray: thicker honey runs faster and leaves a glossy coat.",
        "Honey wells from each cut cell, creeps over the bottom bar and beads on its edge until a bead is heavy enough to fall.",
        "The same film carries on through the air, so it is one honey all the way down into a pool that spreads in the tray."
      ]
    },
    {
      title: "Bees and sound",
      points: [
        "Hundreds of bees in two draws, bodies and wings; their legs walk in the shader from each bee's gait.",
        "They crawl in starts and stops, keep apart, feed at opened cells, and scatter or take off when the knife comes near.",
        "The hum is many wavering wingbeats mixed once into a loop, louder as more fly; wax crackles and honey plops are made too."
      ]
    }
  ],
  Scene
};

export default day;
