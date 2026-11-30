/* eslint-disable @typescript-eslint/no-explicit-any -- TSL's node types do not model every operator. */
import * as THREE from "three/webgpu";
import { abs, attribute, clamp, color, cos, cross, dot, faceDirection, float, frontFacing, length, max, min, mix, mx_noise_float, normalize, sin, smoothstep, texture, transformNormalToView, varying, vec2, vec3 } from "three/tsl";
import type { Tile } from "../../shared/hub/spaces/calendar";

// The paper butterflies of the real calendar, every one in a single draw, all in the calendar's own frame (they are added to
// its group, so they hang and sway with it). Each tile's face is cut six across and eight down, the cuts a little crooked;
// each pair of pieces side by side is one butterfly, hinged on the cut between them, so lying flat they are the face itself.
// Lifted, the pair folds up about its hinge and beats, the scissors take the rectangles in to the shape of wings, and the
// butterfly flies off on its own. The slab, its frame, the title and the badges come away later as pale flakes, cut the
// same way from their surfaces, which become tiny butterflies too. Each one's place, turn and wingbeat are worked out here on
// the CPU every frame and handed to the shader, which folds the two wings and colours them: the front printed with its part
// of the day's face (read from an atlas of all thirty faces, drawn with the hub's own face shaders as the month is let go),
// the back plain paper, glowing through when lit from behind.

// The face of a tile, as the calendar has it (calendar.tsx): its size, its rounded corners, and how far in front of the
// tile's middle it lies.
export const FACE = { w: 0.97, h: 1.22, corner: 0.065, z: 0.152 };
export const GRID = { columns: 7, rows: 5 };
export const CUT = { columns: 6, rows: 8 };
export const PER_TILE = (CUT.columns / 2) * CUT.rows;
// How many flakes each thing that peels away gives.
export const FLAKES = { slab: 760, frame: 240, title: 300, badges: 120 };
const FLAKE_COUNT = FLAKES.slab + FLAKES.frame + FLAKES.title + FLAKES.badges;
// What a butterfly is doing.
const REST = 0;
const FLY = 1;
const GATHER = 2;
const HOME = 3;
const GONE = 4;
// Where the flown ones drift while the rest go, from the slab's middle: most far off up and behind the calendar, soft in the
// lens; some up past the camera's shoulder, passing near it on the way.
const ROOSTS = [
  { centre: new THREE.Vector3(-2, 9.5, -15), spread: new THREE.Vector3(9, 2.5, 6) },
  { centre: new THREE.Vector3(6, 5.5, 4.5), spread: new THREE.Vector3(3, 1.5, 2.5) }
];
// The sun's direction (calendar.tsx lights it from up and to the right, in front), for the paper to glow through when the
// light is behind it.
const TO_KEY = new THREE.Vector3(4, 5, 8).normalize();

const roundRect = (p: any, half: any, radius: number) => {
  const q = abs(p).sub(half).add(radius) as any;
  return length(max(q, 0)).add(min(max(q.x, q.y), 0)).sub(radius) as any;
};
const insideFace = (p: any) => roundRect(p.sub(0.5).mul(vec2(FACE.w, FACE.h)), vec2(FACE.w / 2, FACE.h / 2), FACE.corner).lessThan(0) as any;

// All thirty faces drawn once, side by side, into one picture the butterflies' fronts read from: the month in weeks, the
// first week at the top, each cell exactly a face. Drawn with each face's own material, as it looks from where the eye is,
// but without the glow of being pointed at.
export function bakeFaces(tiles: Tile[]) {
  const target = new THREE.RenderTarget(GRID.columns * 256, GRID.rows * 320, { type: THREE.HalfFloatType, generateMipmaps: true, minFilter: THREE.LinearMipmapLinearFilter, magFilter: THREE.LinearFilter });
  const scene = new THREE.Scene();
  const camera = new THREE.OrthographicCamera(0, GRID.columns * FACE.w, GRID.rows * FACE.h, 0, 0.1, 2);
  camera.position.z = 1;
  for (const tile of tiles) {
    const face = new THREE.Mesh(tile.face.geometry, tile.face.material);
    face.position.set((tile.column + 0.5) * FACE.w, (GRID.rows - 1 - tile.row + 0.5) * FACE.h, 0);
    face.frustumCulled = false;
    scene.add(face);
  }
  const clear = new THREE.Color();
  const bake = (renderer: THREE.WebGPURenderer) => {
    const held = tiles.map((tile) => [tile.uniforms.hover.value, tile.uniforms.sweep.value, tile.uniforms.warp.value]);
    for (const tile of tiles) {
      tile.uniforms.hover.value = 0;
      tile.uniforms.sweep.value = -1;
      tile.uniforms.warp.value = 0;
    }
    const before = renderer.getRenderTarget();
    renderer.getClearColor(clear);
    const alpha = renderer.getClearAlpha();
    renderer.setClearColor(0x000000, 0);
    renderer.setRenderTarget(target);
    renderer.render(scene, camera);
    renderer.setRenderTarget(before);
    renderer.setClearColor(clear, alpha);
    tiles.forEach((tile, i) => ([tile.uniforms.hover.value, tile.uniforms.sweep.value, tile.uniforms.warp.value] = held[i]));
  };
  return { texture: target.texture, bake, dispose: () => target.dispose() };
}

let seed = 41;
const random = () => ((seed = (seed * 16807) % 2147483647) - 1) / 2147483646;

// Points over a mesh's faces that look the calendar's way (+z in its group), as many as asked, spread by area, in the
// group's frame.
export function sampleFront(mesh: THREE.Mesh, group: THREE.Object3D, count: number) {
  const g = mesh.geometry;
  const p = g.getAttribute("position");
  const index = g.getIndex();
  const matrix = new THREE.Matrix4().copy(group.matrixWorld).invert().multiply(mesh.matrixWorld);
  const tri = index ? index.count / 3 : p.count / 3;
  const a = new THREE.Vector3();
  const b = new THREE.Vector3();
  const c = new THREE.Vector3();
  const n = new THREE.Vector3();
  const keep: number[] = [];
  const area: number[] = [];
  let total = 0;
  for (let t = 0; t < tri; t++) {
    const i0 = index ? index.getX(t * 3) : t * 3;
    const i1 = index ? index.getX(t * 3 + 1) : t * 3 + 1;
    const i2 = index ? index.getX(t * 3 + 2) : t * 3 + 2;
    a.fromBufferAttribute(p, i0).applyMatrix4(matrix);
    b.fromBufferAttribute(p, i1).applyMatrix4(matrix);
    c.fromBufferAttribute(p, i2).applyMatrix4(matrix);
    n.subVectors(b, a).cross(c.clone().sub(a));
    const s = n.length() / 2;
    if (s < 1e-6 || n.z / (s * 2) < 0.9) continue;
    keep.push(i0, i1, i2);
    total += s;
    area.push(total);
  }
  const out: THREE.Vector3[] = [];
  if (!keep.length) return out;
  for (let k = 0; k < count; k++) {
    const r = random() * total;
    let lo = 0;
    let hi = area.length - 1;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (area[mid] < r) lo = mid + 1;
      else hi = mid;
    }
    a.fromBufferAttribute(p, keep[lo * 3]).applyMatrix4(matrix);
    b.fromBufferAttribute(p, keep[lo * 3 + 1]).applyMatrix4(matrix);
    c.fromBufferAttribute(p, keep[lo * 3 + 2]).applyMatrix4(matrix);
    let u = random();
    let v = random();
    if (u + v > 1) {
      u = 1 - u;
      v = 1 - v;
    }
    out.push(a.clone().addScaledVector(b.sub(a), u).addScaledVector(c.sub(a), v));
  }
  return out;
}

// Two wings, each a small grid so they can bend: aG.x runs 0 (the left wing's outer edge) through 1 (the hinge) to 2 (the
// right wing's outer edge), aG.y 0 to 1 from tail to head.
function wingGeometry() {
  const steps = 5;
  const g: number[] = [];
  const index: number[] = [];
  for (let w = 0; w < 2; w++) {
    const base = g.length / 2;
    for (let j = 0; j <= steps; j++) for (let i = 0; i <= steps; i++) g.push(w + i / steps, j / steps);
    for (let j = 0; j < steps; j++)
      for (let i = 0; i < steps; i++) {
        const a = base + j * (steps + 1) + i;
        index.push(a, a + 1, a + steps + 2, a, a + steps + 2, a + steps + 1);
      }
  }
  const geometry = new THREE.InstancedBufferGeometry();
  const count = g.length / 2;
  geometry.setAttribute("position", new THREE.Float32BufferAttribute(new Float32Array(count * 3), 3));
  geometry.setAttribute("aG", new THREE.Float32BufferAttribute(g, 2));
  geometry.setIndex(index);
  return geometry;
}

export function buildFlock(tiles: Tile[], atlas: THREE.Texture) {
  seed = 41;
  const fromTiles = tiles.length * PER_TILE;
  const count = fromTiles + FLAKE_COUNT;

  // Each butterfly's six corners (in a face's uv), which tile it came from and what it is, and its colour if a flake.
  const cornersA = new Float32Array(count * 4);
  const cornersB = new Float32Array(count * 4);
  const cornersC = new Float32Array(count * 4);
  const meta = new Float32Array(count * 4);
  const tint = new Float32Array(count * 4);
  const rest = new Float32Array(count * 3);
  // Where on its tile's face it lies, for lifting it off the tile as the tile stands at that moment.
  const onFace = new Float32Array(count * 2);
  const tileOf = new Int16Array(count).fill(-1);
  const rowOf = new Uint8Array(count);
  const corner = (out: Float32Array, i: number, k: number, x: number, y: number) => {
    out[i * 4 + k] = x;
    out[i * 4 + k + 1] = y;
  };
  tiles.forEach((tile, t) => {
    // The cut: a grid over the face, its inner points nudged so no line runs quite straight; the outer edges stay true.
    const grid: number[] = [];
    for (let r = 0; r <= CUT.rows; r++)
      for (let c = 0; c <= CUT.columns; c++) {
        const inner = c > 0 && c < CUT.columns && r > 0 && r < CUT.rows;
        grid.push(c / CUT.columns + (c > 0 && c < CUT.columns ? (random() - 0.5) * 0.3 : 0) / CUT.columns, r / CUT.rows + (inner ? (random() - 0.5) * 0.3 : 0) / CUT.rows);
      }
    const at = (c: number, r: number) => [grid[(r * (CUT.columns + 1) + c) * 2], grid[(r * (CUT.columns + 1) + c) * 2 + 1]];
    for (let r = 0; r < CUT.rows; r++)
      for (let k = 0; k < CUT.columns / 2; k++) {
        const i = t * PER_TILE + r * (CUT.columns / 2) + k;
        const c = k * 2;
        const [x00, y00] = at(c, r);
        const [x10, y10] = at(c + 1, r);
        const [x20, y20] = at(c + 2, r);
        const [x01, y01] = at(c, r + 1);
        const [x11, y11] = at(c + 1, r + 1);
        const [x21, y21] = at(c + 2, r + 1);
        corner(cornersA, i, 0, x00, y00);
        corner(cornersA, i, 2, x10, y10);
        corner(cornersB, i, 0, x20, y20);
        corner(cornersB, i, 2, x01, y01);
        corner(cornersC, i, 0, x11, y11);
        corner(cornersC, i, 2, x21, y21);
        meta.set([tile.column, tile.row, 0, random()], i * 4);
        tileOf[i] = t;
        rowOf[i] = CUT.rows - 1 - r;
        // Where it sits: the middle of its hinge, on the face.
        onFace[i * 2] = ((x10 + x11) / 2 - 0.5) * FACE.w;
        onFace[i * 2 + 1] = ((y10 + y11) / 2 - 0.5) * FACE.h;
        rest[i * 3] = tile.home.x + onFace[i * 2];
        rest[i * 3 + 1] = tile.home.y + onFace[i * 2 + 1];
        rest[i * 3 + 2] = tile.home.z + FACE.z;
      }
  });
  // The flakes: small pale pieces, a little irregular; where they lie is only known as the slab is let go (setFlakes).
  for (let f = 0; f < FLAKE_COUNT; f++) {
    const i = fromTiles + f;
    const w = (0.09 + random() * 0.05) / FACE.w;
    const h = (0.12 + random() * 0.06) / FACE.h;
    const j = () => (random() - 0.5) * 0.25;
    corner(cornersA, i, 0, -w + j() * w, -h / 2 + j() * h);
    corner(cornersA, i, 2, 0, -h / 2);
    corner(cornersB, i, 0, w + j() * w, -h / 2 + j() * h);
    corner(cornersB, i, 2, -w + j() * w, h / 2 + j() * h);
    corner(cornersC, i, 0, j() * w * 0.5, h / 2);
    corner(cornersC, i, 2, w + j() * w, h / 2 + j() * h);
    meta.set([0, 0, 1, random()], i * 4);
  }
  // The colour each turns toward in the message: the day it came from, or any open day for a flake, lightened a little.
  const blush = new Float32Array(count * 3);
  const open = tiles.filter((tile) => tile.day.open);
  const c = new THREE.Color();
  const white = new THREE.Color("#ffffff");
  for (let i = 0; i < count; i++) {
    const tile = tileOf[i] >= 0 ? tiles[tileOf[i]] : open[Math.floor(random() * open.length)] ?? tiles[0];
    c.copy(tile.day.tint).lerp(white, 0.2);
    blush.set([c.r, c.g, c.b], i * 3);
  }

  // Packed into two buffers, what is fixed and what changes every frame, as a draw may read only so many.
  const geometry = wingGeometry();
  geometry.instanceCount = count;
  const fixed = new Float32Array(count * 24);
  const pack = () => {
    for (let i = 0; i < count; i++) {
      fixed.set(cornersA.subarray(i * 4, i * 4 + 4), i * 24);
      fixed.set(cornersB.subarray(i * 4, i * 4 + 4), i * 24 + 4);
      fixed.set(cornersC.subarray(i * 4, i * 4 + 4), i * 24 + 8);
      fixed.set(meta.subarray(i * 4, i * 4 + 4), i * 24 + 12);
      fixed.set(tint.subarray(i * 4, i * 4 + 4), i * 24 + 16);
      fixed.set(blush.subarray(i * 3, i * 3 + 3), i * 24 + 20);
    }
  };
  pack();
  const still = new THREE.InstancedInterleavedBuffer(fixed, 24);
  geometry.setAttribute("aA", new THREE.InterleavedBufferAttribute(still, 4, 0));
  geometry.setAttribute("aB", new THREE.InterleavedBufferAttribute(still, 4, 4));
  geometry.setAttribute("aC", new THREE.InterleavedBufferAttribute(still, 4, 8));
  geometry.setAttribute("aMeta", new THREE.InterleavedBufferAttribute(still, 4, 12));
  geometry.setAttribute("aTint", new THREE.InterleavedBufferAttribute(still, 4, 16));
  geometry.setAttribute("aBlush", new THREE.InterleavedBufferAttribute(still, 3, 20));
  // What changes every frame: where it is and how large (w), its turn, and its wings: their angle, how far it has become a
  // butterfly, how much it takes the light rather than glowing as the flat face did, and how far it blushes.
  const live = new Float32Array(count * 12);
  const moving = new THREE.InstancedInterleavedBuffer(live, 12);
  moving.setUsage(THREE.DynamicDrawUsage);
  geometry.setAttribute("aPlaced", new THREE.InterleavedBufferAttribute(moving, 4, 0));
  geometry.setAttribute("aTurned", new THREE.InterleavedBufferAttribute(moving, 4, 4));
  geometry.setAttribute("aWings", new THREE.InterleavedBufferAttribute(moving, 4, 8));

  // The shader. The vertex's place in its piece, from the piece's four corners; then the wing folded up about the hinge by
  // its angle, its tip curling a little, turned and placed.
  const gA = attribute("aA", "vec4") as any;
  const gB = attribute("aB", "vec4") as any;
  const gC = attribute("aC", "vec4") as any;
  const info = attribute("aMeta", "vec4") as any;
  const paint = attribute("aTint", "vec4") as any;
  const toward = attribute("aBlush", "vec3") as any;
  const at = attribute("aPlaced", "vec4") as any;
  const q = attribute("aTurned", "vec4") as any;
  const wing = attribute("aWings", "vec4") as any;
  const g = attribute("aG", "vec2") as any;
  const right = g.x.greaterThan(1) as any;
  const fx = right.select(g.x.sub(1), g.x) as any;
  const p00 = gA.xy;
  const p10 = gA.zw;
  const p20 = gB.xy;
  const p01 = gB.zw;
  const p11 = gC.xy;
  const p21 = gC.zw;
  const a0 = right.select(p10, p00);
  const a1 = right.select(p20, p10);
  const b0 = right.select(p11, p01);
  const b1 = right.select(p21, p11);
  const pieceUv = mix(mix(a0, a1, fx), mix(b0, b1, fx), g.y) as any;
  const metric = vec2(FACE.w, FACE.h);
  const mid = p10.add(p11).mul(0.5) as any;
  const hinge = normalize(p11.sub(p10).mul(metric)) as any;
  const d = pieceUv.sub(mid).mul(metric) as any;
  const along = dot(d, hinge) as any;
  const across = d.x.mul(hinge.y).sub(d.y.mul(hinge.x)) as any;
  const outward = vec2(hinge.y, hinge.x.negate()) as any;
  const angle = wing.x as any;
  const ca = cos(angle) as any;
  const sa = sin(angle) as any;
  const curl = across.mul(across).mul(wing.y).mul(1.4) as any;
  const local = vec3(hinge.mul(along).add(outward.mul(across.mul(ca))) as any, abs(across).mul(sa).add(curl) as any) as any;
  const turn = (v: any) => v.add(cross(q.xyz, cross(q.xyz, v).add(v.mul(q.w))).mul(2)) as any;
  // The wing's normal: across its hinge and its outward line, the back (+z when flat) the printed side.
  const h3 = vec3(hinge, 0) as any;
  const out = vec3(outward.mul(ca).mul(right.select(float(1), float(-1))), sa) as any;
  const normalFlat = normalize(right.select(cross(out, h3), cross(h3, out))) as any;
  const turnedNormal = varying(normalize(turn(normalFlat))) as any;

  const material = new THREE.MeshPhysicalNodeMaterial({ side: THREE.DoubleSide, alphaTest: 0.5, roughness: 0.82, metalness: 0 });
  material.positionNode = at.xyz.add(turn(local.mul(at.w))) as any;
  material.normalNode = transformNormalToView(turnedNormal).mul(faceDirection) as any;

  const vUv = varying(pieceUv) as any;
  const vWing = varying(vec2(right.select(fx, fx.oneMinus()), g.y)) as any;
  const kind = varying(info.z) as any;
  const life = varying(wing.y) as any;
  const lit = varying(wing.z) as any;
  // The scissors: as it comes alive the rectangle is trimmed to a fore wing, a hind wing and the root between them.
  const lobe = (c: [number, number], r: [number, number]) => length(vWing.sub(vec2(...c)).div(vec2(...r))).sub(1) as any;
  const shape = min(min(lobe([0.55, 0.66], [0.55, 0.4]), lobe([0.38, 0.27], [0.42, 0.3])), lobe([0, 0.5], [0.16, 0.4])) as any;
  const trim = smoothstep(0.25, 1, life) as any;
  const cutOut = shape.lessThan(trim.oneMinus().mul(3)) as any;
  const keep = kind.greaterThan(0.5).or(insideFace(vUv)).and(cutOut) as any;
  material.opacityNode = keep.select(float(1), float(0)) as any;

  // The front: its part of the day's face from the atlas, or the flake's own colour; both warming to a day's in the message.
  const cell = clamp(vUv, 0.002, 0.998) as any;
  const atlasUv = vec2((varying(info.x) as any).add(cell.x).div(GRID.columns), float(GRID.rows - 1).sub(varying(info.y) as any).add(cell.y).div(GRID.rows)) as any;
  const fibre = mx_noise_float(vec3(vUv.mul(vec2(70, 55)), (varying(info.w) as any).mul(40))).mul(0.035).add(1) as any;
  const warm = varying(wing.w) as any;
  const own = kind.greaterThan(0.5).select(varying(paint.xyz), texture(atlas, atlasUv).rgb) as any;
  const printed = mix(own, varying(toward), warm.mul(kind.greaterThan(0.5).select(float(0.75), float(0.35)))) as any;
  const front = printed.mul(mix(float(1), fibre, lit)) as any;
  // The back: plain paper, the print showing faintly through.
  const back = mix(color("#f1ebe0"), front, 0.16).mul(fibre) as any;
  const paper = frontFacing.select(front, back) as any;
  // Lit from behind, the light comes through the sheet warm.
  const seen = turnedNormal.mul(faceDirection) as any;
  const through = max(dot(seen, vec3(TO_KEY.x, TO_KEY.y, TO_KEY.z)).negate(), 0) as any;
  material.colorNode = paper.mul(lit).mul(0.7) as any;
  material.specularIntensityNode = lit.mul(0.3) as any;
  // Flat on its tile, it is the face exactly (unlit, as the face is); lifting off, it takes the light, keeping a little glow
  // of its own, and the sun through it when it is behind.
  material.emissiveNode = paper
    .mul(lit.oneMinus().add(lit.mul(0.28)))
    .add(mix(back, front, 0.5).mul(color("#ffe2bc")).mul(through.mul(0.85).mul(lit))) as any;

  const mesh = new THREE.Mesh(geometry, material);
  mesh.frustumCulled = false;

  // The state of every butterfly.
  const state = new Uint8Array(count);
  const since = new Float32Array(count);
  const launched = new Uint8Array(count);
  const pos = new Float32Array(count * 3);
  const vel = new Float32Array(count * 3);
  const quat = new Float32Array(count * 4);
  const theta = new Float32Array(count);
  const grown = new Float32Array(count);
  const shown = new Float32Array(count);
  const phase = new Float32Array(count);
  const rate = new Float32Array(count);
  const seeds = new Float32Array(count * 4);
  const lane = new Uint8Array(count);
  const roost = new Float32Array(count * 3);
  const axis = new Float32Array(count * 2);
  const text = new Float32Array(count * 3);
  const textTurn = new Float32Array(count * 4);
  const textScale = new Float32Array(count);
  const arrive = new Float32Array(count);
  const blob = new Float32Array(count * 3);
  const back2 = new Float32Array(count);
  const order = new Float32Array(count);
  const warmth = new Float32Array(count);
  for (let i = 0; i < count; i++) {
    for (let k = 0; k < 4; k++) seeds[i * 4 + k] = random() * 100;
    phase[i] = random() * Math.PI * 2;
    rate[i] = Math.PI * 2 * (4.2 + random() * 2.6);
    lane[i] = random() < 0.25 ? 1 : 0;
    const spread = ROOSTS[lane[i]].spread;
    roost.set([(random() * 2 - 1) * spread.x, (random() * 2 - 1) * spread.y, (random() * 2 - 1) * spread.z], i * 3);
    let x = 0;
    let y = 0;
    let z = 0;
    do {
      x = random() * 2 - 1;
      y = random() * 2 - 1;
      z = random() * 2 - 1;
    } while (x * x + y * y + z * z > 1);
    blob.set([x, y, z], i * 3);
    quat[i * 4 + 3] = 1;
    pos.set(rest.subarray(i * 3, i * 3 + 3), i * 3);
  }

  const v = new THREE.Vector3();
  const f = new THREE.Vector3();
  const up = new THREE.Vector3();
  const side = new THREE.Vector3();
  const basis = new THREE.Matrix4();
  const qNow = new THREE.Quaternion();
  const qWant = new THREE.Quaternion();
  const qText = new THREE.Quaternion();
  const qPose = new THREE.Quaternion();
  const IDENTITY = new THREE.Quaternion();
  const curve = { path: null as THREE.CatmullRomCurve3 | null, at: 0 };
  const home = { at: 0 };
  // Where the slab's middle is, that the roosts are found from.
  const centre = new THREE.Vector3();

  // A heading for one in flight: its head along its way (kept fairly level), its back up, rolling a little.
  const flightTurn = (vx: number, vy: number, vz: number, roll: number, out: THREE.Quaternion) => {
    f.set(vx, vy * 0.5, vz);
    if (f.lengthSq() < 1e-6) f.set(0, 1, 0);
    f.normalize();
    up.set(Math.sin(roll) * 0.4, 1, 0).normalize();
    side.crossVectors(f, up);
    if (side.lengthSq() < 1e-4) side.set(1, 0, 0);
    side.normalize();
    up.crossVectors(side, f);
    basis.makeBasis(side, f, up);
    return out.setFromRotationMatrix(basis);
  };
  const slerpTo = (i: number, target: THREE.Quaternion, k: number) => {
    qNow.fromArray(quat, i * 4).slerp(target, k).normalize().toArray(quat, i * 4);
  };
  const toRest = (i: number) => {
    pos.set(rest.subarray(i * 3, i * 3 + 3), i * 3);
    vel.fill(0, i * 3, i * 3 + 3);
    quat.set([0, 0, 0, 1], i * 4);
    theta[i] = 0;
    grown[i] = 0;
  };

  // Lifting off: the time it goes. It shows from now, flat where it lay, until then.
  const release = (i: number, at: number) => {
    state[i] = FLY;
    since[i] = at;
    launched[i] = 0;
    toRest(i);
    shown[i] = 1;
  };
  // A day's face going, nearest `from` (its uv) first, from its tile as the tile stands now (`pose`, in the group).
  const releaseTile = (t: number, now: number, from: THREE.Vector2, pose: THREE.Matrix4) => {
    qPose.setFromRotationMatrix(pose);
    for (let k = 0; k < PER_TILE; k++) {
      const i = t * PER_TILE + k;
      const ux = (cornersA[i * 4 + 2] + cornersC[i * 4]) / 2;
      const uy = (cornersA[i * 4 + 3] + cornersC[i * 4 + 1]) / 2;
      release(i, now + 0.04 + Math.hypot(ux - from.x, (uy - from.y) * 1.25) * 0.55 + random() * 0.14);
      v.set(onFace[i * 2], onFace[i * 2 + 1], FACE.z).applyMatrix4(pose).toArray(pos, i * 3);
      qPose.toArray(quat, i * 4);
      axis[i * 2] = tiles[t].home.x;
      axis[i * 2 + 1] = tiles[t].home.z;
    }
  };
  // Where the flakes lie, and their colours, once known (`points` and `colours` in the order of FLAKES); `middle` the slab's.
  const setFlakes = (points: THREE.Vector3[], colours: THREE.Color[], middle: THREE.Vector3) => {
    centre.copy(middle);
    for (let k = 0; k < FLAKE_COUNT; k++) {
      const i = fromTiles + k;
      const p = points[k] ?? middle;
      rest.set([p.x, p.y, p.z + 0.006], i * 3);
      const source = colours[k] ?? colours[0];
      const shade = 0.94 + random() * 0.1;
      tint.set([source.r * shade, source.g * shade, source.b * shade, 0], i * 4);
    }
    for (let i = fromTiles; i < count; i++) fixed.set(tint.subarray(i * 4, i * 4 + 4), i * 24 + 16);
    still.needsUpdate = true;
  };
  // The flakes, as an edge sweeping left to right reaches each (start: when it begins, over `span` seconds; `left` and
  // `width` the stretch it sweeps).
  const releaseFlakes = (start: number, span: number, left: number, width: number) => {
    for (let i = fromTiles; i < count; i++) {
      const x = rest[i * 3];
      order[i] = THREE.MathUtils.clamp((x - left) / width, 0, 1);
      release(i, start + (order[i] * 0.8 + random() * 0.2) * span);
      // Unseen until it lifts: till then the surface it is cut from is still there.
      shown[i] = 0;
      axis[i * 2] = x;
      axis[i * 2 + 1] = rest[i * 3 + 2];
    }
  };
  const hideTile = (t: number) => {
    for (let k = 0; k < PER_TILE; k++) {
      const i = t * PER_TILE + k;
      state[i] = REST;
      shown[i] = 0;
      toRest(i);
    }
  };

  // The message: every one given a place in the letters (`big` and `small`, x and y across the calendar's face from `at`;
  // `below` how far under the big lines the small one is) and a time to arrive there, left to right as if written.
  const gather = (now: number, at: THREE.Vector3, big: Float32Array, small: Float32Array, below: number, size = 1) => {
    const mean = new THREE.Vector3();
    let flying = 0;
    const bigCount = big.length / 2;
    const roll = new THREE.Quaternion();
    const zAxis = new THREE.Vector3(0, 0, 1);
    for (let i = 0; i < count; i++) {
      if (state[i] !== FLY) continue;
      mean.x += pos[i * 3];
      mean.y += pos[i * 3 + 1];
      mean.z += pos[i * 3 + 2];
      flying++;
    }
    mean.divideScalar(Math.max(1, flying));
    // Every butterfly, in a shuffled order, to a point.
    const ids = Array.from({ length: count }, (_, i) => i);
    for (let k = ids.length - 1; k > 0; k--) {
      const j = Math.floor(random() * (k + 1));
      [ids[k], ids[j]] = [ids[j], ids[k]];
    }
    ids.forEach((i, n) => {
      const isBig = n < bigCount;
      const px = isBig ? big[n * 2] : small[(n - bigCount) * 2];
      const py = isBig ? big[n * 2 + 1] + 0.3 * size : small[(n - bigCount) * 2 + 1] - below;
      v.copy(at).add(f.set(px, py, (random() - 0.5) * 0.1));
      v.toArray(text, i * 3);
      textScale[i] = (isBig ? 0.4 + random() * 0.1 : 0.2 + random() * 0.04) * Math.max(size, 0.6);
      // Facing the eye, each a little askew, its head up.
      roll.setFromAxisAngle(zAxis, (random() - 0.5) * 0.8);
      roll.toArray(textTurn, i * 4);
      const xn = THREE.MathUtils.clamp(px / (9 * size) + 0.5, 0, 1);
      arrive[i] = 4.2 + xn * 4.4 + (isBig ? 0 : 1) + random() * 1.1;
      if (state[i] !== FLY || now < since[i]) toRest(i);
      state[i] = GATHER;
      shown[i] = 1;
      launched[i] = 1;
      grown[i] = 1;
    });
    const c = at;
    curve.path = new THREE.CatmullRomCurve3(
      [mean, c.clone().add(new THREE.Vector3(-7, 4.5, -3)), c.clone().add(new THREE.Vector3(-6, 0.2, 3.5)), c.clone().add(new THREE.Vector3(4.5, 1.8, 3.8)), c.clone().add(new THREE.Vector3(3, -0.6, 1.6)), c.clone()],
      false,
      "centripetal"
    );
    curve.at = now;
  };

  // Back to the calendar: each to where it came from, the flakes first (right to left, as the slab comes back) and the
  // tiles' after, day by day.
  const goHome = (now: number) => {
    home.at = now;
    for (let i = 0; i < count; i++) {
      if (state[i] === REST || state[i] === GONE) continue;
      if (state[i] === FLY && now < since[i]) {
        // Not yet off: it simply lies back down.
        if (i < fromTiles) state[i] = REST;
        else {
          state[i] = GONE;
          shown[i] = 0;
        }
        toRest(i);
        continue;
      }
      state[i] = HOME;
      if (i < fromTiles) {
        const t = tileOf[i];
        back2[i] = 3 + tiles[t].column * 0.16 + tiles[t].row * 0.22 + rowOf[i] * 0.02 + random() * 0.4;
      } else back2[i] = 1 + (1 - order[i]) * 1.8 + random() * 0.35;
    }
  };

  const update = (raw: number, now: number) => {
    const dt = Math.min(raw, 1 / 8);
    const g = now - curve.at;
    const r = now - home.at;
    for (let i = 0; i < count; i++) {
      const s = state[i];
      const o = i * 3;
      const sd = seeds[i * 4];
      const sd2 = seeds[i * 4 + 1];
      const sd3 = seeds[i * 4 + 2];
      if (s === FLY || s === GATHER || s === HOME) {
        const u = now - since[i];
        if (s === FLY && u < 0) continue;
        if (!launched[i]) {
          launched[i] = 1;
          shown[i] = 1;
          vel[o] = (random() - 0.5) * 0.5;
          vel[o + 1] = 0.35 + random() * 0.45;
          vel[o + 2] = 0.8 + random() * 0.6;
        }
        if (s === FLY) grown[i] = Math.min(1, u / 1.1);
        // Wingbeats, now and then held in a glide.
        const glide = THREE.MathUtils.smoothstep(Math.sin(now * (0.5 + (sd % 1) * 0.4) + sd), 0.45, 0.85);
        phase[i] += rate[i] * dt * (1 - glide * 0.8);
        const beat = 0.55 + 0.82 * Math.sin(phase[i]);
        let flap = THREE.MathUtils.lerp(beat, 0.3, glide);
        let settle = 0;
        const fl = 0.55;
        const flx = (Math.sin(now * 1.9 + sd) + 0.5 * Math.sin(now * 4.1 + sd2)) * fl;
        const fly = Math.sin(now * 2.3 + sd2) * fl * 1.1;
        const flz = Math.sin(now * 1.6 + sd3) * fl;
        if (s === FLY) {
          const R = ROOSTS[lane[i]];
          const tx = centre.x + R.centre.x + roost[o] + 2 * Math.sin(now * 0.13 + sd);
          const ty = centre.y + R.centre.y + roost[o + 1] + 0.8 * Math.sin(now * 0.17 + sd2);
          const tz = centre.z + R.centre.z + roost[o + 2] + 2 * Math.sin(now * 0.11 + sd3);
          v.set(tx - pos[o], ty - pos[o + 1], tz - pos[o + 2]);
          const dist = v.length() || 1;
          const pull = Math.min(1, u / 3.5) * Math.min(dist * 0.35, 2.2);
          v.multiplyScalar(pull / dist);
          // The warm breeze from the left, and a spiral round the tile it left, both fading as it goes.
          const early = Math.exp(-u / 5);
          const sx = pos[o] - axis[i * 2];
          const sz = pos[o + 2] - axis[i * 2 + 1] + 0.6;
          const sl = Math.hypot(sx, sz) || 1;
          const swirl = 1.2 * Math.exp(-u / 4);
          const wx = v.x + 0.85 * early - (sz / sl) * swirl + (sx / sl) * 0.3 * swirl + flx;
          const wy = v.y + 0.55 * early + fly;
          const wz = v.z + 0.15 * early + (sx / sl) * swirl + (sz / sl) * 0.3 * swirl + flz;
          const k = 1 - Math.exp(-dt * 2.5);
          vel[o] += (wx - vel[o]) * k;
          vel[o + 1] += (wy - vel[o + 1]) * k;
          vel[o + 2] += (wz - vel[o + 2]) * k;
          vel[o + 1] += Math.cos(phase[i]) * 1.6 * dt * (1 - glide) * grown[i];
        } else if (s === GATHER) {
          // The murmuration: the flock as one loose, turning body sweeping round in front of the calendar, each one
          // peeling off it to its letter in turn.
          const path = curve.path!;
          const e = Math.min(1, g / 9.5);
          path.getPointAt(e * e * (3 - 2 * e), v);
          const spin = g * 0.7;
          const bx = blob[o];
          const by = blob[o + 1];
          const bz = blob[o + 2];
          const radius = THREE.MathUtils.lerp(2.6, 1.5, e);
          const cs = Math.cos(spin);
          const sn = Math.sin(spin);
          const mx = v.x + (bx * cs + bz * sn) * radius * 1.4;
          const my = v.y + (by + Math.sin(bx * 2.4 + g * 1.7) * 0.35) * radius * 0.6;
          const mz = v.z + (-bx * sn + bz * cs) * radius;
          settle = THREE.MathUtils.smootherstep(g, arrive[i] - 1.6, arrive[i] + 0.8);
          const ax = THREE.MathUtils.lerp(mx, text[o], settle);
          const ay = THREE.MathUtils.lerp(my, text[o + 1], settle);
          const az = THREE.MathUtils.lerp(mz, text[o + 2], settle);
          const w = THREE.MathUtils.lerp(2.4, 4.2, settle);
          const fx2 = (1 - settle) * 1.4;
          vel[o] += ((ax - pos[o]) * w * w - 2 * w * vel[o] + flx * fx2) * dt;
          vel[o + 1] += ((ay - pos[o + 1]) * w * w - 2 * w * vel[o + 1] + fly * fx2) * dt;
          vel[o + 2] += ((az - pos[o + 2]) * w * w - 2 * w * vel[o + 2] + flz * fx2) * dt;
          // Settled on the air: wings slowly opening and closing.
          const slow = 0.3 + 0.6 * (0.5 + 0.5 * Math.sin(now * (1.1 + (sd2 % 1) * 0.9) + sd3)) ** 2;
          flap = THREE.MathUtils.lerp(flap, slow, settle);
        } else {
          // Home: toward where it lay, from a little above and in front, then down onto it.
          const land = THREE.MathUtils.smoothstep(r, back2[i] - 0.25, back2[i] + 0.55);
          const near = THREE.MathUtils.smoothstep(r, back2[i] - 1.8, back2[i] - 0.25);
          const ax = rest[o];
          const ay = rest[o + 1] + 0.5 * (1 - near);
          const az = rest[o + 2] + 1.6 * (1 - near);
          const w = 0.9 + 2.4 * Math.min(1, r / back2[i]);
          vel[o] += ((ax - pos[o]) * w * w - 2 * w * vel[o] + flx * 0.6) * dt;
          vel[o + 1] += ((ay - pos[o + 1]) * w * w - 2 * w * vel[o + 1] + fly * 0.6) * dt;
          vel[o + 2] += ((az - pos[o + 2]) * w * w - 2 * w * vel[o + 2] + flz * 0.6) * dt;
          settle = land;
          flap *= 1 - land;
          if (land >= 1) {
            if (i < fromTiles) state[i] = REST;
            else {
              state[i] = GONE;
              shown[i] = 0;
            }
            toRest(i);
            continue;
          }
        }
        pos[o] += vel[o] * dt;
        pos[o + 1] += vel[o + 1] * dt;
        pos[o + 2] += vel[o + 2] * dt;
        // Turned to its way of flying, or as the message or its place on the calendar wants.
        flightTurn(vel[o], vel[o + 1], vel[o + 2], Math.sin(now * 1.3 + sd) * 0.8, qWant);
        if (s === GATHER) {
          qText.fromArray(textTurn, i * 4);
          qWant.slerp(qText, settle);
          if (g > arrive[i] + 0.8) {
            // Held on the air, just stirring.
            const hold = 1 - Math.exp(-dt * 6);
            pos[o] = THREE.MathUtils.lerp(pos[o], text[o] + Math.sin(now * 0.9 + sd) * 0.01, hold);
            pos[o + 1] = THREE.MathUtils.lerp(pos[o + 1], text[o + 1] + Math.sin(now * 1.1 + sd2) * 0.014, hold);
            pos[o + 2] = THREE.MathUtils.lerp(pos[o + 2], text[o + 2] + Math.sin(now * 0.8 + sd3) * 0.01, hold);
          }
        } else if (s === HOME) qWant.slerp(IDENTITY, settle);
        slerpTo(i, qWant, 1 - Math.exp(-dt * (s === FLY ? 5 * Math.min(1, u * 1.5) : 6)));
        if (s === HOME) {
          // Laid down exactly as it was cut, the wings flat and the scissors undone.
          const land = settle;
          pos[o] = THREE.MathUtils.lerp(pos[o], rest[o], land);
          pos[o + 1] = THREE.MathUtils.lerp(pos[o + 1], rest[o + 1], land);
          pos[o + 2] = THREE.MathUtils.lerp(pos[o + 2], rest[o + 2], land);
          grown[i] = 1 - land;
        }
        theta[i] = flap * Math.min(1, grown[i] * 1.6);
      }
    }
    // Into the buffers.
    for (let i = 0; i < count; i++) {
      const o = i * 3;
      const s = state[i];
      const tileHere = i < fromTiles;
      // A day's pieces open out a little as they come alive, to be seen as butterflies.
      let scale = shown[i] * (tileHere ? 1 + 0.3 * grown[i] : 1);
      if (s === GATHER) scale *= THREE.MathUtils.lerp(1, textScale[i], THREE.MathUtils.smootherstep(g, arrive[i] - 1.6, arrive[i] + 0.8));
      const l = i * 12;
      live[l] = pos[o];
      live[l + 1] = pos[o + 1];
      live[l + 2] = pos[o + 2] + (s === FLY && tileHere ? Math.min(1, grown[i] * 8) * 0.002 : 0);
      live[l + 3] = scale;
      live.set(quat.subarray(i * 4, i * 4 + 4), l + 4);
      live[l + 8] = theta[i];
      live[l + 9] = grown[i];
      live[l + 10] = tileHere ? Math.min(1, grown[i] * 2.5) : 1;
      // The blush comes on as it reaches its letter and fades again on the way home.
      if (s === GATHER) warmth[i] = THREE.MathUtils.smootherstep(g, arrive[i] - 1, arrive[i] + 1.5);
      else warmth[i] *= Math.exp(-raw * 1.5);
      live[l + 11] = warmth[i];
    }
    moving.needsUpdate = true;
  };

  // How many are in the air, out of all, for the sound.
  const flying = (now: number) => {
    let n = 0;
    for (let i = 0; i < count; i++) if ((state[i] === FLY && now >= since[i]) || state[i] === GATHER || state[i] === HOME) n++;
    return n / count;
  };
  const tileAtRest = (t: number) => {
    for (let k = 0; k < PER_TILE; k++) if (state[t * PER_TILE + k] !== REST) return false;
    return true;
  };
  const busy = () => {
    for (let i = 0; i < count; i++) if (state[i] === HOME) return true;
    return false;
  };
  // The first time any of a tile's butterflies goes home, for its body to come back before.
  const firstHome = (t: number) => {
    let first = Infinity;
    for (let k = 0; k < PER_TILE; k++) {
      const i = t * PER_TILE + k;
      if (state[i] === HOME) first = Math.min(first, back2[i]);
    }
    return first;
  };
  // Everything back as built, at once (for leaving).
  const reset = () => {
    for (let i = 0; i < count; i++) {
      state[i] = i < fromTiles ? REST : GONE;
      shown[i] = 0;
      warmth[i] = 0;
      toRest(i);
    }
    curve.path = null;
  };

  reset();
  update(0, 0);
  return { mesh, count, fromTiles, releaseTile, setFlakes, releaseFlakes, hideTile, gather, goHome, update, flying, tileAtRest, busy, firstHome, reset, centre, geometry, material };
}

export type Flock = ReturnType<typeof buildFlock>;
