/* eslint-disable @typescript-eslint/no-explicit-any -- TSL's node types do not model every operator. */
import { useThree } from "@react-three/fiber";
import { useEffect, useRef } from "react";
import * as THREE from "three/webgpu";
import { abs, attribute, color, dot, float, max, min, mix, normalView, positionGeometry, positionViewDirection, positionWorld, pow, reflectVector, smoothstep, texture, uniform, uv, vec2, vec4 } from "three/tsl";
import { RoundedBoxGeometry } from "three/addons/geometries/RoundedBoxGeometry.js";
import type { CalendarBuilt } from "../../shared/hub/spaces/calendar";
import { finaleHook } from "../../shared/hub/spaces/calendar";
import { finaleActions } from "../../shared/hub/hub/state";
import { sound } from "@/shared/engine/sound";
import { carve, carvingKey, letterSlots, readFaces, type Carving, type Faces } from "./carve";
import { makePile, type Pile } from "./pile";
import { chord, clatter, snap, tileGone, tumble, warmSound } from "./sound";

// The hub's calendar falls to pieces as voxels. Every piece of it is a block of small glossy cubes waiting inside it,
// each coloured from the poster pixel or the ceramic it was cut from (carve.ts); a click lets a tile go, its cubes
// crumbling out and tumbling down onto a soft floor under the calendar, heaping there and knocking the tiles beside it
// loose; Dissolve lets the whole month go from the top row down, then the slab and its frame, then the title and badges.
// When it is all down and still, the heap lifts a wave at a time into the thank-you's letters, the posters' cubes in
// front in the month's own order, a mosaic of the whole of November. Bring it back flies every cube home and the
// calendar takes over again, exactly as it was. One instanced draw for every cube, and the same again upside down under
// the floor, faint, for its reflection.
//
// Kept mounted beside the other versions on the menu (codevember-hub/spaces/finale.tsx): everything is built and every
// pipeline it will draw made as it mounts, active or not, and `onWarm` said once that is done. Only while `active` does
// it touch the calendar, listen to the pointer, sound or step; put down, the calendar is whole again at once.

// How far under the slab's bottom edge the floor is, as the hub's own floor stands under the page's cards.
const UNDER = 0.45;
// The heap's shadow is read off the pile's height field, a cell of it for each four of the field's.
const SHADE = 4;

type Rig = {
  carving: Carving;
  pile: Pile;
  cubes: THREE.InstancedMesh;
  mirror: THREE.InstancedMesh;
  floor: THREE.Mesh;
  shade: THREE.DataTexture;
  heat: THREE.InstancedBufferAttribute;
  colour: THREE.InstancedBufferAttribute;
  floorY: number;
  dispose: () => void;
};

export default function Cubes({ built, active, onWarm }: { built: CalendarBuilt; active: boolean; onWarm: () => void }) {
  const camera = useThree((state) => state.camera);
  const gl = useThree((state) => state.gl);
  const dom = gl.domElement;
  const warmed = useRef(onWarm);
  warmed.current = onWarm;
  const control = useRef<{ setActive: (on: boolean) => void } | null>(null);

  useEffect(() => {
    const { group, tiles, badges, place, title } = built;
    const T = tiles.length;
    // Where each piece is, as the calendar puts it this frame: the tiles, the title, the badges, the slab.
    const frames = Array.from({ length: T + 1 + badges.length + 1 }, () => new THREE.Matrix4());
    const SLAB = T + 1 + badges.length;
    let faces: Faces | null = null;
    let rig: Rig | null = null;
    let alive = true;
    // Fading the floor in as the first piece goes, and out once all is home.
    const fade = uniform(0);
    const floorWorld = uniform(0);
    let floorShown = 0;
    let shadeAt = 0;
    let dirty = false;
    let lastCrack = 0;
    let tilesGone = 0;
    let stageWas = "";
    let stageAt = 0;
    // The hub's own things on the month that are not the calendar's pieces (the countdown, the page's buttons), put away
    // with the slab and brought back with it.
    let putAway: [THREE.Object3D, boolean][] = [];

    // The looks, made once and kept however often the cubes are carved again (a new layout), so that carving again builds
    // no new shader: the cubes', their reflection's and the floor's, and the floor's shadow texture.
    // Each cube glazed ceramic: its colour lit by the hub's lights and a touch of its own, so that a poster stays nearly as
    // bright in the heap as it was on the face; a studio's softbox overhead and a strip light to the side caught in its
    // gloss, strongest at a grazing angle; a cool rim; its rounded edges a shade brighter, so that every cube reads as a
    // cube; and, while it is hot (cracked away, clicked into a letter, under the light that runs along the message), a
    // warm glow along those edges.
    const tint = attribute("aColour", "vec3") as any;
    // Standard rather than physical: the clear coat's second highlight costs a lot over twenty thousand cubes, and the
    // softbox and strip below give the gloss it gave.
    const material = new THREE.MeshStandardNodeMaterial({ roughness: 0.22, metalness: 0 });
    material.colorNode = tint;
    const g = abs(positionGeometry) as any;
    const middle = g.x.add(g.y).add(g.z).sub(max(g.x, max(g.y, g.z))).sub(min(g.x, min(g.y, g.z))) as any;
    const edge = smoothstep(float(0.36), float(0.47), middle) as any;
    const grazing = pow(float(1).sub(abs(dot(normalView, positionViewDirection))), 3) as any;
    const r = reflectVector as any;
    const softbox = smoothstep(float(0.55), float(0.93), r.y) as any;
    const strip = smoothstep(float(0.9), float(0.985), r.x.mul(0.8).add(r.y.mul(0.6))) as any;
    const heat = (attribute("aHeat", "float") as any).min(1.3) as any;
    const hot = mix(color("#ff9d4d"), color("#fff3dc"), heat.min(1)).mul(heat.mul(heat)) as any;
    material.emissiveNode = tint
      .mul(0.2)
      .add(color("#fff8ee").mul(softbox.mul(0.4).add(strip.mul(0.32)).mul(grazing.mul(0.9).add(0.05))))
      .add(color("#d8d2ff").mul(grazing.mul(0.2)))
      .add(edge.mul(0.045))
      .add(hot.mul(edge.mul(2.4).add(0.55))) as any;
    const mirrorMaterial = new THREE.MeshBasicNodeMaterial({ transparent: true, depthWrite: false, side: THREE.DoubleSide });
    mirrorMaterial.colorNode = tint.mul(0.9);
    mirrorMaterial.opacityNode = smoothstep(float(2.2), float(0), floorWorld.sub(positionWorld.y)).mul(0.3).mul(fade) as any;
    let shadeTexture: THREE.DataTexture | null = null;
    let floorMaterial: THREE.MeshBasicNodeMaterial | null = null;
    const shadeOf = (sx: number, sz: number) => {
      if (shadeTexture) return shadeTexture;
      const shade = new THREE.DataTexture(new Uint8Array(sx * sz), sx, sz, THREE.RedFormat, THREE.UnsignedByteType);
      shade.minFilter = shade.magFilter = THREE.LinearFilter;
      shade.needsUpdate = true;
      const made = new THREE.MeshBasicNodeMaterial({ transparent: true, depthWrite: false });
      const p = uv() as any;
      const round = p.sub(0.5).mul(vec2(1.5, 2.2)).length() as any;
      const disc = smoothstep(float(0.5), float(0.12), round).mul(0.5) as any;
      const dark = texture(shade, p).r as any;
      made.colorNode = vec4(mix(color("#b9b9be"), color("#26262c"), dark.mul(1.4).clamp(0, 1)), max(disc, dark.mul(0.75)).mul(fade)) as any;
      floorMaterial = made;
      shadeTexture = shade;
      return shade;
    };

    function makeRig(carving: Carving): Rig {
      // One segment to each rounded edge: the cubes are a few pixels across, and a third of the triangles of two.
      const geometry = new RoundedBoxGeometry(1, 1, 1, 1, 0.11);
      // Colour and glow per slot (pile.ts hands slots out as pieces break), filled in once the pile is made, below.
      const colour = new THREE.InstancedBufferAttribute(new Float32Array(carving.count * 3), 3);
      colour.setUsage(THREE.DynamicDrawUsage);
      geometry.setAttribute("aColour", colour);
      const cubes = new THREE.InstancedMesh(geometry, material, carving.count);
      cubes.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
      cubes.frustumCulled = false;

      const slab = frames[SLAB].elements;
      const floorY = slab[13] - place.slabSpan.value.y / 2 - UNDER;
      const pile = makePile(carving, cubes, frames, floorY, slab[12]);
      pile.slabHalf.set(place.slabSpan.value.x / 2 + 0.1, place.slabSpan.value.y / 2 + 0.1);
      // In view: any corner of the piece's box, where the calendar has it now, inside the screen.
      const through = new THREE.Matrix4();
      const corner = new THREE.Vector3();
      pile.seen = (p: number) => {
        const box = pile.pieceBox[p];
        through.multiplyMatrices(group.matrixWorld, frames[p]);
        let [x0, x1, y0, y1] = [Infinity, -Infinity, Infinity, -Infinity];
        for (let k = 0; k < 8; k++) {
          corner.set(k & 1 ? box.max.x : box.min.x, k & 2 ? box.max.y : box.min.y, k & 4 ? box.max.z : box.min.z).applyMatrix4(through).project(camera);
          if (corner.z > 1) continue;
          x0 = Math.min(x0, corner.x);
          x1 = Math.max(x1, corner.x);
          y0 = Math.min(y0, corner.y);
          y1 = Math.max(y1, corner.y);
        }
        return x1 > -1 && x0 < 1 && y1 > -1 && y0 < 1;
      };
      colour.array = pile.slotColour;
      const heatAttribute = new THREE.InstancedBufferAttribute(pile.slotHeat, 1);
      heatAttribute.setUsage(THREE.DynamicDrawUsage);
      geometry.setAttribute("aHeat", heatAttribute);

      // The reflection: the same cubes turned over in the floor, plain boxes, unlit and faint, gone a little way below it.
      const mirrorGeometry = new THREE.BoxGeometry(1, 1, 1);
      mirrorGeometry.setAttribute("aColour", colour);
      const mirror = new THREE.InstancedMesh(mirrorGeometry, mirrorMaterial, carving.count);
      mirror.instanceMatrix = cubes.instanceMatrix;
      mirror.frustumCulled = false;
      mirror.matrixAutoUpdate = false;
      mirror.matrix.makeTranslation(0, floorY, 0).multiply(new THREE.Matrix4().makeScale(1, -1, 1)).multiply(new THREE.Matrix4().makeTranslation(0, -floorY, 0));
      mirror.renderOrder = 2;

      // The floor: the hub's pale grey, soft all round, and the heap's own shadow darkening it, read off the height field.
      const { field } = pile;
      const sx = Math.floor(field.nx / SHADE);
      const sz = Math.floor(field.nz / SHADE);
      const shade = shadeOf(sx, sz);
      (shade.image.data as Uint8Array).fill(0);
      shade.needsUpdate = true;
      const w = field.nx * field.cell;
      const d = field.nz * field.cell;
      const floor = new THREE.Mesh(new THREE.PlaneGeometry(w, d), floorMaterial!);
      floor.rotation.x = -Math.PI / 2;
      floor.position.set(field.x0 + w / 2, floorY + 0.004, field.z0 + d / 2);
      floor.renderOrder = 1;
      floor.visible = false;
      cubes.visible = mirror.visible = false;
      group.add(floor, cubes, mirror);
      return {
        carving,
        pile,
        cubes,
        mirror,
        floor,
        shade,
        heat: heatAttribute,
        colour,
        floorY,
        dispose: () => {
          group.remove(floor, cubes, mirror);
          geometry.dispose();
          mirrorGeometry.dispose();
          floor.geometry.dispose();
        }
      };
    }

    // The heap's shadow: how much of each cell is covered, softened over its neighbours.
    function shadeHeap(r: Rig) {
      const { field, heights } = r.pile;
      const sx = r.shade.image.width;
      const sz = r.shade.image.height;
      const cover = new Float32Array(sx * sz);
      for (let j = 0; j < sz * SHADE; j++)
        for (let i = 0; i < sx * SHADE; i++) {
          const h = heights[j * field.nx + i] - r.floorY;
          if (h > 0.01) cover[Math.floor(j / SHADE) * sx + Math.floor(i / SHADE)] += Math.min(1, h / 0.12) / (SHADE * SHADE);
        }
      const data = r.shade.image.data as Uint8Array;
      for (let j = 0; j < sz; j++)
        for (let i = 0; i < sx; i++) {
          let sum = 0;
          for (let b = -1; b <= 1; b++)
            for (let a = -1; a <= 1; a++) sum += cover[Math.min(sz - 1, Math.max(0, j + b)) * sx + Math.min(sx - 1, Math.max(0, i + a))];
          // The texture's rows run up the plane, which lies with its top to the back.
          data[(sz - 1 - j) * sx + i] = Math.min(255, Math.round((sum / 9) * 255));
        }
      r.shade.needsUpdate = true;
    }

    // Ready once the faces are read; carved again whenever the calendar has been laid out afresh while it stands whole.
    // Warmed as soon as it is built; the loader told once the first is.
    let told = false;
    const tell = () => {
      if (told) return;
      told = true;
      warmed.current();
    };
    void readFaces(built)
      .then((read) => {
        if (!alive) return;
        faces = read;
        ready();
      })
      .catch(tell);
    // Where each piece is, read off the calendar: the title, badges and slab every frame, and the tiles too when asked
    // (while it is taken up, `onTile` reads each as the calendar places it).
    const capture = (all: boolean) => {
      if (all)
        tiles.forEach((tile, i) => {
          tile.pivot.updateMatrix();
          frames[i].copy(tile.pivot.matrix);
        });
      title.updateMatrix();
      frames[T].copy(title.matrix);
      place.badgeGroup.updateMatrix();
      badges.forEach((badge, k) => {
        badge.pivot.updateMatrix();
        frames[T + 1 + k].multiplyMatrices(place.badgeGroup.matrix, badge.pivot.matrix);
      });
      place.slab.updateMatrix();
      frames[SLAB].copy(place.slab.matrix);
    };
    const ready = () => {
      if (!faces) return null;
      if (rig && (rig.pile.started || rig.carving.key === carvingKey(built))) return rig;
      rig?.dispose();
      capture(true);
      rig = makeRig(carve(built, faces));
      warm(rig);
      return rig;
    };
    // Every pipeline it will ever need, built now rather than on the first press: the cubes (the same material and draw
    // for the fall, the heap, the letters, the light along them and their fall), their reflection and the floor, drawn
    // for real through the hub's own passes for a few frames at no size, every cube's matrix empty and the floor faded
    // right out. (compileAsync, outside the frame, has no depth target to build them against.)
    let warming = false;
    const warm = (r: Rig) => {
      warming = true;
      r.cubes.visible = r.mirror.visible = r.floor.visible = true;
      // Every slot drawn while warming (all at no size), so the draws are made just as they will be.
      r.cubes.count = r.mirror.count = r.carving.count;
      let drawn = 0;
      r.cubes.onAfterRender = () => {
        if (++drawn < 3) return;
        r.cubes.onAfterRender = () => {};
        warming = false;
        r.cubes.count = r.mirror.count = r.pile.used;
        if (!on || !r.pile.started) r.cubes.visible = r.mirror.visible = r.floor.visible = false;
        tell();
      };
    };

    // The message where the eye is looking, in the calendar's plane a little in front of where it stood, as wide as most
    // of the view there.
    const slots = () => {
      const e = frames[SLAB].elements;
      // As many cells as half the poster cubes that came down (chunky, as on a screen that shows the whole month), or, where
      // only a few days came down (a phone), up to 1,800 made up with the rest, so the words are still fine enough to read.
      const free = rig!.pile.available();
      const fine = Math.max(free.faces * 0.5, Math.min(free.total / 2, 1800));
      const plane = e[14] + 0.9;
      group.updateMatrixWorld(true);
      raycaster.setFromCamera(ndc.set(0, 0.08), camera);
      inverse.copy(group.matrixWorld).invert();
      const o = raycaster.ray.origin.clone().applyMatrix4(inverse);
      const d = raycaster.ray.direction.clone().transformDirection(inverse);
      const t = Math.abs(d.z) > 1e-3 ? (plane - o.z) / d.z : 6;
      const centre = t > 0.5 ? o.addScaledVector(d, t) : new THREE.Vector3(e[12], e[13] + 0.2, plane);
      centre.z = plane;
      const eye = camera as THREE.PerspectiveCamera;
      const away = camera.position.distanceTo(group.localToWorld(centre.clone()));
      const scale = group.getWorldScale(new THREE.Vector3()).x;
      const high = (2 * away * Math.tan(THREE.MathUtils.degToRad(eye.fov / 2))) / scale;
      return letterSlots(centre, high * eye.aspect * 0.85, high * (eye.aspect < 1 ? 0.7 : 0.62), fine);
    };

    const crack = (x: number) => {
      const now = performance.now();
      if (now - lastCrack < 70) return;
      lastCrack = now;
      sound.play("crack", { gain: 0.3, size: 0.2, pitch: 1.3 + Math.random() * 0.3, pan: Math.max(-1, Math.min(1, x / 5)) } as any);
    };

    const dissolve = () => ready()?.pile.dropAll();
    const again = () => rig?.pile.gather();
    // A day in pieces is not pointed at: no rise, no tooltip, until it is home again.
    const gone = (n: number) => !!rig && !rig.pile.isWhole(n - 1);
    // The page's own words by the title, faded out as the title comes apart and back as it comes home.
    let words = 1;
    const wordsShown = () => words;

    const shake = new THREE.Vector2();
    const onTile = (tile: CalendarBuilt["tiles"][number], i: number) => {
      tile.pivot.updateMatrix();
      frames[i].copy(tile.pivot.matrix);
      const pile = rig?.pile;
      if (!pile) return;
      if (!pile.isWhole(i)) {
        tile.pivot.scale.multiplyScalar(1e-4);
        tile.face.visible = false;
        return;
      }
      // Struck by falling cubes, a tile judders, and settles.
      const a = pile.shakeOf(i) * 0.03;
      if (a > 1e-4) {
        const t = pile.clock;
        shake.set(Math.sin(t * 71 + i) * a, Math.sin(t * 53 + i * 2) * a * 0.6);
        tile.pivot.position.x += shake.x;
        tile.pivot.position.y += shake.y;
      }
    };

    const raycaster = new THREE.Raycaster();
    const ndc = new THREE.Vector2();
    const zero = new THREE.Matrix4().makeScale(0, 0, 0);
    const inverse = new THREE.Matrix4();
    let checkedAt = 0;
    let speed = 0;
    let pointer: { x: number; y: number; at: number; dx: number; dy: number } | null = null;
    const at = new THREE.Vector3();
    const onFrame = (b: CalendarBuilt, delta: number) => {
      const began = performance.now();
      frameStep(b, delta);
      // While testing (window.__cubesProfile), a long frame of its own is reported.
      const took = performance.now() - began;
      if (took > 30 && (window as any).__cubesProfile) console.warn(`cubes: frame ${Math.round(took)} ms, stage ${rig?.pile.stage}`);
    };
    const frameStep = (b: CalendarBuilt, delta: number) => {
      capture(false);
      const r = rig;
      if (!r) return;
      const { pile } = r;
      const now = performance.now() / 1000;
      // The pointer among the cubes, as a ray in the calendar's frame, while it is over the canvas and has moved lately.
      const poking = pile.poking;
      speed *= Math.exp(-delta * 7);
      poking.on = pointer !== null && now - pointer.at < 4;
      if (poking.on && pointer) {
        const bounds = dom.getBoundingClientRect();
        ndc.set(((pointer.x - bounds.left) / bounds.width) * 2 - 1, -((pointer.y - bounds.top) / bounds.height) * 2 + 1);
        raycaster.setFromCamera(ndc, camera);
        inverse.copy(group.matrixWorld).invert();
        poking.o.copy(raycaster.ray.origin).applyMatrix4(inverse);
        poking.d.copy(raycaster.ray.direction).transformDirection(inverse);
        poking.strength = Math.min(1, speed / 1600);
        poking.v.set(pointer.dx, 0, pointer.dy);
      }
      // Ahead of time, if the calendar has been laid out afresh: carved again and its pipelines warmed while it stands.
      if (!pile.started && now - checkedAt > 1) {
        checkedAt = now;
        ready();
      }
      const out = pile.update(delta, slots, now);
      if (out.glowing) r.heat.needsUpdate = true;
      if (pile.takeColours()) r.colour.needsUpdate = true;
      if (!warming) r.cubes.count = r.mirror.count = pile.used;
      if (out.finished) chord();
      clatter(out.impacts, now);
      for (const progress of out.snaps) snap(progress, now);
      // Each day as it goes, its own soft dissolve, a little higher the further through the month the break has come.
      while (pile.broken.length) {
        const x = pile.broken.shift()!;
        if (Number.isNaN(x)) {
          crack(0);
          continue;
        }
        tilesGone++;
        tileGone(Math.min(1, tilesGone / T), x / 4);
        crack(x);
      }
      if (pile.stage === "standing" && !pile.started) tilesGone = 0;
      // With no buttons, the way back comes by itself: a while after the message has fallen, or once it has stood a good
      // while untouched.
      if (pile.stage !== stageWas) {
        stageWas = pile.stage;
        stageAt = now;
      }
      if ((pile.stage === "fallen" && now - stageAt > 6) || (pile.stage === "spelt" && now - stageAt > 30 && now - (pointer?.at ?? 0) > 8)) pile.gather();

      // The calendar's own pieces, put away while their cubes stand in for them.
      for (let i = 0; i < T; i++) if (!pile.isWhole(i)) b.shadows.setMatrixAt(i, zero);
      b.shadows.instanceMatrix.needsUpdate = true;
      if (!pile.isWhole(T)) title.visible = false;
      words += ((pile.isWhole(T) ? 1 : 0) - words) * (1 - Math.exp(-delta * 6));
      badges.forEach((badge, k) => !pile.isWhole(T + 1 + k) && badge.pivot.scale.multiplyScalar(1e-4));
      const slabGone = !pile.isWhole(SLAB);
      if (slabGone && !putAway.length) {
        const ours = new Set<THREE.Object3D>([...tiles.map((t) => t.pivot), b.bodies, b.shadows, place.slab, title, place.badgeGroup, r.cubes, r.mirror, r.floor]);
        putAway = group.children.filter((child) => !ours.has(child)).map((child) => [child, child.visible]);
        putAway.forEach(([child]) => (child.visible = false));
      }
      if (slabGone) {
        place.slab.visible = false;
        place.fade.value = 0;
      } else if (putAway.length) {
        putAway.forEach(([child, visible]) => (child.visible = visible));
        putAway = [];
        place.slab.visible = true;
      }

      // The floor and the cubes there from the first piece let go until the last is home.
      const wanted = pile.started ? 1 : 0;
      floorShown += (wanted - floorShown) * (1 - Math.exp(-delta * (wanted ? 2.5 : 1.8)));
      if (!wanted && floorShown < 0.003) floorShown = 0;
      fade.value = floorShown;
      r.floor.visible = floorShown > 0;
      if (!warming) r.cubes.visible = r.mirror.visible = pile.started || floorShown > 0;
      else r.floor.visible = true;
      floorWorld.value = group.localToWorld(at.set(0, r.floorY, 0)).y;
      dirty ||= out.changed;
      if (dirty && now - shadeAt > 0.2) {
        dirty = false;
        shadeAt = now;
        shadeHeap(r);
      }
    };

    // A click (not a drag) on a day lets it go, pushed away from where it was struck, and sets off the rest of the month
    // from there (pile.ts, spreadFrom); on the title, the same from the title. While it runs, clicks start nothing more.
    let down: { x: number; y: number } | null = null;
    // Pressed anywhere over the canvas, even through the page's layers laid over it (a tooltip, the hint), but not on a
    // button, link or menu.
    const onDown = (event: PointerEvent) => {
      const bounds = dom.getBoundingClientRect();
      const over = event.clientX >= bounds.left && event.clientX <= bounds.right && event.clientY >= bounds.top && event.clientY <= bounds.bottom;
      down = over && !(event.target instanceof Element && event.target.closest("button, a, input, select, label")) ? { x: event.clientX, y: event.clientY } : null;
    };
    // Where the pointer is and how fast it is going, for batting the cubes about: anywhere over the canvas (through the
    // page's layers laid over it), but not over a button or link.
    const onMove = (event: PointerEvent) => {
      const bounds = dom.getBoundingClientRect();
      const over = event.clientX >= bounds.left && event.clientX <= bounds.right && event.clientY >= bounds.top && event.clientY <= bounds.bottom;
      if (!over || (event.target instanceof Element && event.target.closest("button, a, input, [role=button]"))) {
        pointer = null;
        return;
      }
      const now = performance.now() / 1000;
      if (pointer) {
        const dx = event.clientX - pointer.x;
        const dy = event.clientY - pointer.y;
        const dt = Math.max(1 / 240, now - pointer.at);
        speed = Math.max(speed * 0.6, Math.hypot(dx, dy) / dt);
        const length = Math.hypot(dx, dy) || 1;
        pointer = { x: event.clientX, y: event.clientY, at: now, dx: dx / length, dy: dy / length };
      } else pointer = { x: event.clientX, y: event.clientY, at: now, dx: 0, dy: 0 };
    };
    const onFirst = () => warmSound();
    const onUp = (event: PointerEvent) => {
      const from = down;
      down = null;
      if (!from || Math.hypot(event.clientX - from.x, event.clientY - from.y) > 6) return;
      const r = ready();
      if (!r) return;
      const bounds = dom.getBoundingClientRect();
      ndc.set(((event.clientX - bounds.left) / bounds.width) * 2 - 1, -((event.clientY - bounds.top) / bounds.height) * 2 + 1);
      raycaster.setFromCamera(ndc, camera);
      // On the finished message (anywhere in a generous box round it on screen): it falls, from where it was struck.
      const box = r.pile.letterBox();
      if (box) {
        group.updateMatrixWorld(true);
        let left = Infinity;
        let right = -Infinity;
        let top = Infinity;
        let bottom = -Infinity;
        for (const [x, y] of [
          [box.x0, box.y0],
          [box.x1, box.y0],
          [box.x0, box.y1],
          [box.x1, box.y1]
        ]) {
          const p = group.localToWorld(at.set(x, y, box.z)).project(camera);
          const sx = bounds.left + ((p.x + 1) / 2) * bounds.width;
          const sy = bounds.top + ((1 - p.y) / 2) * bounds.height;
          left = Math.min(left, sx);
          right = Math.max(right, sx);
          top = Math.min(top, sy);
          bottom = Math.max(bottom, sy);
        }
        const room = 36;
        // Anywhere else (the heap, the air): everything gathers back into the calendar.
        if (event.clientX < left - room || event.clientX > right + room || event.clientY < top - room || event.clientY > bottom + room) {
          r.pile.gather();
          return;
        }
        inverse.copy(group.matrixWorld).invert();
        const o = raycaster.ray.origin.clone().applyMatrix4(inverse);
        const d = raycaster.ray.direction.clone().transformDirection(inverse);
        const t = Math.abs(d.z) > 1e-3 ? (box.z - o.z) / d.z : 0;
        if (r.pile.collapse(o.addScaledVector(d, Math.max(0, t)))) tumble();
        return;
      }
      // The message fallen into the heap: a click anywhere brings it all back.
      if (r.pile.stage === "fallen") {
        r.pile.gather();
        return;
      }
      if (r.pile.stage !== "standing") return;
      const targets: THREE.Object3D[] = tiles.filter((tile, i) => r.pile.isWhole(i) && tile.face.visible).map((tile) => tile.face);
      if (r.pile.isWhole(T) && title.visible) targets.push(title);
      // The slab too, so a press in a gap between days, or on the plate round them, starts it from the nearest day.
      if (place.slab.visible) targets.push(place.slab);
      const hit = raycaster.intersectObjects(targets, false)[0];
      if (!hit) return;
      const point = group.worldToLocal(hit.point.clone());
      let piece = hit.object === title ? T : tiles.findIndex((tile) => tile.face === hit.object);
      if (hit.object === place.slab) {
        let best = Infinity;
        tiles.forEach((tile, i) => {
          if (!r.pile.isWhole(i)) return;
          const d = (frames[i].elements[12] - point.x) ** 2 + (frames[i].elements[13] - point.y) ** 2;
          if (d < best) {
            best = d;
            piece = i;
          }
        });
      }
      if (piece < 0) return;
      r.pile.spreadFrom(piece, point);
    };
    // For testing from the console; `advance` runs the pile on by some seconds at once, for a slow test browser.
    const testing = {
      stage: () => rig?.pile.stage,
      hit: (n: number) => ready()?.pile.breakPiece(n, null),
      replay: () => rig?.pile.replay(),
      // Bytes this version keeps on the GPU: the cubes' and reflection's buffers, and the floor's shadow.
      memory: () => {
        if (!rig) return null;
        const seen = new Set<unknown>();
        let bytes = 0;
        const add = (a: any) => {
          if (!a || seen.has(a)) return;
          seen.add(a);
          bytes += a.array?.byteLength ?? 0;
        };
        for (const mesh of [rig.cubes, rig.mirror, rig.floor]) {
          Object.values(mesh.geometry.attributes).forEach(add);
          add(mesh.geometry.index);
          add((mesh as any).instanceMatrix);
        }
        bytes += (rig.shade.image.data as Uint8Array).byteLength;
        return { cubes: rig.carving.count, bytes };
      },
      info: () => ({ calls: (gl as any).info.render.calls, triangles: (gl as any).info.render.triangles, cubes: rig?.cubes.count }),
      advance: (seconds: number) => {
        const begun = performance.now();
        for (let k = 0; k < seconds * 30 && rig; k++) rig.pile.update(1 / 30, slots, performance.now() / 1000 + k / 30);
        if (rig) {
          rig.heat.needsUpdate = true;
          if (rig.pile.takeColours()) rig.colour.needsUpdate = true;
          rig.cubes.count = rig.mirror.count = rig.pile.used;
        }
        return performance.now() - begun;
      }
    };

    // Taken up: the calendar's hooks, the HUD's buttons and the pointer, all its own.
    let on = false;
    const up = () => {
      if (on) return;
      on = true;
      finaleActions.dissolve = dissolve;
      finaleActions.again = again;
      finaleActions.gone = gone;
      finaleActions.words = wordsShown;
      finaleActions.dissolveLabel = "Dissolve";
      finaleActions.hint = "Click any day to bring it all down · sweep the pointer through the cubes";
      finaleHook.tile = onTile;
      finaleHook.frame = onFrame;
      window.addEventListener("pointerdown", onDown);
      window.addEventListener("pointerup", onUp);
      window.addEventListener("pointermove", onMove);
      window.addEventListener("pointerdown", onFirst, { capture: true, once: true });
      (window as any).__cubes = testing;
      // Carved afresh now if the calendar was laid out again while it was put down, so the first press builds nothing.
      ready();
    };
    // Put down: the calendar whole again at once, the cubes put away, and nothing of its own left on the calendar, the HUD
    // or the pointer (another version may already have taken them up, so only what is still its own is taken off).
    const down_ = () => {
      if (!on) return;
      on = false;
      if (finaleActions.dissolve === dissolve) {
        delete finaleActions.dissolve;
        delete finaleActions.again;
        delete finaleActions.gone;
        delete finaleActions.words;
        delete finaleActions.dissolveLabel;
        delete finaleActions.hint;
      }
      if (finaleHook.tile === onTile) delete finaleHook.tile;
      if (finaleHook.frame === onFrame) delete finaleHook.frame;
      window.removeEventListener("pointerdown", onDown);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerdown", onFirst, { capture: true });
      if ((window as any).__cubes === testing) delete (window as any).__cubes;
      pointer = null;
      down = null;
      rig?.pile.reset();
      if (rig && !warming) rig.cubes.visible = rig.mirror.visible = rig.floor.visible = false;
      floorShown = 0;
      fade.value = 0;
      words = 1;
      putAway.forEach(([child, visible]) => (child.visible = visible));
      putAway = [];
      place.slab.visible = true;
      for (const tile of tiles) tile.face.visible = true;
      title.visible = true;
    };
    control.current = { setActive: (yes: boolean) => (yes ? up() : down_()) };
    // For a test browser, the renderer, to see what it builds (development only).
    if (process.env.NODE_ENV !== "production") (window as any).__cubesRenderer = gl;

    return () => {
      alive = false;
      down_();
      control.current = null;
      rig?.dispose();
      rig = null;
      material.dispose();
      mirrorMaterial.dispose();
      floorMaterial?.dispose();
      shadeTexture?.dispose();
    };
  }, [built, camera, dom, gl]);

  // Taken up or put down as the menu picks; on mount, after everything above is built (effects run in order), and ahead
  // of the slot's own finaleReady.
  useEffect(() => {
    control.current?.setActive(active);
  }, [active, built]);

  return null;
}
