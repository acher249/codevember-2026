"use client";

import { useFrame, useThree } from "@react-three/fiber";
import { useMemo } from "react";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import { mergeGeometries, mergeVertices } from "three/addons/utils/BufferGeometryUtils.js";
import {
  abs,
  attribute,
  cameraPosition,
  color,
  cos,
  float,
  max,
  mix,
  mx_noise_float,
  normalMap,
  normalize,
  positionGeometry,
  positionWorld,
  sin,
  smoothstep,
  sqrt,
  texture,
  transformNormalToView,
  uniform,
  uv,
  varying,
  vec2,
  vec3
} from "three/tsl";
import * as THREE from "three/webgpu";
import { useDispose } from "../shared/engine/dispose";
import { lehmer } from "../shared/engine/random";
import { fetchRetried, loadRetried, suspendRetried } from "../shared/engine/retry";
import { floorAt, inClearing, type Plant } from "./kelp";
import { CULL, look, seen, sendFirst } from "./cull";
import { underSea } from "./shade";
import { SWELL, sea, swayAt } from "./water";

/* eslint-disable @typescript-eslint/no-explicit-any -- TSL's node types do not model every operator. */

// Merged from position and normal only, whatever else each part carries.
function merge(parts: THREE.BufferGeometry[]) {
  const bare = parts.map((p) => {
    const g = new THREE.BufferGeometry();
    g.setAttribute("position", p.getAttribute("position"));
    if (!p.getAttribute("normal")) p.computeVertexNormals();
    g.setAttribute("normal", p.getAttribute("normal"));
    if (p.getIndex()) g.setIndex(p.getIndex());
    return g.getIndex() ? g.toNonIndexed() : g;
  });
  return mergeGeometries(bare);
}

// The floor: scanned sand and pebbles pushed up by their own heights, rippled sand between, scanned rocks heaped into
// reef, hundreds of loose stones, and everything that lives on it. The scans are CC0 from Poly Haven (see
// public/assets/17-kelp/CREDITS.txt); the living things are built here, each from many small parts, and they bend with
// the swell.

const ROOT = "/assets/17-kelp";

async function loadTexture(url: string, colour: boolean) {
  const tex = await loadRetried(new THREE.TextureLoader(), url);
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  tex.colorSpace = colour ? THREE.SRGBColorSpace : THREE.NoColorSpace;
  tex.anisotropy = 16;
  return tex;
}

// Every stone in a scan as its own geometry, standing on y = 0, centred, one unit at its largest; and a lighter one
// over the same points, about a seventh of the triangles (made beforehand with meshoptimizer), for small and far stones,
// where the normal map carries the detail the triangles no longer do.
async function loadRock(name: string, size: string) {
  const [gltf, diffuse, normal, lods, lodIndex] = await Promise.all([
    loadRetried(new GLTFLoader(), `${ROOT}/${name}/${name}.gltf`),
    loadTexture(`${ROOT}/${name}/textures/${name}_diff_${size}.jpg`, true),
    loadTexture(`${ROOT}/${name}/textures/${name}_nor_gl_${size}.jpg`, false),
    fetchRetried(`${ROOT}/${name}/${name}_lod.json`).then((r) => r.json() as Promise<{ pieces: Record<string, { offset: number; count: number }> }>),
    fetchRetried(`${ROOT}/${name}/${name}_lod.bin`).then((r) => r.arrayBuffer())
  ]);
  for (const t of [diffuse, normal]) t.flipY = false;
  const pieces: { geometry: THREE.BufferGeometry; light: THREE.BufferGeometry }[] = [];
  gltf.scene.updateMatrixWorld(true);
  gltf.scene.traverse((child) => {
    const mesh = child as THREE.Mesh;
    if (!(mesh as any).isMesh) return;
    const g = new THREE.BufferGeometry();
    for (const n of ["position", "normal", "uv"]) g.setAttribute(n, mesh.geometry.getAttribute(n).clone());
    g.setIndex(mesh.geometry.getIndex()!.clone());
    g.applyMatrix4(mesh.matrixWorld);
    g.computeBoundingBox();
    const box = g.boundingBox!;
    const size = box.getSize(new THREE.Vector3());
    const middle = box.getCenter(new THREE.Vector3());
    g.translate(-middle.x, -box.min.y, -middle.z);
    const largest = Math.max(size.x, size.y, size.z);
    g.scale(1 / largest, 1 / largest, 1 / largest);
    const piece = lods.pieces[mesh.name];
    const light = new THREE.BufferGeometry();
    for (const n of ["position", "normal", "uv"]) light.setAttribute(n, g.getAttribute(n));
    light.setIndex(piece ? new THREE.BufferAttribute(new Uint32Array(lodIndex, piece.offset * 4, piece.count), 1) : g.getIndex());
    pieces.push({ geometry: g, light });
  });
  return pieces.map(({ geometry, light }) => ({ geometry, light, diffuse, normal }));
}

async function loadFloor(fine: boolean) {
  const size = fine ? "2k" : "1k";
  // The coast scan's height map is not loaded: nothing reads it (the floor's relief is its own).
  const [coastDiffuse, coastNormal, sandDiffuse, sandNormal, rockDiffuse, rockNormal, ...rocks] = await Promise.all([
    loadTexture(`${ROOT}/coast_sand_rocks_02_diff_2k.jpg`, true),
    loadTexture(`${ROOT}/coast_sand_rocks_02_nor_gl_2k.jpg`, false),
    loadTexture(`${ROOT}/sand_diff_${size}.jpg`, true),
    loadTexture(`${ROOT}/sand_nor_${size}.jpg`, false),
    loadTexture(`${ROOT}/low_tide_rocks_diff_2k.jpg`, true),
    loadTexture(`${ROOT}/low_tide_rocks_nor_gl_2k.jpg`, false),
    loadRock("rock_moss_set_02", size),
    loadRock("rock_09", size),
    loadRock("rock_07", size),
    loadRock("namaqualand_boulder_03", size)
  ]);
  return { coastDiffuse, coastNormal, sandDiffuse, sandNormal, rockDiffuse, rockNormal, rocks: rocks.flat() };
}

export type FloorAssets = Awaited<ReturnType<typeof loadFloor>>;
export const useFloorAssets = (fine: boolean) => suspendRetried(() => loadFloor(fine), ["kelp-floor", fine]);

// Where the rocks lie: heaped in outcrops, one close by the start, and loose ones scattered between.
export type Stone = { x: number; z: number; y: number; size: number; turn: number; kind: number };
export const ROCK_KINDS = 10;
// Where the eye starts, low in the grass: nothing grows right on it.
const EYE = [0.9, 7.6];

export function placeStones(seed: number, plants: Plant[], fine: number) {
  const random = lehmer(seed);
  const stones: Stone[] = [];
  const outcrops = [
    [-2.4, 2.8, 1.5],
    [3.4, -1.5, 1.8],
    [-6.5, -4.5, 2.6],
    [7, 3.5, 1.6],
    [-1, -8, 2.4],
    [10, -7, 2.8],
    [-11, 3, 2.6],
    [2, 10.5, 1.2],
    [-4.5, 7.5, 1.4],
    [5.5, 8, 1.5],
    [-9, -10, 2.4],
    [13, 2, 2.4],
    [0.5, -13, 2.6],
    [-14, -3, 2.6],
    [-3.2, -2, 1.1],
    [4.5, 3.5, 0.9],
    [-7.5, 1.5, 1.6],
    [8.5, -2.5, 1.8],
    [-1.5, 5.2, 0.9],
    [6.5, -9.5, 2.2],
    [-12, 7.5, 2.4],
    [11, 8.5, 2],
    [-5.5, -12.5, 2.4],
    [1.5, -4.8, 1.2],
    [-16, -9, 2.8],
    [16, -4, 2.6]
  ];
  for (const [ox, oz, spread] of outcrops) {
    const n = Math.round((12 + random() * 12) * (0.5 + fine * 0.5));
    for (let i = 0; i < n; i++) {
      const a = random() * Math.PI * 2;
      const r = Math.sqrt(random()) * spread;
      const x = ox + Math.cos(a) * r;
      const z = oz + Math.sin(a) * r;
      if (Math.hypot(x - EYE[0], z - EYE[1]) < 1) continue;
      if (inClearing(x, z, 0.1)) continue;
      if (plants.some((p) => Math.hypot(p.x - x, p.z - z) < 0.45)) continue;
      const size = (0.35 + random() ** 1.5 * 1.7) * (1 - (r / spread) * 0.5);
      // The heaviest scan (the last) only for the big ones, where its detail shows.
      const kind = size > 1 ? Math.floor(random() * ROCK_KINDS) : Math.floor(random() * (ROCK_KINDS - 1));
      stones.push({ x, z, y: floorAt(x, z), size, turn: random() * Math.PI * 2, kind });
    }
  }
  // Loose stones everywhere between.
  for (let i = 0; i < 480 * fine; i++) {
    const a = random() * Math.PI * 2;
    const r = 1 + Math.sqrt(random()) * 17;
    const x = Math.cos(a) * r + 0.5;
    const z = Math.sin(a) * r + 2;
    if (Math.hypot(x - EYE[0], z - EYE[1]) < 0.7) continue;
    if (inClearing(x, z, 0.1)) continue;
    // Loose stones only from the light scans (the moss set's seven stones).
    stones.push({ x, z, y: floorAt(x, z), size: 0.12 + random() ** 2 * 0.35, turn: random() * Math.PI * 2, kind: Math.floor(random() * 7) });
  }
  return stones;
}

// The floor's mesh: rings round a point between the eye and the forest, very fine near it and coarse far off.
function floorGrid(rings: number, spokes: number, reach: number, cx: number, cz: number) {
  const points: number[] = [cx, floorAt(cx, cz), cz];
  const index: number[] = [];
  for (let r = 1; r <= rings; r++) {
    const radius = reach * Math.pow(r / rings, 2.3);
    for (let s = 0; s < spokes; s++) {
      const a = (s / spokes) * Math.PI * 2;
      const x = cx + Math.cos(a) * radius;
      const z = cz + Math.sin(a) * radius;
      points.push(x, floorAt(x, z), z);
    }
  }
  for (let s = 0; s < spokes; s++) index.push(0, 1 + ((s + 1) % spokes), 1 + s);
  for (let r = 1; r < rings; r++)
    for (let s = 0; s < spokes; s++) {
      const a = 1 + (r - 1) * spokes + s;
      const b = 1 + (r - 1) * spokes + ((s + 1) % spokes);
      index.push(a, b, a + spokes, b, b + spokes, a + spokes);
    }
  const whole = new THREE.BufferGeometry();
  whole.setAttribute("position", new THREE.Float32BufferAttribute(points, 3));
  whole.setIndex(index);
  whole.computeVertexNormals();
  // Cut into pieces sharing the points: the middle out to a few metres, and the rest in wedges, each with its own
  // bounds, so the wedges out of view (behind the eye, mostly) are skipped whole.
  const WEDGES = 12;
  const MIDDLE = 7;
  const inner = Math.ceil(rings * Math.pow(MIDDLE / reach, 1 / 2.3));
  const pieces = Array.from({ length: WEDGES + 1 }, () => [] as number[]);
  const tris = index.length / 3;
  for (let t = 0; t < tris; t++) {
    const a = index[t * 3];
    const ring = a === 0 ? 0 : Math.floor((a - 1) / spokes) + 1;
    const spoke = a === 0 ? 0 : (a - 1) % spokes;
    const piece = ring < inner ? 0 : 1 + Math.floor((spoke / spokes) * WEDGES);
    pieces[piece].push(index[t * 3], index[t * 3 + 1], index[t * 3 + 2]);
  }
  const box = new THREE.Box3();
  const v = new THREE.Vector3();
  return pieces.map((list) => {
    const g = new THREE.BufferGeometry();
    g.setAttribute("position", whole.getAttribute("position"));
    g.setAttribute("normal", whole.getAttribute("normal"));
    g.setIndex(list);
    box.makeEmpty();
    for (const i of list) box.expandByPoint(v.set(points[i * 3], points[i * 3 + 1], points[i * 3 + 2]));
    // Room for the relief the shader raises it by.
    box.expandByScalar(0.4);
    g.boundingBox = box.clone();
    g.boundingSphere = box.getBoundingSphere(new THREE.Sphere());
    return g;
  });
}

// Sand and pebbles: a scan of sand with stones bedded in it, heaving gently, giving way in drifts to clean sand rippled across the swell. Two scales of each, mixed by slow noise, so neither
// visibly repeats.
export function Sand({ assets, tint, fine }: { assets: FloorAssets; tint: string; fine: number }) {
  const sand = useMemo(() => uniform(new THREE.Color(tint)), []);
  sand.value.set(tint);
  const { mesh, pieces, material } = useMemo(() => {
    const pieces = fine > 0.8 ? floorGrid(460, 900, 52, 0.5, 4.5) : fine > 0.6 ? floorGrid(320, 600, 52, 0.5, 4.5) : floorGrid(220, 400, 52, 0.5, 4.5);
    const material = new THREE.MeshStandardNodeMaterial({ roughness: 0.92 });
    const COAST = 2.6;
    const reef = (p: any) => smoothstep(0.18, 0.42, mx_noise_float(vec3(p.x.mul(0.11).add(4), 9.3, p.z.mul(0.11)))) as any;
    const drift = (p: any) => smoothstep(-0.28, 0.22, mx_noise_float(vec3(p.x.mul(0.13), 2.1, p.z.mul(0.13)))) as any;
    const rippleAt = (p: any) => {
      const across = p.x.mul(SWELL.x).add(p.z.mul(SWELL.y)) as any;
      const wander = mx_noise_float(vec3(p.x.mul(0.25), 0, p.z.mul(0.25))).mul(1.4) as any;
      const phase = across.mul(11).add(wander) as any;
      const s = sin(phase) as any;
      return { h: s.mul(0.014), dh: cos(phase).mul(0.014 * 11) };
    };
    const heightAt = (p: any) => {
      const stones = drift(p) as any;
      // The stones themselves are real pebbles and the scan's normals; the bed between them only heaves gently.
      const bed = mx_noise_float(vec3(p.x.mul(1.3), 0.7, p.z.mul(1.3))).mul(0.025) as any;
      // Bedrock breaks through in patches, lumpy and raised.
      const rock = reef(p) as any;
      const lumps = mx_noise_float(vec3(p.x.mul(0.9), 3.3, p.z.mul(0.9)))
        .abs()
        .mul(0.16)
        .add(mx_noise_float(vec3(p.x.mul(2.7), 1.1, p.z.mul(2.7))).mul(0.03)) as any;
      return mix(mix(rippleAt(p).h, bed, stones), lumps, rock);
    };
    const base = positionGeometry as any;
    const near = smoothstep(30, 10, base.xz.sub(vec2(0.5, 4.5)).length()) as any;
    material.positionNode = base.add((vec3 as any)(0, heightAt(base).mul(near), 0)) as any;
    const P = positionWorld as any;
    // The slow patterning (where the stones drift, where bedrock shows, which scale of scan) changes over metres, so it
    // is worked out at the mesh's points, which lie centimetres apart near the eye, and blended between them.
    const stones = varying(drift(base)) as any;
    const wander = varying(mx_noise_float(vec3(base.x.mul(0.25), 0, base.z.mul(0.25))).mul(1.4)) as any;
    const across = P.x.mul(SWELL.x).add(P.z.mul(SWELL.y)) as any;
    const phase = across.mul(11).add(wander) as any;
    const r1 = { h: sin(phase).mul(0.014), dh: cos(phase).mul(0.014 * 11) };
    const coastUv = P.xz.div(COAST) as any;
    const coastFar = P.xz.div(COAST * 2.7).add(vec2(0.31, 0.67)) as any;
    const sandUv = P.xz.mul(0.62) as any;
    const far = varying(smoothstep(-0.3, 0.3, mx_noise_float(vec3(base.x.mul(0.09), 5.1, base.z.mul(0.09))))) as any;
    const coast = mix(texture(assets.coastDiffuse, coastUv), texture(assets.coastDiffuse, coastFar), far.mul(0.5)).rgb as any;
    const plain = texture(assets.sandDiffuse, sandUv).rgb.mul(r1.h.div(0.014).mul(0.07).add(1)) as any;
    const rock = varying(reef(base)) as any;
    const ROCK = 3.2;
    const rockUv = P.xz.div(ROCK) as any;
    const bedrock = mix(texture(assets.rockDiffuse, rockUv), texture(assets.rockDiffuse, P.xz.div(ROCK * 2.3).add(vec2(0.37, 0.71))), far.mul(0.6)).rgb as any;
    // Close to the eye, the sand scan again at about a third the size over the top, turned, so grains and small stones
    // still show under the nose; gone by a few metres, where they would only shimmer.
    const close = smoothstep(4.5, 1.2, P.sub(cameraPosition).length()) as any;
    const fineUv = P.xz.mul(1.9).add(vec2(0.17, 0.43)) as any;
    const grain = texture(assets.sandDiffuse, fineUv).rgb as any;
    const speckle = mix(float(1), grain.g.mul(1.6).add(0.3), close.mul(0.45)) as any;
    const tone = mix(mix(plain, coast, stones).mul(sand).mul(1.35), bedrock.mul(1.15), rock).mul(speckle) as any;
    material.colorNode = tone;
    // The scans' normals read straight in world space (u along x, v along z, up is y), not from screen-space
    // derivatives, whose frame jumps from triangle to triangle on a displaced mesh.
    const flat = (tex: THREE.Texture, at: any, strength: number) => {
      const n = (texture(tex, at) as any).rgb.mul(2).sub(1) as any;
      return vec3(n.x.mul(strength), n.z, n.y.mul(strength)) as any;
    };
    const fineN = flat(assets.sandNormal, fineUv, 0.9) as any;
    const bump = mix(mix(flat(assets.sandNormal, sandUv, 1), flat(assets.coastNormal, coastUv, 1.4), stones), flat(assets.rockNormal, rockUv, 1.6), rock).add(
      vec3(fineN.x, 0, fineN.z).mul(close.mul(0.7))
    ) as any;
    const swell = vec3(SWELL.x, 0, SWELL.y) as any;
    const rippleN = normalize(bump.sub(swell.mul(r1.dh.mul(stones.oneMinus()).mul(rock.oneMinus())))) as any;
    material.normalNode = transformNormalToView(rippleN) as any;
    underSea(material, tone, { normal: rippleN });
    const mesh = new THREE.Group();
    for (const g of pieces) mesh.add(new THREE.Mesh(g, material));
    return { mesh, pieces, material };
  }, [assets, sand, fine]);
  useDispose(...pieces, material);
  return <primitive object={mesh} />;
}

// The rocks: every stone in the scans, each drawn as one instanced mesh, crusted on top with pink coralline and green
// weed in patches.
export function Rocks({ assets, stones, crust }: { assets: FloorAssets; stones: Stone[]; crust: string[] }) {
  const tints = useMemo(() => [uniform(new THREE.Color()), uniform(new THREE.Color())], []);
  tints[0].value.set(crust[0]);
  tints[1].value.set(crust[1]);
  const meshes = useMemo(
    () =>
      assets.rocks
        .slice(0, ROCK_KINDS)
        .map((rock, kind) => {
          const mine = stones.filter((st) => st.kind === kind);
          const material = new THREE.MeshStandardNodeMaterial({ roughness: 0.9 });
          const scan = texture(rock.diffuse, uv()).rgb as any;
          const P = positionWorld as any;
          const N = normalize(attribute("normal", "vec3")) as any;
          const top = smoothstep(0.2, 0.75, N.y) as any;
          // Where the crust grows, and which kind, change over tens of centimetres: worked out at the scan's points.
          const patch = varying(smoothstep(-0.15, 0.25, mx_noise_float(P.mul(1.7)))) as any;
          const which = varying(smoothstep(-0.2, 0.2, mx_noise_float(P.mul(0.6).add(9)))) as any;
          const growth = mix(tints[0], tints[1], which) as any;
          const fuzz = scan.g.mul(0.6).add(0.75) as any;
          const tone = mix(scan.mul(0.9), scan.mul(growth).mul(fuzz).mul(2.2), top.mul(patch).mul(0.7)) as any;
          material.colorNode = tone;
          material.normalNode = normalMap(texture(rock.normal, uv())) as any;
          underSea(material, tone);
          // The big stones near the middle in full; small ones, and any far off, in the lighter cut.
          const near = (st: Stone) => st.size > 0.55 && Math.hypot(st.x - 0.5, st.z - 3) < 9;
          return [true, false].map((full) => {
            const these = mine.filter((st) => near(st) === full);
            const mesh = new THREE.InstancedMesh(full ? rock.geometry : rock.light, material, Math.max(1, these.length));
            const m = new THREE.Matrix4();
            const q = new THREE.Quaternion();
            these.forEach((st, i) => {
              q.setFromEuler(new THREE.Euler(0, st.turn, 0));
              m.compose(new THREE.Vector3(st.x, st.y - st.size * 0.18, st.z), q, new THREE.Vector3(st.size * 1.3, st.size, st.size * 1.2));
              mesh.setMatrixAt(i, m);
            });
            mesh.count = these.length;
            return mesh;
          });
        })
        .flat(),
    [assets, stones, tints]
  );
  useDispose(...new Set(meshes.map((m) => m.material as THREE.Material)));
  return (
    <>
      {meshes.map((m, i) => (
        <primitive key={i} object={m} />
      ))}
    </>
  );
}

// Pebbles and cobbles by the thousand, and grit: lumpy low balls, cheap enough to scatter thickly. Pebbles wear the
// scanned rock of the shore laid on from three sides; grit, small stones the colour of the sand, is packed thick on the
// floor in front of the eye's start, where it is seen close. Each is finely divided only within a few metres of the
// start, where its shape shows; further off a coarser ball does, at a quarter of the triangles.
const LOOK_AT = [1.1, 5.2];
function lump(detail: number) {
  // Welded first, so the normals are smooth across the faces rather than each face flat.
  const shape = mergeVertices(new THREE.IcosahedronGeometry(1, detail).deleteAttribute("normal").deleteAttribute("uv"));
  const p = shape.getAttribute("position") as THREE.BufferAttribute;
  const v = new THREE.Vector3();
  for (let i = 0; i < p.count; i++) {
    v.fromBufferAttribute(p, i);
    const bump = 1 + 0.12 * Math.sin(v.x * 3.1 + 1) * Math.sin(v.y * 2.7) + 0.08 * Math.sin(v.z * 5.3 + v.x * 2);
    v.multiplyScalar(bump);
    v.y = v.y * 0.75;
    p.setXYZ(i, v.x, v.y, v.z);
  }
  shape.computeVertexNormals();
  return shape;
}

export function Pebbles({ assets, count, plants, tint }: { assets: FloorAssets; count: number; plants: Plant[]; tint: string }) {
  const sandTint = useMemo(() => uniform(new THREE.Color(tint)), []);
  sandTint.value.set(tint);
  const { meshes, shapes, materials } = useMemo(() => {
    // Finest to coarsest: 320, 80 and 20 triangles. Grit, smaller, takes each one step coarser than the pebbles.
    const shapes = [lump(2), lump(1), lump(0)];
    const P = positionWorld as any;
    const N = normalize(attribute("normal", "vec3")) as any;
    const w = abs(N).pow(4) as any;
    const tri = (tex: THREE.Texture, k: number) =>
      texture(tex, P.yz.mul(k))
        .mul(w.x)
        .add(texture(tex, P.xz.mul(k)).mul(w.y))
        .add(texture(tex, P.xy.mul(k)).mul(w.z))
        .div(w.x.add(w.y).add(w.z)) as any;
    const stone = new THREE.MeshStandardNodeMaterial({ roughness: 0.85 });
    const stoneTone = tri(assets.rockDiffuse, 1.4).rgb.mul(1.15) as any;
    stone.colorNode = stoneTone;
    underSea(stone, stoneTone);
    // Grit takes the sand's own scan and tint, each stone a little lighter or darker, warmer or greyer.
    const grit = new THREE.MeshStandardNodeMaterial({ roughness: 0.9 });
    const shade = varying(mx_noise_float(P.mul(9)).mul(0.22).add(1)) as any;
    const gritTone = tri(assets.sandDiffuse, 3)
      .rgb.mul(sandTint)
      .mul(1.3)
      .mul(shade)
      .mul(mix(vec3(1, 1, 1), vec3(1.06, 0.98, 0.9), varying(mx_noise_float(P.mul(4).add(7)).mul(0.5).add(0.5)))) as any;
    grit.colorNode = gritTone;
    underSea(grit, gritTone);
    const m = new THREE.Matrix4();
    const q = new THREE.Quaternion();
    const scatter = (seed: number, total: number, sizes: [number, number], place: (random: () => number) => [number, number]) => {
      const random = lehmer(seed);
      const near: THREE.Matrix4[] = [];
      const far: THREE.Matrix4[] = [];
      for (let tries = 0; near.length + far.length < total && tries < total * 4; tries++) {
        const [x, z] = place(random);
        if (Math.hypot(x - EYE[0], z - EYE[1]) < 0.4) continue;
        if (plants.some((pl) => Math.hypot(pl.x - x, pl.z - z) < 0.25)) continue;
        const s = sizes[0] + random() ** 2.5 * (sizes[1] - sizes[0]);
        q.setFromEuler(new THREE.Euler((random() - 0.5) * 0.5, random() * Math.PI * 2, (random() - 0.5) * 0.5));
        m.compose(new THREE.Vector3(x, floorAt(x, z) - s * 0.25, z), q, new THREE.Vector3(s * (0.8 + random() * 0.6), s, s * (0.8 + random() * 0.6)));
        (Math.hypot(x - LOOK_AT[0], z - LOOK_AT[1]) < 4 ? near : far).push(m.clone());
      }
      return [near, far];
    };
    const sets = [
      {
        material: stone,
        detail: 0,
        lists: scatter(2909, count, [0.025, 0.155], (random) => {
          const a = random() * Math.PI * 2;
          const r = 0.6 + Math.pow(random(), 0.7) * 16;
          return [Math.cos(a) * r + 0.5, Math.sin(a) * r + 3];
        })
      },
      {
        material: grit,
        detail: 1,
        lists: scatter(2917, Math.round(count * 2.2), [0.006, 0.045], (random) => {
          // Most of it packed in front of the start, the rest spread thinly.
          const a = random() * Math.PI * 2;
          if (random() < 0.7) {
            const r = Math.sqrt(random()) * 4.5;
            return [LOOK_AT[0] + Math.cos(a) * r, LOOK_AT[1] + Math.sin(a) * r];
          }
          const r = Math.pow(random(), 0.7) * 14;
          return [Math.cos(a) * r + 0.5, Math.sin(a) * r + 2];
        })
      }
    ];
    const meshes = sets.flatMap(({ material, detail, lists }) =>
      lists.map((list, i) => {
        const mesh = new THREE.InstancedMesh(shapes[detail + i], material, Math.max(1, list.length));
        list.forEach((matrix, j) => mesh.setMatrixAt(j, matrix));
        mesh.count = list.length;
        return mesh;
      })
    );
    return { meshes, shapes, materials: [stone, grit] };
  }, [assets, count, plants, sandTint]);
  useDispose(...shapes, ...materials);
  return (
    <>
      {meshes.map((m, i) => (
        <primitive key={i} object={m} />
      ))}
    </>
  );
}

// Things that grow on the floor, many of one shape: each placed and turned by its own attributes rather than a matrix,
// so the swell can bend it by how high each point is.
type Placed = { x: number; y: number; z: number; size: number; turn: number; hue: number };

// Each placing grown into a clump of two or three close together, the others a little shorter, as grass comes up.
function clumped(placed: Placed[], seed: number, spread: number): Placed[] {
  const random = lehmer(seed);
  return placed.flatMap((p) => {
    const out = [p];
    const more = 1 + Math.floor(random() * 2);
    for (let i = 0; i < more; i++) {
      const a = random() * Math.PI * 2;
      const r = spread * (0.4 + random() * 0.6);
      const x = p.x + Math.cos(a) * r;
      const z = p.z + Math.sin(a) * r;
      out.push({ x, y: p.y + floorAt(x, z) - floorAt(p.x, p.z), z, size: p.size * (0.6 + random() * 0.35), turn: random() * Math.PI * 2, hue: (p.hue + random() * 0.3) % 1 });
    }
    return out;
  });
}

// Tufts in a ring round the foot of each plant given, a little clear of its holdfast.
function aroundHoldfasts(plants: Plant[], each: number): Placed[] {
  const random = lehmer(41);
  return plants.flatMap((p) =>
    Array.from({ length: each }, () => {
      const a = random() * Math.PI * 2;
      const r = (0.32 + random() * 0.55) * p.size;
      const x = p.x + Math.cos(a) * r;
      const z = p.z + Math.sin(a) * r;
      return { x, y: floorAt(x, z), z, size: 0.07 + random() ** 1.5 * 0.2, turn: random() * Math.PI * 2, hue: random() };
    })
  );
}

// Little grass round the foot of each: a few short tufts close about it.
function skirts(placed: Placed[], seed: number, each: number, sizes: [number, number]): Placed[] {
  const random = lehmer(seed);
  return placed.flatMap((p) =>
    Array.from({ length: each }, () => {
      const a = random() * Math.PI * 2;
      const r = 0.04 + random() * 0.12;
      const x = p.x + Math.cos(a) * r;
      const z = p.z + Math.sin(a) * r;
      return { x, y: p.y + floorAt(x, z) - floorAt(p.x, p.z), z, size: sizes[0] + random() * (sizes[1] - sizes[0]), turn: random() * Math.PI * 2, hue: random() };
    })
  );
}

type GrowOptions = { bend: number; height: number; rough?: number; tone?: (base: any, local: any) => any; glow?: number };
function grow(shape: THREE.BufferGeometry, placed: Placed[], palette: string[], options: GrowOptions) {
  // Nothing that sways grows on the crabs' clearing.
  if (options.bend > 0) placed = placed.filter((p) => !inClearing(p.x, p.z));
  const geometry = new THREE.InstancedBufferGeometry();
  for (const name of ["position", "normal"]) geometry.setAttribute(name, shape.getAttribute(name));
  geometry.setIndex(shape.getIndex());
  const at = new Float32Array(placed.length * 4);
  const turn = new Float32Array(placed.length * 4);
  placed.forEach((p, i) => {
    at.set([p.x, p.y, p.z, p.size], i * 4);
    turn.set([p.turn, p.hue, Math.random() * 100, 0], i * 4);
  });
  // The instances drawn are those in view, packed to the front each frame (cullGrown); the full lists are kept here.
  const atAttribute = new THREE.InstancedBufferAttribute(at.slice(), 4);
  const turnAttribute = new THREE.InstancedBufferAttribute(turn.slice(), 4);
  geometry.setAttribute("aAt", atAttribute);
  geometry.setAttribute("aTurn", turnAttribute);
  geometry.instanceCount = placed.length;
  // How far any point of one reaches from its foot, per metre of its size, before the water bends it: its height and its
  // reach across each at most the shape's own, and bending over only lowers a point, so √2 of that holds.
  shape.computeBoundingSphere();
  const reach = (shape.boundingSphere!.center.length() + shape.boundingSphere!.radius) * Math.SQRT2;
  const material = new THREE.MeshStandardNodeMaterial({ roughness: options.rough ?? 0.7, side: THREE.DoubleSide });
  const A = attribute("aAt", "vec4") as any;
  const R = attribute("aTurn", "vec4") as any;
  const spin = (v: any) => vec3(v.x.mul(cos(R.x)).sub(v.z.mul(sin(R.x))), v.y, v.x.mul(sin(R.x)).add(v.z.mul(cos(R.x)))) as any;
  const local = positionGeometry as any;
  const placedAt = () => {
    const rest = A.xyz.add(spin(local).mul(A.w)) as any;
    const high = local.y.div(options.height).clamp(0, 1) as any;
    const flutter = sin(sea.clock.mul(1.7).add(R.z).add(local.y.mul(9))).mul(0.15) as any;
    const off = swayAt(A.xyz).mul(high.mul(high).mul(options.bend).mul(A.w).mul(flutter.add(1))) as any;
    // Bent over rather than stretched: the further a point is carried aside, the lower it comes, keeping its length.
    const h = local.y.mul(A.w).max(0) as any;
    const aside = off.x.mul(off.x).add(off.z.mul(off.z)) as any;
    const drop = h.sub(sqrt(max(h.mul(h).sub(aside), h.mul(h).mul(0.08)))) as any;
    return rest.add(off).sub(vec3(0, drop, 0));
  };
  material.positionNode = placedAt();
  const normal = varying(spin(attribute("normal", "vec3"))) as any;
  material.normalNode = transformNormalToView(normalize(normal)) as any;
  const colours = palette.map((c) => color(c));
  const hue = R.y as any;
  let base: any = colours[0];
  colours.forEach((c, i) => {
    if (i > 0) base = mix(base, c, hue.mul(palette.length).greaterThan(i).select(1, 0));
  });
  const tone = options.tone ? options.tone(base, varying(local)) : base;
  material.colorNode = tone;
  underSea(material, tone, { normal, through: tone.mul(0.25), extra: options.glow ? tone.mul(options.glow) : undefined });
  const mesh = new THREE.Mesh(geometry, material);
  mesh.frustumCulled = false;
  // The water carries a point aside by up to 1.15 times its bend (with the flutter) per metre it sways.
  return { mesh, geometry, at, turn, atAttribute, turnAttribute, count: placed.length, order: new Int32Array(placed.length).fill(-1), shown: placed.length, reach, carry: options.bend * 1.15 };
}
type Grown = ReturnType<typeof grow>;

// How far the water sways a point at most just now: swayAt in water.ts, its swell, its eddy and the current's lean, each
// at its largest.
const sway = () => sea.swell.value + 0.047 + 2.2 * Math.hypot(sea.drift.value.x, sea.drift.value.y);

// Packs the instances that may show to the front of the buffers and draws only those; what lies wholly out of view costs
// nothing. Only what changed is copied and sent. At least one is always drawn, so the pipeline stays built.
function cullGrown(g: Grown, carried: number) {
  const src = g.at;
  const turn = g.turn;
  const dst = g.atAttribute.array as Float32Array;
  const dstTurn = g.turnAttribute.array as Float32Array;
  const k = g.reach + g.carry * carried;
  let n = 0;
  let first = -1;
  for (let i = 0; i < g.count; i++) {
    const o = i * 4;
    if (!seen(src[o], src[o + 1], src[o + 2], src[o + 3] * k)) continue;
    if (g.order[n] !== i) {
      if (first < 0) first = n;
      g.order[n] = i;
    }
    n++;
  }
  if (first < 0 && n === g.shown) return;
  if (first >= 0) {
    for (let j = first; j < n; j++) {
      const o = g.order[j] * 4;
      const d = j * 4;
      for (let c = 0; c < 4; c++) {
        dst[d + c] = src[o + c];
        dstTurn[d + c] = turn[o + c];
      }
    }
    sendFirst(g.atAttribute, n);
    sendFirst(g.turnAttribute, n);
  }
  g.shown = n;
  g.geometry.instanceCount = Math.max(1, n);
}

// Spots for growers: round the outcrops and over the sand, never under a kelp or in the eye's way.
// Out to near from the middle, or, given at, packed round that point instead.
function spots(seed: number, count: number, stones: Stone[], plants: Plant[], near: number, sizes: [number, number], onRock = 0.6, at?: [number, number]) {
  const random = lehmer(seed);
  const out: Placed[] = [];
  const big = stones.filter((s) => s.size > 0.5);
  let tries = 0;
  while (out.length < count && tries++ < count * 20) {
    let x: number;
    let z: number;
    if (random() < onRock && big.length) {
      const s = big[Math.floor(random() * big.length)];
      const a = random() * Math.PI * 2;
      const r = s.size * (0.55 + random() * 0.7);
      x = s.x + Math.cos(a) * r;
      z = s.z + Math.sin(a) * r;
    } else {
      const a = random() * Math.PI * 2;
      const r = at ? Math.sqrt(random()) * near : 0.8 + Math.sqrt(random()) * near;
      x = (at?.[0] ?? 0) + Math.cos(a) * r;
      z = (at?.[1] ?? 0) + Math.sin(a) * r;
    }
    // Clear of the eye itself at the start, low in the grass.
    if (Math.hypot(x - EYE[0], z - EYE[1]) < 0.45) continue;
    if (plants.some((p) => Math.hypot(p.x - x, p.z - z) < 0.3)) continue;
    // On top of a rock, if it lies on one.
    let y = floorAt(x, z);
    for (const s of stones) {
      const d = Math.hypot(s.x - x, s.z - z) / (s.size * 0.6);
      if (d < 1) y = Math.max(y, s.y + s.size * 0.75 * Math.sqrt(1 - d * d) - s.size * 0.15);
    }
    out.push({ x, y, z, size: sizes[0] + random() ** 2 * (sizes[1] - sizes[0]), turn: random() * Math.PI * 2, hue: random() });
  }
  return out;
}

// Meadows: tufts gathered thick round a few middles on the sand, thinning toward their edges.
function meadows(seed: number, count: number, middles: number, plants: Plant[], sizes: [number, number]) {
  const random = lehmer(seed);
  const centres = Array.from({ length: middles }, () => {
    const a = random() * Math.PI * 2;
    const r = 1.5 + Math.sqrt(random()) * 13;
    return { x: Math.cos(a) * r + 0.5, z: Math.sin(a) * r + 2, wide: 0.8 + random() * 1.6 };
  });
  const out: Placed[] = [];
  let tries = 0;
  while (out.length < count && tries++ < count * 10) {
    const c = centres[Math.floor(random() * centres.length)];
    const a = random() * Math.PI * 2;
    const r = (random() + random()) * 0.5 * c.wide * 1.4;
    const x = c.x + Math.cos(a) * r;
    const z = c.z + Math.sin(a) * r;
    if (Math.hypot(x - EYE[0], z - EYE[1]) < 0.45) continue;
    if (plants.some((p) => Math.hypot(p.x - x, p.z - z) < 0.3)) continue;
    const edge = 1 - r / (c.wide * 1.4);
    out.push({ x, y: floorAt(x, z), z, size: (sizes[0] + random() * (sizes[1] - sizes[0])) * (0.6 + edge * 0.4), turn: random() * Math.PI * 2, hue: random() });
  }
  return out;
}

// --- Shapes, each one unit tall, standing on y = 0. ---

// A sea urchin: a ball of long spines.
function urchinShape() {
  const random = lehmer(311);
  const parts: THREE.BufferGeometry[] = [new THREE.SphereGeometry(0.42, 12, 9)];
  for (let i = 0; i < 70; i++) {
    const d = new THREE.Vector3(random() - 0.5, random() * 0.9 - 0.25, random() - 0.5).normalize();
    const spine = new THREE.ConeGeometry(0.025, 0.6 + random() * 0.3, 3, 1);
    spine.translate(0, 0.42 + 0.3, 0);
    spine.applyQuaternion(new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), d));
    parts.push(spine);
  }
  const g = merge(parts.map((p) => p.toNonIndexed()));
  g.translate(0, 0.3, 0);
  return g;
}

// A sea star: five plump arms tapering from a raised middle.
function starShape() {
  const shape = new THREE.Shape();
  for (let i = 0; i <= 60; i++) {
    const a = (i / 60) * Math.PI * 2;
    const arm = Math.pow(Math.abs(Math.cos((a * 5) / 2)), 3);
    const r = 0.16 + 0.34 * arm;
    if (i === 0) shape.moveTo(Math.cos(a) * r, Math.sin(a) * r);
    else shape.lineTo(Math.cos(a) * r, Math.sin(a) * r);
  }
  const g = new THREE.ExtrudeGeometry(shape, { depth: 0.04, bevelEnabled: true, bevelThickness: 0.05, bevelSize: 0.06, bevelSegments: 3, curveSegments: 4 });
  g.rotateX(-Math.PI / 2);
  g.translate(0, 0.05, 0);
  return g;
}

// A tuft of weed: blades from one point, curving over.
function tuftShape(blades: number, salt: number, wide: number) {
  const random = lehmer(salt);
  const parts: THREE.BufferGeometry[] = [];
  for (let b = 0; b < blades; b++) {
    const a = random() * Math.PI * 2;
    const tall = 0.5 + random() * 0.5;
    const lean = 0.15 + random() * 0.35;
    const pts: number[] = [];
    const idx: number[] = [];
    const segs = 6;
    for (let i = 0; i <= segs; i++) {
      const u = i / segs;
      const w = wide * (1 - u * 0.8);
      const x = Math.cos(a) * lean * u * u;
      const z = Math.sin(a) * lean * u * u;
      pts.push(x - Math.sin(a) * w, tall * u, z + Math.cos(a) * w, x + Math.sin(a) * w, tall * u, z - Math.cos(a) * w);
      if (i < segs) idx.push(i * 2, i * 2 + 1, i * 2 + 2, i * 2 + 1, i * 2 + 3, i * 2 + 2);
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute("position", new THREE.Float32BufferAttribute(pts, 3));
    g.setIndex(idx);
    g.computeVertexNormals();
    parts.push(g.toNonIndexed());
  }
  return merge(parts);
}

// An anemone: a short column and a crown of tentacles, swaying.
function anemoneShape() {
  const random = lehmer(707);
  const parts: THREE.BufferGeometry[] = [new THREE.CylinderGeometry(0.22, 0.28, 0.35, 14, 1).translate(0, 0.17, 0).toNonIndexed()];
  for (let i = 0; i < 46; i++) {
    const a = random() * Math.PI * 2;
    const r = 0.06 + random() * 0.17;
    const out = new THREE.Vector3(Math.cos(a), 1.6 + random(), Math.sin(a)).normalize();
    const curve = new THREE.QuadraticBezierCurve3(
      new THREE.Vector3(Math.cos(a) * r, 0.34, Math.sin(a) * r),
      new THREE.Vector3(Math.cos(a) * r, 0.34, Math.sin(a) * r).addScaledVector(out, 0.3),
      new THREE.Vector3(Math.cos(a) * (r + 0.25), 0.75 + random() * 0.2, Math.sin(a) * (r + 0.25))
    );
    parts.push(new THREE.TubeGeometry(curve, 5, 0.018, 4, false).toNonIndexed());
  }
  return merge(parts);
}

// The same shape with each corner shared by the faces that meet there: built apart, a tuft's every corner is worked out
// two or three times over. Corners are joined only where position and normal both match (to a billionth), so creases
// keep their separate normals and it draws exactly the same triangles, lit the same, for well under half the vertex work.
function weld(shape: THREE.BufferGeometry) {
  const bare = new THREE.BufferGeometry();
  bare.setAttribute("position", shape.getAttribute("position"));
  bare.setAttribute("normal", shape.getAttribute("normal"));
  if (shape.getIndex()) bare.setIndex(shape.getIndex());
  return mergeVertices(bare, 1e-9);
}

export function Growth({ stones, plants, fine }: { stones: Stone[]; plants: Plant[]; fine: number }) {
  const camera = useThree((state) => state.camera);
  const grown = useMemo(() => {
    // Every shape welded: close to a million triangles of weed on Low, twice that on High, were the floor's largest
    // vertex cost.
    const grower = (shape: THREE.BufferGeometry, placed: Placed[], palette: string[], options: GrowOptions) => grow(weld(shape), placed, palette, options);
    const n = (count: number) => Math.max(4, Math.round(count * fine));
    const surf = spots(15, n(950), stones, plants, 14, [0.6, 1.2], 0.15);
    const turf = spots(17, n(900), stones, plants, 12, [0.14, 0.3], 0.4);
    return [
      grower(urchinShape(), spots(11, n(90), stones, plants, 9, [0.07, 0.12], 0.8), ["#3b1a4a", "#5b1f5c", "#24162e"], { bend: 0, height: 1, rough: 0.5 }),
      grower(starShape(), spots(12, n(30), stones, plants, 10, [0.14, 0.24], 0.6), ["#d45a1c", "#7a2a6a", "#c8402a", "#e09a3a"], {
        bend: 0,
        height: 1,
        rough: 0.8,
        tone: (base, local) => base.mul(mx_noise_float(local.mul(40)).mul(0.35).add(0.85))
      }),
      grower(tuftShape(14, 41, 0.035), spots(13, n(1000), stones, plants, 13, [0.25, 0.55], 0.5), ["#7a2a24", "#a2462a", "#5a6a26", "#3f5a22"], { bend: 0.5, height: 1 }),
      // Surfgrass: long bright ribbons scattered over the sand, and gathered into thick meadows, streaming with the water.
      grower(tuftShape(8, 47, 0.012), clumped(surf, 21, 0.14), ["#3a6a2a", "#4a742e", "#567e34"], { bend: 0.9, height: 1 }),
      // Short grass coming up round the foot of the surfgrass and the turf.
      grower(tuftShape(6, 71, 0.007), skirts([...surf, ...turf], 22, 3, [0.05, 0.13]), ["#4e6a2a", "#5e7430", "#6a7a34", "#44602a"], { bend: 0.6, height: 1 }),
      grower(tuftShape(18, 53, 0.016), meadows(16, n(1800), n(22), plants, [0.45, 1]), ["#36602a", "#44702c", "#527a34", "#5e823c"], { bend: 0.9, height: 1 }),
      // Tiny grass, thick on the floor in front of the eye's start, where it is seen close.
      grower(tuftShape(8, 67, 0.008), spots(18, n(1800), stones, plants, 3, [0.05, 0.14], 0.1, [1.1, 5.4]), ["#4e6a2a", "#5a7430", "#6a7a34", "#3e5a24"], { bend: 0.7, height: 1 }),
      // Grass and weed come up round the holdfasts of the big plants in front of the start, settling them into the floor.
      grower(tuftShape(6, 73, 0.009), aroundHoldfasts(plants.slice(0, 4), 24), ["#4e6a2a", "#5a7430", "#6a6a2c", "#7a3a24"], { bend: 0.6, height: 1 }),
      // Short fine turf among the stones.
      grower(tuftShape(10, 59, 0.014), clumped(turf, 23, 0.09), ["#4a6426", "#5e6e2c", "#3e5a26"], { bend: 0.6, height: 1 }),
      grower(anemoneShape(), spots(14, n(34), stones, plants, 8, [0.14, 0.24], 0.85), ["#4fa86a", "#d06a8a", "#e8c070"], {
        bend: 0.3,
        height: 0.9,
        tone: (base, local) => mix(base.mul(0.6), base.mul(1.3), smoothstep(0.3, 0.9, local.y))
      })
    ];
  }, [stones, plants, fine]);
  const meshes = grown.map((g) => g.mesh);
  useDispose(...meshes.flatMap((m) => [m.geometry, m.material as THREE.Material]));
  // Weed wholly out of view is not drawn: much of it, and most on a phone held upright.
  useFrame(() => {
    look(camera);
    const carried = sway();
    for (const g of grown) cullGrown(g, carried);
  }, CULL);
  return (
    <>
      {meshes.map((m, i) => (
        <primitive key={i} object={m} />
      ))}
    </>
  );
}
