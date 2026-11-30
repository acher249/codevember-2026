/* eslint-disable @typescript-eslint/no-explicit-any -- TSL's node types do not model every operator. */
import * as THREE from "three/webgpu";
import { abs, attribute, clamp, color, cos, cross, dot, faceDirection, float, frontFacing, length, max, min, mix, mx_noise_float, normalize, sin, smoothstep, texture, transformNormalToView, varying, vec2, vec3 } from "three/tsl";
import { COLUMNS, FACE, ROWS, insideFace, type Calendar } from "../calendar/build";

// The paper butterflies, every one in a single draw. Each tile's face is cut six across and eight down, the cuts a little
// crooked; each pair of pieces side by side is one butterfly, hinged on the cut between them, so lying flat they are the
// face itself. Lifted, the pair folds up about its hinge and beats, the scissors take the rectangles in to the shape of
// wings, and the butterfly flies off on its own. The plate, frame and title come away later as pale flakes, cut the same
// way from their surfaces. Each butterfly's place, turn and wingbeat are worked out here on the CPU every frame and
// handed to the shader, which folds the two wings and colours them: the front printed with its part of the day's poster
// (read from an atlas of all thirty faces baked once at the start), the back plain paper, glowing through when lit from
// behind.

export const CUT = { columns: 6, rows: 8 };
export const PER_TILE = (CUT.columns / 2) * CUT.rows;
const FLAKES = { plate: 560, frame: 260, title: 300 };
// What a butterfly is doing.
export const REST = 0;
export const FLY = 1;
export const GATHER = 2;
export const HOME = 3;
export const GONE = 4;
// Where the flown ones drift while the rest go: most far off up and behind the calendar, soft in the lens; some up past the
// camera's shoulder, passing near it on the way.
const ROOSTS = [
  { centre: new THREE.Vector3(-2, 11.5, -15), spread: new THREE.Vector3(9, 2.5, 6) },
  { centre: new THREE.Vector3(5.5, 7.5, 8.5), spread: new THREE.Vector3(3, 1.5, 2.5) }
];
// The key light's direction, for the paper to glow through when the light is behind it.
const TO_KEY = new THREE.Vector3(-6, 8, 10).normalize();
// Each day's colour, as the calendar uses them, for the flakes to blush with in the message.
const TINTS = ["#7fb24a", "#8fb3d9", "#9a6cff", "#d9463f", "#5c8a3a", "#c9a24a", "#f08a3c", "#c9a86a", "#9aa0b0", "#d9a440", "#b4532a", "#c8b49a", "#6b8a4a", "#d0b060", "#d9a066", "#58c08a", "#3fa0a0", "#d94a4a", "#b08a6a", "#5a80c8", "#c060ff", "#5ac0b0", "#ff7a3a", "#d0b080", "#a0a0a8", "#4ab0e0", "#8a8070", "#e0a030", "#8f7dff", "#8f7dff"];

// All thirty faces drawn once, side by side, into one picture the butterflies' fronts read from: column by column, the
// top row at the top, each cell exactly a face.
export function bakeFaces(calendar: Calendar) {
  const target = new THREE.RenderTarget(COLUMNS * 256, ROWS * 320, { type: THREE.HalfFloatType, generateMipmaps: true, minFilter: THREE.LinearMipmapLinearFilter, magFilter: THREE.LinearFilter });
  const scene = new THREE.Scene();
  const camera = new THREE.OrthographicCamera(0, COLUMNS * FACE.w, ROWS * FACE.h, 0, 0.1, 2);
  camera.position.z = 1;
  for (const tile of calendar.tiles) {
    const face = new THREE.Mesh(tile.face.geometry, tile.face.material);
    face.position.set((tile.column + 0.5) * FACE.w, (ROWS - 1 - tile.row + 0.5) * FACE.h, 0);
    scene.add(face);
  }
  const clear = new THREE.Color();
  const bake = (renderer: THREE.WebGPURenderer) => {
    const before = renderer.getRenderTarget();
    renderer.getClearColor(clear);
    const alpha = renderer.getClearAlpha();
    renderer.setClearColor(0x000000, 0);
    renderer.setRenderTarget(target);
    renderer.render(scene, camera);
    renderer.setRenderTarget(before);
    renderer.setClearColor(clear, alpha);
  };
  return { texture: target.texture, bake, dispose: () => target.dispose() };
}

let seed = 41;
const random = () => ((seed = (seed * 16807) % 2147483647) - 1) / 2147483646;

// Points over a mesh's faces that look the camera's way (+z), as many as asked, spread by area.
function sampleFront(mesh: THREE.Mesh, count: number) {
  const g = mesh.geometry;
  const p = g.getAttribute("position");
  const index = g.getIndex();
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
    a.fromBufferAttribute(p, i0).applyMatrix4(mesh.matrixWorld);
    b.fromBufferAttribute(p, i1).applyMatrix4(mesh.matrixWorld);
    c.fromBufferAttribute(p, i2).applyMatrix4(mesh.matrixWorld);
    n.subVectors(b, a).cross(c.clone().sub(a));
    const s = n.length() / 2;
    if (s < 1e-6 || n.z / (s * 2) < 0.9) continue;
    keep.push(i0, i1, i2);
    total += s;
    area.push(total);
  }
  const out: THREE.Vector3[] = [];
  for (let k = 0; k < count; k++) {
    const r = random() * total;
    let lo = 0;
    let hi = area.length - 1;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (area[mid] < r) lo = mid + 1;
      else hi = mid;
    }
    a.fromBufferAttribute(p, keep[lo * 3]).applyMatrix4(mesh.matrixWorld);
    b.fromBufferAttribute(p, keep[lo * 3 + 1]).applyMatrix4(mesh.matrixWorld);
    c.fromBufferAttribute(p, keep[lo * 3 + 2]).applyMatrix4(mesh.matrixWorld);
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

export function buildFlock(calendar: Calendar, atlas: THREE.Texture) {
  seed = 41;
  calendar.group.updateMatrixWorld(true);
  const tiles = calendar.tiles.length;
  const fromTiles = tiles * PER_TILE;
  const flakeAt = [...sampleFront(calendar.plate, FLAKES.plate), ...sampleFront(calendar.frame, FLAKES.frame), ...sampleFront(calendar.title, FLAKES.title)];
  const count = fromTiles + flakeAt.length;

  // Each butterfly's six corners (in a face's uv), which tile it came from and what it is, and its colour if a flake.
  const cornersA = new Float32Array(count * 4);
  const cornersB = new Float32Array(count * 4);
  const cornersC = new Float32Array(count * 4);
  const meta = new Float32Array(count * 4);
  const tint = new Float32Array(count * 4);
  const rest = new Float32Array(count * 3);
  const tileOf = new Int16Array(count).fill(-1);
  const rowOf = new Uint8Array(count);
  const corner = (out: Float32Array, i: number, k: number, x: number, y: number) => {
    out[i * 4 + k] = x;
    out[i * 4 + k + 1] = y;
  };
  const size = new THREE.Vector2(FACE.w, FACE.h);
  for (const tile of calendar.tiles) {
    const t = tile.number - 1;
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
        rest[i * 3] = tile.centre.x + ((x10 + x11) / 2 - 0.5) * FACE.w;
        rest[i * 3 + 1] = tile.centre.y + ((y10 + y11) / 2 - 0.5) * FACE.h;
        rest[i * 3 + 2] = tile.centre.z;
      }
  }
  // The flakes: small pale pieces of the plate, the frame and the title, cut the same way, a little irregular.
  const plateColour = new THREE.Color("#e9cfa6").lerp(new THREE.Color("#f6efe2"), 0.3);
  const frameColour = new THREE.Color("#c99a62").lerp(new THREE.Color("#f6efe2"), 0.25);
  const titleColour = new THREE.Color("#efe7d6");
  flakeAt.forEach((p, f) => {
    const i = fromTiles + f;
    const w = (0.1 + random() * 0.05) / FACE.w;
    const h = (0.13 + random() * 0.06) / FACE.h;
    const j = () => (random() - 0.5) * 0.25;
    corner(cornersA, i, 0, -w + j() * w, -h / 2 + j() * h);
    corner(cornersA, i, 2, 0, -h / 2);
    corner(cornersB, i, 0, w + j() * w, -h / 2 + j() * h);
    corner(cornersB, i, 2, -w + j() * w, h / 2 + j() * h);
    corner(cornersC, i, 0, j() * w * 0.5, h / 2);
    corner(cornersC, i, 2, w + j() * w, h / 2 + j() * h);
    const source = f < FLAKES.plate ? plateColour : f < FLAKES.plate + FLAKES.frame ? frameColour : titleColour;
    const shade = 0.92 + random() * 0.12;
    tint.set([source.r * shade, source.g * shade, source.b * shade, 0], i * 4);
    meta.set([0, 0, 1, random()], i * 4);
    rest.set([p.x, p.y, p.z + 0.004], i * 3);
  });
  // The colour each turns toward in the message: the day it came from, or any day for a flake.
  const blush = new Float32Array(count * 3);
  const c = new THREE.Color();
  for (let i = 0; i < count; i++) {
    c.set(TINTS[tileOf[i] >= 0 ? tileOf[i] : Math.floor(random() * TINTS.length)]).lerp(new THREE.Color("#ffffff"), 0.25);
    blush.set([c.r, c.g, c.b], i * 3);
  }

  const geometry = wingGeometry();
  geometry.instanceCount = count;
  geometry.setAttribute("aA", new THREE.InstancedBufferAttribute(cornersA, 4));
  geometry.setAttribute("aB", new THREE.InstancedBufferAttribute(cornersB, 4));
  geometry.setAttribute("aC", new THREE.InstancedBufferAttribute(cornersC, 4));
  geometry.setAttribute("aMeta", new THREE.InstancedBufferAttribute(meta, 4));
  geometry.setAttribute("aTint", new THREE.InstancedBufferAttribute(tint, 4));
  geometry.setAttribute("aBlush", new THREE.InstancedBufferAttribute(blush, 3));
  // What changes every frame: where it is and how large (w), its turn, and its wings: their angle, how far it has become a
  // butterfly, how much it takes the light rather than glowing as the flat face did, and how far it blushes.
  const placed = new Float32Array(count * 4);
  const turned = new Float32Array(count * 4);
  const wings = new Float32Array(count * 4);
  const placedAttribute = new THREE.InstancedBufferAttribute(placed, 4).setUsage(THREE.DynamicDrawUsage);
  const turnedAttribute = new THREE.InstancedBufferAttribute(turned, 4).setUsage(THREE.DynamicDrawUsage);
  const wingsAttribute = new THREE.InstancedBufferAttribute(wings, 4).setUsage(THREE.DynamicDrawUsage);
  geometry.setAttribute("aPlaced", placedAttribute);
  geometry.setAttribute("aTurned", turnedAttribute);
  geometry.setAttribute("aWings", wingsAttribute);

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
  // The wing's normal: across its hinge and its outward line, the back (+z when flat) the dorsal side.
  const h3 = vec3(hinge, 0) as any;
  const out = vec3(outward.mul(ca).mul(right.select(float(1), float(-1))), sa) as any;
  const normalFlat = normalize(right.select(cross(out, h3), cross(h3, out))) as any;
  const worldNormal = varying(normalize(turn(normalFlat))) as any;

  const material = new THREE.MeshPhysicalNodeMaterial({ side: THREE.DoubleSide, alphaTest: 0.5, roughness: 0.82, metalness: 0 });
  material.positionNode = at.xyz.add(turn(local.mul(at.w))) as any;
  material.normalNode = transformNormalToView(worldNormal).mul(faceDirection) as any;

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

  // The front: its part of the day's face from the atlas, or the flake's own colour, warming to a day's in the message.
  const cell = clamp(vUv, 0.002, 0.998) as any;
  const atlasUv = vec2((varying(info.x) as any).add(cell.x).div(COLUMNS), float(ROWS - 1).sub(varying(info.y) as any).add(cell.y).div(ROWS)) as any;
  const fibre = mx_noise_float(vec3(vUv.mul(vec2(70, 55)), (varying(info.w) as any).mul(40))).mul(0.035).add(1) as any;
  const printed = kind.greaterThan(0.5).select(mix(varying(paint.xyz), varying(toward), (varying(wing.w) as any).mul(0.7)), texture(atlas, atlasUv).rgb) as any;
  const front = printed.mul(mix(float(1), fibre, lit)) as any;
  // The back: plain paper, the print showing faintly through.
  const back = mix(color("#efe8db"), front, 0.14).mul(fibre) as any;
  const paper = frontFacing.select(front, back) as any;
  // Lit from behind, the light comes through the sheet warm.
  const seen = worldNormal.mul(faceDirection) as any;
  const through = max(dot(seen, vec3(TO_KEY.x, TO_KEY.y, TO_KEY.z)).negate(), 0) as any;
  material.colorNode = paper.mul(lit) as any;
  material.specularIntensityNode = lit.mul(0.45) as any;
  material.emissiveNode = paper.mul(lit.oneMinus()).add(mix(back, front, 0.5).mul(color("#ffe6c4")).mul(through.mul(0.7).mul(lit))) as any;

  const mesh = new THREE.Mesh(geometry, material);
  mesh.frustumCulled = false;
  mesh.castShadow = true;
  mesh.receiveShadow = true;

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
  const warm = new Float32Array(count);
  for (let i = 0; i < count; i++) {
    for (let k = 0; k < 4; k++) seeds[i * 4 + k] = random() * 100;
    phase[i] = random() * Math.PI * 2;
    rate[i] = Math.PI * 2 * (4.2 + random() * 2.6);
    lane[i] = random() < 0.3 ? 1 : 0;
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
  const IDENTITY = new THREE.Quaternion();
  const curve = { path: null as THREE.CatmullRomCurve3 | null, at: 0, centre: new THREE.Vector3() };
  const home = { at: 0 };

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

  // Lifting off: the time it goes. It shows from now, flat where the face was, until then.
  const release = (i: number, at: number) => {
    state[i] = FLY;
    since[i] = at;
    launched[i] = 0;
    toRest(i);
    shown[i] = 1;
  };
  const releaseTile = (t: number, now: number, from: THREE.Vector2, axisX: number, axisZ: number) => {
    for (let k = 0; k < PER_TILE; k++) {
      const i = t * PER_TILE + k;
      const ux = (cornersA[i * 4 + 2] + cornersC[i * 4]) / 2;
      const uy = (cornersA[i * 4 + 3] + cornersC[i * 4 + 1]) / 2;
      release(i, now + 0.04 + Math.hypot(ux - from.x, (uy - from.y) * 1.25) * 0.55 + random() * 0.14);
      axis[i * 2] = axisX;
      axis[i * 2 + 1] = axisZ;
    }
  };
  // The flakes, as the plate's edge sweeping left to right reaches each (start: when it begins, over `span` seconds).
  const releaseFlakes = (start: number, span: number) => {
    for (let i = fromTiles; i < count; i++) {
      const x = rest[i * 3];
      order[i] = THREE.MathUtils.clamp((x + 7.5) / 15, 0, 1);
      release(i, start + (order[i] * 0.78 + random() * 0.22) * span);
      axis[i * 2] = x;
      axis[i * 2 + 1] = 0;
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

  // The message: every one given a place in the letters (`points`, x and y across the plane; `small` how many of them,
  // last, make the smaller line) and a time to arrive there, left to right as if written.
  const gather = (now: number, centre: THREE.Vector3, normal: THREE.Vector3, big: Float32Array, small: Float32Array, smallBelow: number) => {
    const across = new THREE.Vector3().crossVectors(new THREE.Vector3(0, 1, 0), normal).normalize();
    const upward = new THREE.Vector3().crossVectors(normal, across).normalize();
    basis.makeBasis(across, upward, normal);
    qText.setFromRotationMatrix(basis);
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
      const py = isBig ? big[n * 2 + 1] + 0.55 : small[(n - bigCount) * 2 + 1] - smallBelow;
      v.copy(centre).addScaledVector(across, px).addScaledVector(upward, py).addScaledVector(normal, (random() - 0.5) * 0.12);
      v.toArray(text, i * 3);
      textScale[i] = isBig ? 0.56 + random() * 0.12 : 0.3 + random() * 0.06;
      roll.setFromAxisAngle(zAxis, (random() - 0.5) * 0.7);
      qWant.copy(qText).multiply(roll).toArray(textTurn, i * 4);
      const xn = THREE.MathUtils.clamp(px / 13 + 0.5, 0, 1);
      arrive[i] = 4.2 + xn * 4.6 + (isBig ? 0 : 0.8) + random() * 1.1;
      if (state[i] !== FLY) toRest(i);
      state[i] = GATHER;
      shown[i] = 1;
      launched[i] = 1;
      grown[i] = 1;
    });
    curve.path = new THREE.CatmullRomCurve3([mean, new THREE.Vector3(-7, 6.5, -3), new THREE.Vector3(-6, 2.5, 4.5), new THREE.Vector3(4.5, 4, 5), new THREE.Vector3(3, 1.2, 2), centre.clone()], false, "centripetal");
    curve.at = now;
    curve.centre.copy(centre);
  };

  // Back to the calendar: each to where it came from, the flakes first (right to left, as the plate comes back) and the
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
        back2[i] = 3 + (t % COLUMNS) * 0.16 + Math.floor(t / COLUMNS) * 0.22 + rowOf[i] * 0.02 + random() * 0.4;
      } else back2[i] = 1 + (1 - order[i]) * 1.8 + random() * 0.35;
    }
  };

  const update = (raw: number, now: number) => {
    const dt = Math.min(raw, 1 / 20);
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
        // What it is steering for.
        let ax = 0;
        let ay = 0;
        let az = 0;
        let settle = 0;
        const fl = 0.55;
        const flx = (Math.sin(now * 1.9 + sd) + 0.5 * Math.sin(now * 4.1 + sd2)) * fl;
        const fly = Math.sin(now * 2.3 + sd2) * fl * 1.1;
        const flz = Math.sin(now * 1.6 + sd3) * fl;
        if (s === FLY) {
          const R = ROOSTS[lane[i]];
          const tx = R.centre.x + roost[o] + 2 * Math.sin(now * 0.13 + sd);
          const ty = R.centre.y + roost[o + 1] + 0.8 * Math.sin(now * 0.17 + sd2);
          const tz = R.centre.z + roost[o + 2] + 2 * Math.sin(now * 0.11 + sd3);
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
          const radius = THREE.MathUtils.lerp(2.8, 1.6, e);
          const cs = Math.cos(spin);
          const sn = Math.sin(spin);
          const mx = v.x + (bx * cs + bz * sn) * radius * 1.4;
          const my = v.y + (by + Math.sin(bx * 2.4 + g * 1.7) * 0.35) * radius * 0.6;
          const mz = v.z + (-bx * sn + bz * cs) * radius;
          settle = THREE.MathUtils.smootherstep(g, arrive[i] - 1.6, arrive[i] + 0.8);
          ax = THREE.MathUtils.lerp(mx, text[o], settle);
          ay = THREE.MathUtils.lerp(my, text[o + 1], settle);
          az = THREE.MathUtils.lerp(mz, text[o + 2], settle);
          const w = THREE.MathUtils.lerp(2.4, 4.2, settle);
          const fx2 = (1 - settle) * 1.4;
          vel[o] += ((ax - pos[o]) * w * w - 2 * w * vel[o] + flx * fx2) * dt;
          vel[o + 1] += ((ay - pos[o + 1]) * w * w - 2 * w * vel[o + 1] + fly * fx2) * dt;
          vel[o + 2] += ((az - pos[o + 2]) * w * w - 2 * w * vel[o + 2] + flz * fx2) * dt;
          // Settled on the air: wings slowly opening and closing.
          const slow = 0.3 + 0.55 * (0.5 + 0.5 * Math.sin(now * (1.1 + (sd2 % 1) * 0.9) + sd3)) ** 2;
          flap = THREE.MathUtils.lerp(flap, slow, settle);
        } else {
          // Home: toward where it lay, from a little above and in front, then down onto it.
          const land = THREE.MathUtils.smoothstep(r, back2[i] - 0.25, back2[i] + 0.55);
          const near = THREE.MathUtils.smoothstep(r, back2[i] - 1.8, back2[i] - 0.25);
          ax = rest[o];
          ay = rest[o + 1] + 0.5 * (1 - near);
          az = rest[o + 2] + 1.6 * (1 - near);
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
            pos[o] = THREE.MathUtils.lerp(pos[o], text[o] + Math.sin(now * 0.9 + sd) * 0.012, 1 - Math.exp(-dt * 6));
            pos[o + 1] = THREE.MathUtils.lerp(pos[o + 1], text[o + 1] + Math.sin(now * 1.1 + sd2) * 0.018, 1 - Math.exp(-dt * 6));
            pos[o + 2] = THREE.MathUtils.lerp(pos[o + 2], text[o + 2] + Math.sin(now * 0.8 + sd3) * 0.012, 1 - Math.exp(-dt * 6));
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
      let scale = shown[i];
      if (s === GATHER) scale *= THREE.MathUtils.lerp(1, textScale[i], THREE.MathUtils.smootherstep(g, arrive[i] - 1.6, arrive[i] + 0.8));
      placed[i * 4] = pos[o];
      placed[i * 4 + 1] = pos[o + 1];
      placed[i * 4 + 2] = pos[o + 2] + (s === FLY && tileHere ? Math.min(1, grown[i] * 8) * 0.002 : 0);
      placed[i * 4 + 3] = scale;
      turned.set(quat.subarray(i * 4, i * 4 + 4), i * 4);
      wings[i * 4] = theta[i];
      wings[i * 4 + 1] = grown[i];
      wings[i * 4 + 2] = tileHere ? Math.min(1, grown[i] * 2.5) : 1;
      // The blush comes on as it reaches its letter and fades again on the way home.
      if (s === GATHER) warm[i] = THREE.MathUtils.smootherstep(g, arrive[i] - 1, arrive[i] + 1.5);
      else warm[i] *= Math.exp(-raw * 1.5);
      wings[i * 4 + 3] = warm[i];
    }
    placedAttribute.needsUpdate = true;
    turnedAttribute.needsUpdate = true;
    wingsAttribute.needsUpdate = true;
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
  // The first time any of a tile's butterflies goes home, for its body to come back just before.
  const firstHome = (t: number) => {
    let first = Infinity;
    for (let k = 0; k < PER_TILE; k++) {
      const i = t * PER_TILE + k;
      if (state[i] === HOME) first = Math.min(first, back2[i]);
    }
    return first;
  };

  update(0, 0);
  return { mesh, count, fromTiles, releaseTile, releaseFlakes, hideTile, gather, goHome, update, flying, tileAtRest, busy, firstHome, home, curve, state, geometries: [geometry], materials: [material] };
}

export type Flock = ReturnType<typeof buildFlock>;
