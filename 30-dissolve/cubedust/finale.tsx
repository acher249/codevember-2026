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
import { FACE_CUBE, carve, carvingKey, letterSlots, readFaces, type Carving, type Faces, type Slot } from "./carve";
import { makePile, type Pile, type Shed } from "./pile";
import { burstSound, chord, clatter, crumbleSound, snap, useHiss, warmSound } from "./sound";
import { createMotes } from "./motes";

// Cubes, with Dust round it. The hub's calendar falls to pieces as voxels: every piece of it is a block of small glossy
// cubes waiting inside it, each coloured from the poster pixel or the ceramic it was cut from (carve.ts). A click lets a
// tile go, Dissolve lets the whole month go in a wave from the top; each tile cracks with a breath of dust, its cubes
// burst off hot-edged and tumble, shedding glittering trails in their posters' colours, and about a third of the small
// ones crumble entirely to dust in the air (motes.ts); the rest land, throwing up little puffs, and heap on a soft floor.
// The dust hangs round everything on a slow wind and swirls after the pointer, which bats the heap about too. When it is
// all down the heap lifts, a wave at a time, into the thank-you's letters, crisp cubes in the month's own colours, and a
// few grains drift in to glitter round their edges. Click the message and it breaks from there, half falling as cubes and
// half going up as dust. Bring it back and the dust streams home and the cubes fly back, the calendar rebuilt as it was.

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
  floorY: number;
  dispose: () => void;
};

export default function CubeDust({ built }: { built: CalendarBuilt }) {
  const camera = useThree((state) => state.camera);
  const gl = useThree((state) => state.gl) as unknown as THREE.WebGPURenderer;
  const dom = gl.domElement;
  // The hiss's setter is made afresh each render; the frame reads whichever is current.
  const hissing = useHiss();
  const hissRef = useRef(hissing);
  hissRef.current = hissing;

  useEffect(() => {
    const { group, tiles, badges, place, title } = built;
    const T = tiles.length;
    // Where each piece is, as the calendar puts it this frame: the tiles, the title, the badges, the slab.
    const frames = Array.from({ length: T + 1 + badges.length + 1 }, () => new THREE.Matrix4());
    const SLAB = T + 1 + badges.length;
    let faces: Faces | null = null;
    let rig: Rig | null = null;
    let alive = true;
    // The dust, in the month's frame with the cubes; drawn for a few frames at no size to build its pipelines, and its two
    // passes run once, before anyone presses.
    const motes = createMotes();
    group.add(motes.mesh);
    motes.warm(gl);
    let shedThisFrame = 0;
    const shed: Shed = (i, x, y, z, vx, vy, vz, size) => {
      const r = rig;
      if (!r) return;
      const c = r.carving.colour;
      const h = r.pile.homes;
      const j = 0.85 + Math.random() * 0.3;
      if (motes.add(x, y, z, vx, vy, vz, c[i * 3] * j, c[i * 3 + 1] * j, c[i * 3 + 2] * j, h[i * 3], h[i * 3 + 1], h[i * 3 + 2], size)) shedThisFrame++;
    };
    // The dust's own clock, and the pointer as it moves through the air in the month's frame.
    let dustClock = 0;
    const lastPoint = new THREE.Vector3();
    let hadPoint = false;
    const stir = new THREE.Vector3();
    let haloShown = 0;
    let lastSlots: Slot[] = [];
    let ringed = false;
    // Fading the floor in as the first piece goes, and out once all is home.
    const fade = uniform(0);
    const floorWorld = uniform(0);
    let floorShown = 0;
    let shadeAt = 0;
    let dirty = false;
    let lastCrack = 0;
    // The hub's own things on the month that are not the calendar's pieces (the countdown, the page's buttons), put away
    // with the slab and brought back with it.
    let putAway: [THREE.Object3D, boolean][] = [];

    function makeRig(carving: Carving): Rig {
      // Each cube glazed ceramic with a clear coat: its colour lit by the hub's lights and a touch of its own, so that a
      // poster stays nearly as bright in the heap as it was on the face; a studio's softbox overhead and a strip light to
      // the side caught in its gloss, strongest at a grazing angle; a cool rim; its rounded edges a shade brighter, so
      // that every cube reads as a cube; and, while it is hot (cracked away, clicked into a letter, under the light that
      // runs along the message), a warm glow along those edges.
      const geometry = new RoundedBoxGeometry(1, 1, 1, 2, 0.11);
      const colour = new THREE.InstancedBufferAttribute(carving.colour, 3);
      geometry.setAttribute("aColour", colour);
      const tint = attribute("aColour", "vec3") as any;
      const material = new THREE.MeshPhysicalNodeMaterial({ roughness: 0.26, metalness: 0, clearcoat: 1, clearcoatRoughness: 0.06 });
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
      const cubes = new THREE.InstancedMesh(geometry, material, carving.count);
      cubes.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
      cubes.frustumCulled = false;

      const slab = frames[SLAB].elements;
      const floorY = slab[13] - place.slabSpan.value.y / 2 - UNDER;
      const pile = makePile(carving, cubes, frames, floorY, slab[12], shed);
      pile.slabHalf.set(place.slabSpan.value.x / 2 + 0.1, place.slabSpan.value.y / 2 + 0.1);
      const heatAttribute = new THREE.InstancedBufferAttribute(pile.heat, 1);
      heatAttribute.setUsage(THREE.DynamicDrawUsage);
      geometry.setAttribute("aHeat", heatAttribute);

      // The reflection: the same cubes turned over in the floor, plain boxes, unlit and faint, gone a little way below it.
      const mirrorGeometry = new THREE.BoxGeometry(1, 1, 1);
      mirrorGeometry.setAttribute("aColour", colour);
      const mirrorMaterial = new THREE.MeshBasicNodeMaterial({ transparent: true, depthWrite: false, side: THREE.DoubleSide });
      mirrorMaterial.colorNode = tint.mul(0.9);
      mirrorMaterial.opacityNode = smoothstep(float(2.2), float(0), floorWorld.sub(positionWorld.y)).mul(0.3).mul(fade) as any;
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
      const shade = new THREE.DataTexture(new Uint8Array(sx * sz), sx, sz, THREE.RedFormat, THREE.UnsignedByteType);
      shade.minFilter = shade.magFilter = THREE.LinearFilter;
      shade.needsUpdate = true;
      const floorMaterial = new THREE.MeshBasicNodeMaterial({ transparent: true, depthWrite: false });
      const p = uv() as any;
      const round = p.sub(0.5).mul(vec2(1.5, 2.2)).length() as any;
      const disc = smoothstep(float(0.5), float(0.12), round).mul(0.5) as any;
      const dark = texture(shade, p).r as any;
      floorMaterial.colorNode = vec4(mix(color("#b9b9be"), color("#26262c"), dark.mul(1.4).clamp(0, 1)), max(disc, dark.mul(0.75)).mul(fade)) as any;
      const w = field.nx * field.cell;
      const d = field.nz * field.cell;
      const floor = new THREE.Mesh(new THREE.PlaneGeometry(w, d), floorMaterial);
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
        floorY,
        dispose: () => {
          group.remove(floor, cubes, mirror);
          geometry.dispose();
          mirrorGeometry.dispose();
          material.dispose();
          mirrorMaterial.dispose();
          floor.geometry.dispose();
          floorMaterial.dispose();
          shade.dispose();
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
    void readFaces(built).then((read) => {
      if (!alive) return;
      faces = read;
      ready();
    });
    const ready = () => {
      if (!faces) return null;
      if (rig && (rig.pile.started || rig.carving.key === carvingKey(built))) return rig;
      rig?.dispose();
      rig = makeRig(carve(built, faces));
      warm(rig);
      return rig;
    };
    // Every pipeline the first press needs, built now rather than then: the cubes, their reflection and the floor drawn
    // for real for a few frames through the hub's own passes, at no size, every cube's matrix being empty and the floor
    // faded right out (compiling them ahead with compileAsync fails, having no depth target outside the frame).
    let warming = 4;
    const warm = (r: Rig) => {
      if (rig === r) warming = 4;
    };

    // The message where the eye is looking, in the calendar's plane a little in front of where it stood, as wide as most
    // of the view there.
    const slots = () => {
      const e = frames[SLAB].elements;
      let fine = 0;
      for (let i = 0; i < rig!.carving.count; i++) if (rig!.carving.kind[i] === FACE_CUBE) fine++;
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
      lastSlots = letterSlots(centre, high * eye.aspect * 0.8, high * 0.62, fine);
      ringed = false;
      return lastSlots;
    };

    const crack = (x: number) => {
      const now = performance.now();
      if (now - lastCrack < 70) return;
      lastCrack = now;
      sound.play("crack", { gain: 0.3, size: 0.2, pitch: 1.3 + Math.random() * 0.3, pan: Math.max(-1, Math.min(1, x / 5)) } as any);
    };

    finaleActions.dissolve = () => ready()?.pile.dropAll();
    finaleActions.again = () => {
      if (!rig) return;
      rig.pile.gather();
      // The dust streams home with them.
      if (motes.live) motes.u.homeAt.value = dustClock;
    };
    // A day in pieces is not pointed at: no rise, no tooltip, until it is home again.
    finaleActions.gone = (n) => !!rig && !rig.pile.isWhole(n - 1);
    // The page's own words by the title, faded out as the title comes apart and back as it comes home.
    let words = 1;
    finaleActions.words = () => words;
    finaleActions.dissolveLabel = "Dissolve";
    finaleActions.hint = "Click a day to knock it loose · sweep the pointer through the cubes · or press Dissolve";

    const shake = new THREE.Vector2();
    finaleHook.tile = (tile, i) => {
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
    // The dust's step: the air it is kept in (round the calendar, and the message once it stands), the pointer's stir, the
    // halo round the letters, the way home, and this frame's new grains let off and every grain moved.
    const point = new THREE.Vector3();
    const dust = (r: Rig, delta: number) => {
      const { pile } = r;
      const u = motes.u;
      dustClock += delta;
      u.clock.value = dustClock;
      u.dt.value = delta;
      u.floor.value = r.floorY;
      group.updateMatrixWorld(true);
      inverse.copy(group.matrixWorld).invert();
      u.eye.value.copy(camera.position).applyMatrix4(inverse);
      u.camRight.value.setFromMatrixColumn(camera.matrixWorld, 0).transformDirection(inverse);
      u.camUp.value.setFromMatrixColumn(camera.matrixWorld, 1).transformDirection(inverse);
      const e = frames[SLAB].elements;
      const { x: w, y: h } = place.slabSpan.value;
      u.air.value.set(e[12], e[13], e[14] + 0.8);
      const box = pile.stage === "spelt" ? pile.letterBox() : null;
      const wide = box ? Math.max(Math.abs(box.x0 - e[12]), Math.abs(box.x1 - e[12])) + 1 : 0;
      u.airRadii.value.set(Math.max(w * 0.75 + 0.6, wide), h * 0.62 + 0.6, 3.6);
      // The pointer's point in the air, as far off as the calendar, and how fast it moves there.
      if (pile.poking.on) {
        point.copy(pile.poking.o).addScaledVector(pile.poking.d, pile.poking.o.distanceTo(u.air.value));
        if (hadPoint && delta > 0) {
          const v = point.clone().sub(lastPoint).divideScalar(delta);
          if (v.length() > 14) v.setLength(14);
          stir.lerp(v, 0.3);
        }
        lastPoint.copy(point);
        hadPoint = true;
        u.pointer.value.copy(point);
      } else {
        hadPoint = false;
        u.pointer.value.set(0, 0, -1000);
      }
      stir.multiplyScalar(Math.exp(-delta * 4));
      u.pointerVel.value.copy(stir);
      // The halo: its points round the letters' edges once they stand, and the grains drawn in to them; and the loose
      // dust kept off the words.
      if (box && !ringed) {
        ringed = true;
        ring(box);
      }
      haloShown += ((box ? 1 : 0) - haloShown) * (1 - Math.exp(-delta * (box ? 0.5 : 4)));
      u.gather.value = haloShown;
      u.clear.value = box ? 1 : 0;
      // Home: once the last cube is in and the grains have had their time, nothing more to move.
      if (u.homeAt.value < 1e8 && pile.stage === "standing" && dustClock > u.homeAt.value + 3.6) {
        u.homeAt.value = 1e9;
        motes.rest();
      }
      const level = Math.min(0.45, shedThisFrame / 500) + (u.homeAt.value < 1e8 ? 0.2 : 0);
      if (shedThisFrame > 120) crumbleSound(Math.min(1, shedThisFrame / 600), 0);
      hissRef.current(level);
      shedThisFrame = 0;
      motes.step(gl);
    };
    // The points round the letters' edges: each front cube with an empty side, just beyond that side and a little back.
    const ring = (box: { x0: number; x1: number; y0: number; y1: number; z: number }) => {
      const front = lastSlots.filter((slot) => !slot.small && slot.layer === 0);
      if (!front.length) return;
      const s = front[0].s;
      const key = (x: number, y: number) => `${Math.round(x / s)},${Math.round(y / s)}`;
      const filled = new Set(front.map((slot) => key(slot.x, slot.y)));
      const points: number[] = [];
      for (const slot of front) {
        let nx = 0;
        let ny = 0;
        if (!filled.has(key(slot.x + s, slot.y))) nx += 1;
        if (!filled.has(key(slot.x - s, slot.y))) nx -= 1;
        if (!filled.has(key(slot.x, slot.y + s))) ny += 1;
        if (!filled.has(key(slot.x, slot.y - s))) ny -= 1;
        if (!nx && !ny) continue;
        const l = Math.hypot(nx, ny) || 1;
        points.push(slot.x + (nx / l) * s * 1.1, slot.y + (ny / l) * s * 1.1, slot.z - s * 0.5, 0);
      }
      const all = new Float32Array(points);
      const n = all.length / 4;
      // Shuffled, so that whichever share of them is used is spread all round the words.
      for (let k = n - 1; k > 0; k--) {
        const j = Math.floor(Math.random() * (k + 1));
        for (let c = 0; c < 4; c++) [all[k * 4 + c], all[j * 4 + c]] = [all[j * 4 + c], all[k * 4 + c]];
      }
      motes.ring(all, n);
      motes.u.words.value.set((box.x0 + box.x1) / 2, (box.y0 + box.y1) / 2, box.z - s * 0.5);
      motes.u.wordsHalf.value.set((box.x1 - box.x0) / 2 + s, (box.y1 - box.y0) / 2 + s, s * 1.5);
    };

    finaleHook.frame = (b, delta) => {
      title.updateMatrix();
      frames[T].copy(title.matrix);
      place.badgeGroup.updateMatrix();
      badges.forEach((badge, k) => {
        badge.pivot.updateMatrix();
        frames[T + 1 + k].multiplyMatrices(place.badgeGroup.matrix, badge.pivot.matrix);
      });
      place.slab.updateMatrix();
      frames[SLAB].copy(place.slab.matrix);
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
      if (out.finished) chord();
      clatter(out.impacts, now);
      for (const progress of out.snaps) snap(progress, now);
      while (pile.broken.length) crack(pile.broken.pop()!);
      dust(r, delta);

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
      r.cubes.visible = r.mirror.visible = pile.started || floorShown > 0 || warming > 0;
      motes.mesh.visible = motes.live || warming > 0;
      if (warming > 0) {
        warming--;
        r.floor.visible = true;
      }
      floorWorld.value = group.localToWorld(at.set(0, r.floorY, 0)).y;
      dirty ||= out.changed;
      if (dirty && now - shadeAt > 0.2) {
        dirty = false;
        shadeAt = now;
        shadeHeap(r);
      }
    };

    // A click (not a drag) on a day lets it go, pushed away from where it was struck; on the title, the title.
    let down: { x: number; y: number } | null = null;
    const onDown = (event: PointerEvent) => (down = { x: event.clientX, y: event.clientY });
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
        if (event.clientX < left - room || event.clientX > right + room || event.clientY < top - room || event.clientY > bottom + room) return;
        inverse.copy(group.matrixWorld).invert();
        const o = raycaster.ray.origin.clone().applyMatrix4(inverse);
        const d = raycaster.ray.direction.clone().transformDirection(inverse);
        const t = Math.abs(d.z) > 1e-3 ? (box.z - o.z) / d.z : 0;
        if (r.pile.collapse(o.addScaledVector(d, Math.max(0, t)))) burstSound(Math.max(-1, Math.min(1, ndc.x)));
        return;
      }
      if (r.pile.stage !== "standing") return;
      const targets: THREE.Object3D[] = tiles.filter((tile, i) => r.pile.isWhole(i) && tile.face.visible).map((tile) => tile.face);
      if (r.pile.isWhole(T) && title.visible) targets.push(title);
      const hit = raycaster.intersectObjects(targets, false)[0];
      if (!hit) return;
      const piece = hit.object === title ? T : tiles.findIndex((tile) => tile.face === hit.object);
      if (piece < 0) return;
      r.pile.breakPiece(piece, group.worldToLocal(hit.point.clone()));
    };
    dom.addEventListener("pointerdown", onDown);
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerdown", onFirst, { capture: true, once: true });

    // For testing from the console; `advance` runs the pile on by some seconds at once, for a slow test browser.
    (window as any).__cubes = {
      stage: () => rig?.pile.stage,
      hit: (n: number) => ready()?.pile.breakPiece(n, null),
      replay: () => rig?.pile.replay(),
      probe: () => ({ pointer, on: rig?.pile.poking.on, d: rig?.pile.poking.d.toArray(), o: rig?.pile.poking.o.toArray(), lean: rig?.pile.leanMost(), now: performance.now() / 1000 }),
      advance: (seconds: number) => {
        const begun = performance.now();
        for (let k = 0; k < seconds * 30 && rig; k++) {
          rig.pile.update(1 / 30, slots, performance.now() / 1000 + k / 30);
          dust(rig, 1 / 30);
        }
        if (rig) rig.heat.needsUpdate = true;
        return performance.now() - begun;
      }
    };

    return () => {
      alive = false;
      dom.removeEventListener("pointerdown", onDown);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerdown", onFirst, { capture: true });
      delete (window as any).__cubes;
      delete finaleHook.tile;
      delete finaleHook.frame;
      delete finaleActions.dissolve;
      delete finaleActions.again;
      delete finaleActions.gone;
      delete finaleActions.words;
      delete finaleActions.dissolveLabel;
      delete finaleActions.hint;
      putAway.forEach(([child, visible]) => (child.visible = visible));
      place.slab.visible = true;
      for (const tile of tiles) tile.face.visible = true;
      rig?.dispose();
      rig = null;
      hissRef.current(0);
      group.remove(motes.mesh);
      motes.dispose();
    };
  }, [built, camera, dom, gl]);

  return null;
}
