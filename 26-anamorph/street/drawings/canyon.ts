import * as THREE from "three/webgpu";
import { Discard, Fn, If, abs, atan, attribute, cameraFar, cameraNear, cameraPosition, dot, exp, float, floor, fract, length, mix, modelPosition, mx_noise_float, normalize, normalMap, normalWorld, positionLocal, positionView, positionWorld, pow, select, sin, smoothstep, step, texture, uniform, uv, vec2, vec3, viewZToPerspectiveDepth } from "three/tsl";
import { type Drawing, EYE, type Scans, footprint, SLAB, shadeFor, walls, wakeAt, wobble } from "../drawings";

// The sidewalk breaks off at the brink of a deep sandstone canyon. Through the hole: the far wall of the canyon,
// terraced in red and cream strata, a waterfall pouring off a ledge in it into a turquoise pool, and a river winding away along the canyon floor seventy metres down. A world of its own under the street, lit
// by its own sun (painted into every surface's colour, with shadows and shade worked out once when it is built, so it
// costs no scene lights), hazy with distance. Once real the falls pour, the pool churns, the river runs, mist rises off
// the foot of the falls and drifts away downstream, and birds wheel far below.
// Metres; the sidewalk at y = 0, the canyon running across the view (along x) about 150 metres off, the river flowing
// to -x.

// Textures this drawing loads for itself, by name: given to `build` once loaded. `colour` for colour maps.
export const textures: Record<string, { url: string; colour?: boolean }> = {
  cliff: { url: "/assets/26-anamorph/canyon/cliff_side_diff_2k.jpg", colour: true },
  cliffNormal: { url: "/assets/26-anamorph/canyon/cliff_side_nor_gl_2k.jpg" },
  scrub: { url: "/assets/26-anamorph/canyon/aerial_grass_rock_diff_2k.jpg", colour: true }
};

// The hole: a broken-edged near-rectangle (a superellipse, ragged), long down the sidewalk.
const HOLE = { z: -2.25, a: 1.6, b: 2.55, n: 4 };
const RAGGED: [number, number, number][] = [
  [0.03, 3, 0.4],
  [0.022, 7, 1.9],
  [0.014, 13, 0.7],
  [0.009, 29, 2.6],
  [0.006, 53, 1.1]
];
const reach = (a: number) => Math.pow(Math.pow(Math.abs(Math.cos(a)) / HOLE.a, HOLE.n) + Math.pow(Math.abs(Math.sin(a)) / HOLE.b, HOLE.n), -1 / HOLE.n) * RAGGED.reduce((sum, [k, f, p]) => sum + k * Math.sin(f * a + p), 1);
// Whether a point on the ground (TSL, world xz) is inside the hole: the same broken superellipse as the edge. `grow`
// takes in a little more round it.
const inHole = (at: any, grow = 0) => {
  const d = at.sub(vec2(0, HOLE.z));
  const a = atan(d.y, d.x);
  const shape = pow(pow(abs(a.cos()).div(HOLE.a), HOLE.n).add(pow(abs(a.sin()).div(HOLE.b), HOLE.n)), -1 / HOLE.n);
  const rough = RAGGED.reduce((sum: any, [k, f, p]) => sum.add(sin(a.mul(f).add(p)).mul(k)), float(1));
  return step(length(d), shape.mul(rough).add(grow));
};

// The canyon's own sun: low on the left, a little behind the viewer, raking across the far wall so every buttress
// throws its shadow to the right.
const SUN = new THREE.Vector3(-0.82, 0.5, 0.3).normalize();
const SUNLIGHT = new THREE.Color(1.0, 0.8, 0.6).multiplyScalar(2.6);
const SKYLIGHT = new THREE.Color(0.42, 0.55, 0.75).multiplyScalar(0.45);
const HAZE = new THREE.Color(0.6, 0.68, 0.8);

// The land: a plateau just under the paving, the brink under the hole's near end with a sheer face below it, the floor
// FLOOR down (falling gently to -x, the way the river runs), and the far wall rising from its foot in terraces.
const PLATEAU = -1.4;
const FLOOR = -70;
const BRINK = 0.9;
const STEP = 8.5;
const farFoot = (x: number) => -176 - 0.0035 * x * x - 6 * wobble(x / 31, 0.3, 1);
const riverAt = (x: number) => -161 - 0.0035 * x * x + 7 * Math.sin(x / 43 + 1);
const groundAt = (x: number, z: number) => FLOOR + 0.025 * x + 0.45 + 0.5 * wobble(x / 17, z / 13, 4);
// The water's level: tilted with the floor.
const waterAt = (x: number) => FLOOR + 0.025 * x - 0.35;
// The falls: a stream along a ledge of the far wall pours over a notch in its edge into an alcove, landing in a pool.
const FALLS = { x: 22, lip: -207, top: -45, throw: 2.2, alcove: { z: -186, rx: 15, rz: 17 } };
const FALL_DROP = FALLS.top - waterAt(FALLS.x);
const FALL_TIME = Math.sqrt((2 * FALL_DROP) / 9.8);
const LANDING = new THREE.Vector3(FALLS.x, waterAt(FALLS.x), FALLS.lip + FALLS.throw * FALL_TIME);

// Steps in the rock where harder beds stand out as cliffs over slopes of scree weathered from softer ones, the beds
// thicker and thinner, rising and falling a little.
function terrace(y: number, x: number, z: number) {
  const shift = 1.5 * wobble(x / 41, z / 39, 7);
  const q = (y - FLOOR + shift) / STEP + 0.25 * Math.sin((y - FLOOR) / 13);
  const f = q - Math.floor(q);
  const rise = 0.3 * THREE.MathUtils.smoothstep(f, 0, 0.5) + 0.7 * THREE.MathUtils.smoothstep(f, 0.5, 0.78);
  return FLOOR + STEP * (Math.floor(q) + rise - 0.25 * Math.sin((y - FLOOR) / 13)) - shift;
}

function height(x: number, z: number) {
  const ground = groundAt(x, z);
  // Buttresses and side ravines in the far wall, and the brink's own ragged line.
  const bump = 10 * wobble(x / 27, z / 37, 1) + 4 * wobble(x / 8.7, z / 10.3, 2) + 1.4 * wobble(x / 2.9, z / 3.3, 5);
  const run = farFoot(x) - z + bump;
  let far = terrace(ground + (PLATEAU - ground) * Math.pow(THREE.MathUtils.clamp(run / 55, 0, 1), 0.8), x, z);
  // The alcove the falls has worn into the far wall: its floor level with the canyon's, its sides sheer.
  const e = Math.hypot((x - FALLS.x) / FALLS.alcove.rx, (z - FALLS.alcove.z) / FALLS.alcove.rz) + 0.04 * wobble(x / 3, z / 3, 9);
  far = THREE.MathUtils.lerp(ground, far, THREE.MathUtils.smoothstep(e, 1, 1.22));
  // The notch it pours through, standing a little proud of the land round it, and the stream's bed behind it.
  if (z < FALLS.lip + 2 && Math.abs(x - FALLS.x) < 12) far = Math.max(far, FALLS.top + 3 - Math.max(0, Math.abs(x - FALLS.x) - 7) * 0.8);
  if (z < FALLS.lip + 2 && Math.abs(x - FALLS.x) < 3.2) far = Math.min(far, FALLS.top);
  // The brink, just behind the hole's near edge, and the sheer face under it.
  const brink = BRINK + 0.5 * wobble(x / 2.3, 1, 3);
  const near = z > brink ? PLATEAU : terrace(Math.min(PLATEAU, PLATEAU - (brink - z) * 9 + bump * 0.15), x, z);
  // (Never above the plateau: nothing may stand up into the street.)
  let y = Math.min(PLATEAU, Math.max(ground, far, near));
  // The river's channel along the floor, the pool under the falls and the short run from it to the river.
  const water = waterAt(x);
  const across = Math.abs(z - riverAt(x));
  const wide = 7 + 1.5 * Math.sin(x / 19);
  // (Each cuts down only where it lies: elsewhere the land is left as it is.)
  const cut = (depth: number, mask: number) => (mask > 0 ? Math.min(y, water + 0.3 - (depth + 0.3) * mask) : y);
  y = cut(1.4, THREE.MathUtils.smoothstep(-across, -wide - 3, -wide + 1));
  const pool = Math.hypot(x - LANDING.x, z - LANDING.z);
  y = cut(2.5, THREE.MathUtils.smoothstep(-pool, -13, -6));
  const sx = THREE.MathUtils.clamp((x - LANDING.x) / -16, 0, 1);
  const outflow = Math.hypot(x - (LANDING.x - 16 * sx), z - THREE.MathUtils.lerp(LANDING.z, riverAt(LANDING.x - 16), sx));
  y = cut(1, THREE.MathUtils.smoothstep(-outflow, -5.5, -2.5));
  return y;
}

// Shadows and shade, worked out once: the land's height on a grid, to march toward the sun from every point of the
// terrain and to see how much of the sky each point sees.
function lookup() {
  const [x0, z0, step, nx, nz] = [-420, -560, 2.5, 337, 241];
  const grid = new Float32Array(nx * nz);
  for (let j = 0; j < nz; j++) for (let i = 0; i < nx; i++) grid[j * nx + i] = height(x0 + i * step, z0 + j * step);
  return (x: number, z: number) => {
    const fx = THREE.MathUtils.clamp((x - x0) / step, 0, nx - 1.001);
    const fz = THREE.MathUtils.clamp((z - z0) / step, 0, nz - 1.001);
    const i = Math.floor(fx);
    const j = Math.floor(fz);
    const [u, v] = [fx - i, fz - j];
    const a = grid[j * nx + i] * (1 - u) + grid[j * nx + i + 1] * u;
    const b = grid[(j + 1) * nx + i] * (1 - u) + grid[(j + 1) * nx + i + 1] * u;
    return a * (1 - v) + b * v;
  };
}

// The terrain: a fan of rings round the artist's eye (so it is about as fine on their screen near as far), crowded
// where the far wall stands. Each point carries how much sun and sky reach it.
function terrain(at: (x: number, z: number) => number) {
  const rings: number[] = [];
  for (let i = 0; i < 90; i++) rings.push(1.5 * Math.pow(140 / 1.5, i / 90));
  for (let r = 140; r < 272; r += 1) rings.push(r);
  for (let i = 1; i <= 50; i++) rings.push(272 * Math.pow(2200 / 272, i / 50));
  const around = 230;
  const positions: number[] = [];
  rings.forEach((r) => {
    for (let k = 0; k <= around; k++) {
      const u = (k / around) * 2 - 1;
      const a = 1.92 * (0.4 * u + 0.6 * u * u * u);
      const x = EYE.x + r * Math.sin(a);
      const z = EYE.z - r * Math.cos(a);
      positions.push(x, height(x, z), z);
    }
  });
  const index: number[] = [];
  const row = around + 1;
  for (let i = 0; i < rings.length - 1; i++)
    for (let k = 0; k < around; k++) {
      const a = i * row + k;
      index.push(a, a + 1, a + row, a + 1, a + row + 1, a + row);
    }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute("position", new THREE.Float32BufferAttribute(positions, 3));
  geometry.setIndex(index);
  geometry.computeVertexNormals();
  // Faces up: check a normal on the plateau behind the brink, and turn the winding if it points down.
  if (geometry.getAttribute("normal").getY(Math.floor(around / 2)) < 0) {
    for (let i = 0; i < index.length; i += 3) [index[i + 1], index[i + 2]] = [index[i + 2], index[i + 1]];
    geometry.setIndex(index);
    geometry.computeVertexNormals();
  }

  const count = positions.length / 3;
  const sun = new Float32Array(count);
  const sky = new Float32Array(count);
  for (let v = 0; v < count; v++) {
    sun[v] = sunAt(at, positions[v * 3], positions[v * 3 + 1] + 0.4, positions[v * 3 + 2]);
    sky[v] = skyAt(at, positions[v * 3], positions[v * 3 + 1] + 0.4, positions[v * 3 + 2]);
  }
  geometry.setAttribute("sun", new THREE.Float32BufferAttribute(sun, 1));
  geometry.setAttribute("sky", new THREE.Float32BufferAttribute(sky, 1));
  return geometry;
}

// How much of the sun reaches a point: how far the land stands above the line to it, softening with distance.
function sunAt(at: (x: number, z: number) => number, x: number, y: number, z: number) {
  const flat = Math.hypot(SUN.x, SUN.z);
  const [sx, sz, rise] = [SUN.x / flat, SUN.z / flat, SUN.y / flat];
  let worst = -1;
  for (let s = 0.8; s < 200; s *= 1.13) worst = Math.max(worst, (at(x + sx * s, z + sz * s) - y - s * rise) / (0.03 * s + 0.35));
  return 1 - THREE.MathUtils.smoothstep(worst, -1, 1);
}

// How much of the sky it sees: all round, how high the land rises against it.
function skyAt(at: (x: number, z: number) => number, x: number, y: number, z: number) {
  let open = 0;
  for (let k = 0; k < 8; k++) {
    const [dx, dz] = [Math.cos((k / 8) * Math.PI * 2), Math.sin((k / 8) * Math.PI * 2)];
    let rises = 0;
    [3, 9, 25, 60].forEach((s) => (rises = Math.max(rises, (at(x + dx * s, z + dz * s) - y) / s)));
    open += 1 - Math.sin(Math.atan(rises));
  }
  return open / 8;
}

// The falls: a sheet launched off the lip, curving out as it drops, spreading as it goes. uv runs across (x, -1 to 1)
// and down (y, 0 at the lip to 1 at the pool).
function sheet(width0: number, width1: number, offset: number) {
  const [across, down] = [10, 90];
  const positions: number[] = [];
  const uvs: number[] = [];
  for (let j = 0; j <= down; j++) {
    const v = j / down;
    const time = FALL_TIME * Math.sqrt(v);
    const y = FALLS.top - 4.9 * time * time;
    const z = FALLS.lip + FALLS.throw * time + Math.abs(offset) * 0.3;
    const w = THREE.MathUtils.lerp(width0, width1, Math.pow(v, 0.7));
    for (let i = 0; i <= across; i++) {
      const u = (i / across) * 2 - 1;
      positions.push(FALLS.x + offset + u * w * 0.5, y, z + (1 - u * u) * 0.4);
      uvs.push(u, v);
    }
  }
  const index: number[] = [];
  for (let j = 0; j < down; j++)
    for (let i = 0; i < across; i++) {
      const a = j * (across + 1) + i;
      // Facing +z, out of the alcove toward the viewer.
      index.push(a, a + across + 1, a + 1, a + 1, a + across + 1, a + across + 2);
    }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute("position", new THREE.Float32BufferAttribute(positions, 3));
  geometry.setAttribute("uv", new THREE.Float32BufferAttribute(uvs, 2));
  geometry.setIndex(index);
  geometry.computeVertexNormals();
  return geometry;
}

// The drawing's clock, eased: still at the swap, gathering to full speed as it wakes (the wake, summed), so nothing
// jumps as it comes alive.
const eased = (t: number) => {
  if (t >= 1.8) return t - 0.9;
  const x = t / 1.8;
  return 1.8 * (Math.pow(x, 6) - 3 * Math.pow(x, 5) + 2.5 * Math.pow(x, 4));
};

export function build(scans: Scans, extra: Record<string, THREE.Texture>): Drawing {
  const edge: THREE.Vector3[] = [];
  for (let k = 0; k < 720; k++) {
    const a = (k / 720) * Math.PI * 2;
    const r = reach(a);
    edge.push(new THREE.Vector3(Math.cos(a) * r, 0, HOLE.z + Math.sin(a) * r));
  }
  const real = new THREE.Group();
  const materials: THREE.Material[] = [];
  const geometries: THREE.BufferGeometry[] = [];
  const time = uniform(0);
  const m = new THREE.Matrix4();

  // ---------------------------------------------------------------------------------------------- Shared shading
  const p = positionWorld;
  const S = vec3(SUN.x, SUN.y, SUN.z);
  const sunlight = vec3(SUNLIGHT.r, SUNLIGHT.g, SUNLIGHT.b);
  const skylight = vec3(SKYLIGHT.r, SKYLIGHT.g, SKYLIGHT.b);
  // Air: further things fade into a pale blue haze, warmer toward the sun's side.
  const hazed = (colour: any) => {
    const far = length(p.sub(cameraPosition));
    const toward = dot(normalize(p.sub(cameraPosition)), vec3(SUN.x, 0, SUN.z).normalize()).max(0);
    const air = mix(vec3(HAZE.r, HAZE.g, HAZE.b), vec3(0.85, 0.72, 0.58), toward.mul(0.35));
    // And a veil of blue down in the depths, where the air lies still in the shade.
    const veil = smoothstep(-8, FLOOR, p.y).mul(0.2);
    return mix(mix(colour, vec3(0.2, 0.27, 0.38), veil), air, float(1).sub(exp(far.mul(-1 / 1400))).mul(0.8));
  };
  // The view's haze of air (Post) thickens with depth, and the chalk lies on the sidewalk, far nearer than the canyon
  // it shows: so everything down here gives a depth only a little past where its sight line leaves the crust of the
  // street (still in order along the line), and the haze over it is the haze over the chalk.
  const SEEN = 0.36;
  const shallow = viewZToPerspectiveDepth(positionView.z.mul(cameraPosition.y.add(SEEN).div(cameraPosition.y.sub(positionWorld.y)).mul(0.99).add(0.01).min(1)), cameraNear, cameraFar);
  // While it is parked deep under the street (a drawing), every vertex is folded to one point: nothing is drawn, and it
  // costs nothing. The artist's picture is taken with it in place.
  const folded = select(modelPosition.y.lessThan(-20), vec3(0, 0, 0), positionLocal);
  // Only what is seen through the hole is ever seen (the paving hides the rest), so anything whose sight line meets
  // the ground outside it is thrown away before it is shaded.
  const meets = cameraPosition.add(p.sub(cameraPosition).mul(cameraPosition.y.div(cameraPosition.y.sub(p.y).max(0.001))));
  const throughHole = Fn(([colour]: [any]) => {
    If(inHole(meets.xz, 0.08).lessThan(0.5), () => {
      Discard();
    });
    return colour;
  });
  const unlit = (colour: any, options: THREE.MeshBasicNodeMaterialParameters = {}) => {
    const material = new THREE.MeshBasicNodeMaterial(options);
    material.colorNode = throughHole(colour);
    material.depthNode = shallow;
    material.positionNode = folded;
    materials.push(material);
    return material;
  };

  // ---------------------------------------------------------------------------------------------- The canyon
  const ground = lookup();
  const land = terrain(ground);
  geometries.push(land);
  const n = normalize(normalWorld);
  const lum = (c: any) => dot(c, vec3(0.3, 0.59, 0.11));
  // Beds of sandstone and shale, each its own colour, banded by height, the bands wavering a little: paler higher up,
  // redder lower down, as the canyon cuts through older rock.
  const bed = floor(p.y.add(mx_noise_float(vec3(p.x.mul(0.015), p.z.mul(0.015), 3)).mul(3)).div(2.9));
  const hashA = fract(sin(bed.mul(12.9898)).mul(43758.5453));
  const hashB = fract(sin(bed.mul(78.233)).mul(24634.634));
  const pale = mix(vec3(0.62, 0.47, 0.32), vec3(0.72, 0.6, 0.45), hashA);
  const rust = mix(vec3(0.55, 0.27, 0.14), vec3(0.4, 0.22, 0.13), hashA);
  const strata = mix(rust, pale, step(mix(float(0.7), float(0.3), smoothstep(-60, -10, p.y)), hashB));
  // The scan's grain, laid on the faces of the walls, at two sizes so it never repeats.
  const wx = n.x.mul(n.x);
  const wz = n.z.mul(n.z);
  const side = (map: THREE.Texture, scale: number) => {
    const tx = texture(map, vec2(p.z, p.y.negate()).div(scale)).rgb;
    const tz = texture(map, vec2(p.x, p.y.negate()).div(scale)).rgb;
    return tx.mul(wx).add(tz.mul(wz)).div(wx.add(wz).add(0.0001));
  };
  // (Close to, on the ledge, a finer grain.)
  const close = smoothstep(40, 12, length(p.sub(cameraPosition)));
  const grain = mix(side(extra.cliff, 29), side(extra.cliff, 5), close);
  const broad = lum(side(extra.cliff, 97));
  // Desert varnish: dark streaks run down the faces from the ledges, where water has stained them over the ages.
  const varnish = smoothstep(0.15, 0.75, mx_noise_float(vec3(p.x.add(p.z).mul(0.22), p.y.mul(0.018), 5))).mul(smoothstep(0.1, 0.6, mx_noise_float(vec3(p.x.add(p.z).mul(0.05), p.y.mul(0.05), 6)).add(0.3)));
  const rock = mix(strata.mul(lum(grain).div(0.3)), grain.mul(1.15), 0.3).mul(broad.div(0.3).mul(0.5).add(0.5));
  const wallAlbedo = mix(rock, rock.mul(vec3(0.32, 0.27, 0.25)), varnish.mul(0.75));
  // Scrub and loose sand on the benches and the floor; greener down by the water.
  const scrubTex = texture(extra.scrub, p.xz.div(23)).rgb;
  const scrubBroad = texture(extra.scrub, p.xz.div(97).add(0.31)).rgb;
  // Sand and gravel washed down from the walls, with patches of dry scrub; greener down by the water.
  const sand = mix(vec3(0.42, 0.32, 0.23), vec3(0.5, 0.41, 0.31), lum(scrubBroad).mul(2.5).sub(0.6).clamp(0, 1)).mul(lum(scrubTex).div(0.32).mul(0.4).add(0.6));
  const benchAlbedo = mix(sand, scrubTex.mul(vec3(0.85, 0.8, 0.6)), smoothstep(0.1, 0.5, mx_noise_float(vec3(p.xz.mul(0.04), 2))).mul(0.45));
  const byWater = float(1).sub(smoothstep(0.6, 2.2, p.y.sub(FLOOR - 0.35).sub(p.x.mul(0.025))));
  const lush = mix(benchAlbedo, scrubTex.mul(vec3(0.5, 0.75, 0.4)), byWater.mul(0.8));
  // The ledge's top: bare sandstone, grit in its hollows and a little moss and grass in the cracks.
  const slick = texture(extra.cliff, p.xz.div(4.5)).rgb;
  const ledgeTop = mix(mix(vec3(lum(slick)), slick, 0.55).mul(0.8), scrubTex.mul(0.7), smoothstep(0.2, 0.6, mx_noise_float(vec3(p.xz.mul(0.9), 3))).mul(0.4));
  const albedo = mix(wallAlbedo, mix(lush, ledgeTop, close), smoothstep(0.78, 0.93, n.y));
  const sunSeen = attribute("sun", "float");
  const skySeen = attribute("sky", "float");
  // The walls' grain bent into the light: the scan's own relief across each face (its across and up laid on the
  // face's), and a coarser lumpiness.
  // (Only on the walls: laid on flat ground the scan would smear into stripes.)
  const bump = mix(side(extra.cliffNormal, 29), side(extra.cliffNormal, 5), close).mul(2).sub(1).mul(wx.add(wz).mul(1.4).min(1));
  const acrossFace = mix(vec3(1, 0, 0), vec3(0, 0, -1), wx.div(wx.add(wz).add(0.0001)));
  const relief = mx_noise_float(p.mul(0.35)).mul(0.2);
  const bent = n.add(acrossFace.mul(bump.x.mul(0.9))).add(vec3(0, 1, 0).mul(bump.y.mul(0.9))).add(vec3(relief, relief.mul(0.5), relief.negate()));
  const lit = dot(normalize(bent), S).max(0);
  const shading = sunlight.mul(lit.mul(sunSeen)).add(skylight.mul(skySeen).mul(n.y.mul(0.4).add(0.6))).add(vec3(0.1, 0.065, 0.04).mul(skySeen));
  const landMesh = new THREE.Mesh(land, unlit(hazed(albedo.mul(shading))));
  real.add(landMesh);

  // Trees and scrub: cottonwoods crowding the water, junipers scattered over the floor and the ledges. Each a rounded
  // clump, carrying its own colour and how much sun reaches it.
  const treeGeometry = new THREE.IcosahedronGeometry(1, 0);
  {
    // Smooth, as a clump of leaves is: each corner's normal straight out from the middle.
    const position = treeGeometry.getAttribute("position");
    const normal = treeGeometry.getAttribute("normal");
    for (let i = 0; i < position.count; i++) {
      const out = new THREE.Vector3().fromBufferAttribute(position, i).normalize();
      normal.setXYZ(i, out.x, out.y, out.z);
    }
  }
  geometries.push(treeGeometry);
  const trees: { x: number; y: number; z: number; r: number; tall: number; tint: number; sun: number }[] = [];
  for (let i = 0; i < 40000 && trees.length < 2600; i++) {
    const r = (k: number) => {
      const s = Math.sin(i * 12.9898 + k * 78.233) * 43758.5453;
      return s - Math.floor(s);
    };
    const x = -150 + r(1) * 300;
    const z = -30 - Math.pow(r(2), 0.9) * 295;
    const y = height(x, z);
    const water = waterAt(x);
    if (y < water + 0.4) continue;
    const steep = Math.hypot(height(x + 1, z) - height(x - 1, z), height(x, z + 1) - height(x, z - 1)) / 2;
    if (steep > 0.35) continue;
    // Thick by the water and on the canyon floor, sparse on the ledges.
    const wet = Math.exp(-Math.max(0, y - water) / 1.6);
    const floor = y < water + 4 ? 1 : 0.12;
    if (r(3) > 0.04 + wet * 0.9 + floor * 0.16) continue;
    const big = wet > 0.4 ? 0.7 + Math.pow(r(4), 2) * 1.4 : 0.3 + Math.pow(r(4), 2) * 0.6;
    trees.push({ x, y: y + big * 0.55, z, r: big, tall: wet > 0.4 ? 1.25 : 0.85, tint: r(5), sun: sunAt(ground, x, y + big * 1.2, z) });
  }
  const treeTint = new Float32Array(trees.length * 2);
  const treeMesh = new THREE.InstancedMesh(treeGeometry, undefined as any, trees.length);
  trees.forEach((tree, i) => {
    m.compose(new THREE.Vector3(tree.x, tree.y, tree.z), new THREE.Quaternion().setFromEuler(new THREE.Euler(0, tree.tint * 6.28, 0)), new THREE.Vector3(tree.r * (0.8 + tree.sun * 0.1), tree.r * tree.tall, tree.r * (1.25 - tree.tint * 0.4)));
    treeMesh.setMatrixAt(i, m);
    treeTint[i * 2] = tree.tint;
    treeTint[i * 2 + 1] = tree.sun;
  });
  treeGeometry.setAttribute("tint", new THREE.InstancedBufferAttribute(treeTint, 2));
  const tint = attribute("tint", "vec2");
  const leafy = mx_noise_float(p.mul(1.7)).mul(0.5).add(0.5);
  const leaves = mix(vec3(0.035, 0.05, 0.02), vec3(0.09, 0.11, 0.035), tint.x).mul(leafy.mul(0.6).add(0.6));
  const leafLight = sunlight.mul(dot(n, S).mul(0.8).add(0.2).max(0).mul(tint.y)).add(skylight.mul(n.y.mul(0.35).add(0.55)));
  treeMesh.material = unlit(hazed(leaves.mul(leafLight)));
  real.add(treeMesh);
  // Their shadows on the ground, thrown away from the sun.
  const shadowGeometry = new THREE.CircleGeometry(1, 10);
  shadowGeometry.rotateX(-Math.PI / 2);
  geometries.push(shadowGeometry);
  const shadows = new THREE.InstancedMesh(shadowGeometry, unlit(hazed(vec3(0.075, 0.07, 0.07).mul(skylight.mul(2.2)))), trees.length);
  const away = new THREE.Vector3(-SUN.x, 0, -SUN.z).normalize();
  trees.forEach((tree, i) => {
    const reach = (tree.r * tree.tall * 1.1) / Math.tan(Math.asin(SUN.y));
    const x = tree.x + away.x * reach * 0.6;
    const z = tree.z + away.z * reach * 0.6;
    m.compose(new THREE.Vector3(x, height(x, z) + 0.06, z), new THREE.Quaternion().setFromEuler(new THREE.Euler(0, Math.atan2(-away.x, -away.z), 0)), new THREE.Vector3(tree.r * 0.9 * tree.sun, 1, reach * 0.55 * tree.sun + 0.01));
    shadows.setMatrixAt(i, m);
  });
  real.add(shadows);

  // ---------------------------------------------------------------------------------------------- The water
  // The river and the pool: one sheet tilted with the floor, showing only where the land dips under it. Turquoise
  // where it is deep, the sky in it at a glance, running to -x; churned white where the falls land.
  const waterGeometry = new THREE.PlaneGeometry(560, 300, 1, 1);
  waterGeometry.rotateX(-Math.PI / 2);
  waterGeometry.translate(0, 0, -200);
  {
    const position = waterGeometry.getAttribute("position");
    for (let i = 0; i < position.count; i++) position.setY(i, waterAt(position.getX(i)));
  }
  geometries.push(waterGeometry);
  const flow = time.mul(1.6);
  const ripple = (dx: number, dz: number) => mx_noise_float(vec3(p.x.add(dx).add(flow).mul(0.8), p.z.add(dz).mul(1.6), time.mul(0.4)));
  const slope = vec2(ripple(0.15, 0).sub(ripple(-0.15, 0)), ripple(0, 0.15).sub(ripple(0, -0.15)));
  const waterN = normalize(vec3(slope.x.mul(0.9), 1, slope.y.mul(0.9)));
  const view = normalize(cameraPosition.sub(p));
  const fresnel = pow(float(1).sub(dot(view, waterN).max(0)), 5).mul(0.9).add(0.04);
  const toFalls = length(p.xz.sub(vec2(LANDING.x, LANDING.z)));
  const churn = mx_noise_float(vec3(p.x.mul(0.6), p.z.mul(0.6).sub(time.mul(0.8)), time.mul(0.9)));
  const foam = smoothstep(7, 1.5, toFalls.add(churn.mul(3))).add(smoothstep(0.55, 0.9, churn).mul(smoothstep(11, 4, toFalls)).mul(0.6)).add(smoothstep(0.45, 0.8, mx_noise_float(vec3(p.x.add(flow.mul(1.3)).mul(0.25), p.z.mul(0.9), time.mul(0.2)))).mul(0.25)).min(1);
  // How deep: by the middle of the river and the pool, shallow and sandy toward the banks.
  const riverMiddle = float(-161).sub(p.x.mul(p.x).mul(0.0035)).add(sin(p.x.div(43).add(1)).mul(7));
  const shoal = smoothstep(2, 8.5, abs(p.z.sub(riverMiddle))).mul(smoothstep(6, 12, toFalls));
  const deep = mix(mix(vec3(0.012, 0.1, 0.1), vec3(0.035, 0.18, 0.16), smoothstep(-1, 1, mx_noise_float(vec3(p.xz.mul(0.05), 1)))), vec3(0.3, 0.38, 0.27), shoal.mul(0.75));
  // At this low a glance it mirrors the far wall more than the sky.
  const mirrored = mix(vec3(0.36, 0.22, 0.15), vec3(0.55, 0.62, 0.72), smoothstep(0.5, 0.85, view.y));
  const waterColour = mix(mix(deep.mul(sunlight.mul(0.55).add(skylight)), mirrored, fresnel), vec3(0.95, 0.95, 0.93).mul(sunlight.mul(0.45).add(skylight)), foam.mul(0.85));
  real.add(new THREE.Mesh(waterGeometry, unlit(hazed(waterColour))));

  // ---------------------------------------------------------------------------------------------- The falls
  // Two sheets, a broad one and a thin strand beside it. Streaks in the water carried down at the speed it falls
  // (the time since it left the lip, less the clock), so they quicken as they drop.
  const fallSheets = [sheet(5.5, 10, 0), sheet(1.6, 3.4, -5.2)];
  geometries.push(...fallSheets);
  const v = uv().y;
  const u = uv().x;
  const along = v.sqrt().mul(FALL_TIME).sub(time);
  const streak = mx_noise_float(vec3(u.mul(9), along.mul(1.7), 0)).mul(0.6).add(mx_noise_float(vec3(u.mul(23), along.mul(3.1), 4)).mul(0.4));
  const core = smoothstep(1, 0.55, abs(u).add(mx_noise_float(vec3(u.mul(3), along.mul(0.6), 7)).mul(0.25)));
  const white = vec3(0.92, 0.94, 0.95).mul(streak.mul(0.25).add(0.85));
  const fallMaterial = unlit(hazed(white.mul(sunlight.mul(0.55).add(skylight.mul(1.2)))), { transparent: true, depthWrite: false });
  fallMaterial.opacityNode = core.mul(streak.mul(0.45).add(0.6)).mul(smoothstep(0, 0.03, v)).clamp(0, 1);
  fallSheets.forEach((geometry) => {
    const mesh = new THREE.Mesh(geometry, fallMaterial);
    mesh.renderOrder = 1;
    real.add(mesh);
  });

  // ---------------------------------------------------------------------------------------------- Mist
  // Soft clouds of spray off the foot of the falls, rising and drifting away downstream, each turned to face the
  // artist's eye.
  const MISTS = 14;
  const mistGeometry = new THREE.PlaneGeometry(1, 1);
  geometries.push(mistGeometry);
  const mistSeeds = Array.from({ length: MISTS }, (_, i) => {
    const r = (k: number) => {
      const s = Math.sin(i * 51.7 + k * 13.3) * 43758.5453;
      return s - Math.floor(s);
    };
    return { phase: r(1), size: 6 + r(2) * 9, side: (r(3) - 0.5) * 14, rise: 0.6 + r(4) * 0.8 };
  });
  mistGeometry.setAttribute("seed", new THREE.InstancedBufferAttribute(new Float32Array(mistSeeds.map((s) => s.phase)), 1));
  const thick = new THREE.InstancedBufferAttribute(new Float32Array(MISTS), 1);
  mistGeometry.setAttribute("thick", thick);
  const mq = uv().sub(0.5).mul(2);
  const puff = mx_noise_float(vec3(mq.mul(1.6), time.mul(0.15).add(attribute("seed", "float").mul(7))));
  const mistMaterial = unlit(hazed(vec3(0.95, 0.95, 0.95).mul(sunlight.mul(0.4).add(skylight.mul(1.3)))), { transparent: true, depthWrite: false });
  mistMaterial.opacityNode = smoothstep(1, 0.1, length(mq).add(puff.mul(0.35))).mul(attribute("thick", "float"));
  const mist = new THREE.InstancedMesh(mistGeometry, mistMaterial, MISTS);
  mist.renderOrder = 2;
  real.add(mist);
  const facing = new THREE.Quaternion().setFromRotationMatrix(new THREE.Matrix4().lookAt(EYE, LANDING, new THREE.Vector3(0, 1, 0)));
  const at = new THREE.Vector3();
  const size = new THREE.Vector3();
  const placeMist = (clock: number) => {
    mistSeeds.forEach((seed, i) => {
      // Each puff lives a cycle: born at the foot of the falls, rising and drifting downstream, swelling as it thins.
      const life = (seed.phase + clock * 0.045 * seed.rise) % 1;
      at.set(LANDING.x + seed.side * 0.6 - life * 14, LANDING.y + 2 + life * 18 * seed.rise, LANDING.z + 3 + life * 6);
      const s = seed.size * (0.6 + life * 0.9);
      size.set(s, s * 0.7, 1);
      m.compose(at, facing, size);
      mist.setMatrixAt(i, m);
      thick.setX(i, Math.sin(life * Math.PI) * 0.22);
    });
    mist.instanceMatrix.needsUpdate = true;
    thick.needsUpdate = true;
  };
  placeMist(0);

  // ---------------------------------------------------------------------------------------------- Birds
  // A few big dark birds wheeling over the canyon floor far below: each a pair of wings, gliding, beating now and then.
  const BIRDS = 6;
  const wingShape = new THREE.Shape();
  wingShape.moveTo(0, 0.18);
  [[0.45, 0.16], [1.05, 0.02], [1.12, -0.06], [0.7, -0.1], [0.35, -0.2], [0, -0.16]].forEach(([x, y]) => wingShape.lineTo(x, y));
  const wingGeometry = new THREE.ShapeGeometry(wingShape);
  wingGeometry.rotateX(-Math.PI / 2);
  geometries.push(wingGeometry);
  // (A thin card, seen from above and below.)
  const birds = new THREE.InstancedMesh(wingGeometry, unlit(hazed(vec3(0.035, 0.03, 0.028).add(sunlight.mul(0.01))), { side: THREE.DoubleSide }), BIRDS * 2);
  real.add(birds);
  const flock = Array.from({ length: BIRDS }, (_, i) => {
    const r = (k: number) => {
      const s = Math.sin(i * 17.31 + k * 7.9) * 43758.5453;
      return s - Math.floor(s);
    };
    return { cx: -12 + r(1) * 22, cz: -66 - r(2) * 22, y: -15 - r(3) * 12, radius: 7 + r(4) * 11, speed: (0.09 + r(5) * 0.07) * (r(6) < 0.3 ? -1 : 1), phase: r(7) * Math.PI * 2, beat: r(8) * 10 };
  });
  const bird = new THREE.Object3D();
  const wing = new THREE.Object3D();
  bird.add(wing);
  const placeBirds = (clock: number, awake: number) => {
    flock.forEach((one, i) => {
      const a = one.phase + clock * one.speed;
      bird.position.set(one.cx + Math.cos(a) * one.radius, one.y + Math.sin(clock * 0.3 + one.beat) * 1.5, one.cz + Math.sin(a) * one.radius);
      // Heading along the circle, banked into it.
      bird.rotation.set(0, -a - (one.speed > 0 ? 0 : Math.PI), one.speed > 0 ? 0.25 : -0.25, "YXZ");
      bird.updateMatrixWorld();
      // Gliding mostly, now and then a few slow beats.
      const flapping = Math.max(0, Math.sin(clock * 0.45 + one.beat)) ** 2 * awake;
      const lift = 0.16 + flapping * 0.5 * Math.sin(clock * 5.5 + one.beat);
      [1, -1].forEach((sideOf, k) => {
        wing.scale.set(sideOf * 1.25, 1, 1.25);
        wing.rotation.set(0, 0, sideOf * lift);
        wing.updateMatrixWorld();
        birds.setMatrixAt(i * 2 + k, wing.matrixWorld);
      });
    });
    birds.instanceMatrix.needsUpdate = true;
  };
  placeBirds(0, 0);

  // ---------------------------------------------------------------------------------------------- The crust
  // The broken edge of the sidewalk: the slab's cut concrete and a thin crust of grit and rock under it, ragged at the
  // bottom, and then nothing: the canyon. (Kept thin: seen edge on from the spot, every centimetre of it hides a
  // swathe of the canyon.)
  const crust = walls(edge, 0.2, 1.2, (point, y) => 0.04 * wobble(point.x * 3.1, y * 4, point.z * 2.7) * THREE.MathUtils.smoothstep(-y, SLAB, 0.2), 6);
  {
    const position = crust.getAttribute("position");
    for (let i = 0; i < position.count; i++) {
      const y = position.getY(i);
      if (y < -0.15) position.setY(i, y - 0.05 * (1 + wobble(position.getX(i) * 5.3, position.getZ(i) * 4.1, 2)));
    }
    crust.computeVertexNormals();
  }
  geometries.push(crust);
  const crustMaterial = new THREE.MeshStandardNodeMaterial({ roughness: 0.95 });
  const slabColour = texture(scans.slab, uv().mul(vec2(1, 3))).rgb.mul(0.9);
  const earth = mix(texture(extra.cliff, uv().mul(1.6)).rgb, vec3(0.16, 0.13, 0.1), 0.55).mul(0.7);
  crustMaterial.colorNode = mix(earth, slabColour, smoothstep(-SLAB - 0.03, -SLAB, p.y));
  crustMaterial.normalNode = normalMap(texture(extra.cliffNormal, uv().mul(1.6)), vec2(1.2));
  materials.push(crustMaterial);
  const crustMesh = new THREE.Mesh(crust, crustMaterial);
  crustMesh.castShadow = crustMesh.receiveShadow = true;
  real.add(crustMesh);

  // The shade lies a hair under the paving: its hole is the edge carried on along the artist's sight lines to that
  // depth, so from the spot the two line up exactly and no sliver of the canyon shows past the edge in the chalk.
  const shade = shadeFor(edge.map((point) => point.clone().sub(EYE).multiplyScalar((EYE.y + 0.005) / EYE.y).add(EYE)));
  materials.push(shade.material);
  geometries.push(shade.geometry);
  return {
    real,
    shade: shade.mesh,
    edge,
    extent: edge,
    covers: footprint(edge),
    inside: inHole,
    animate: (t) => {
      // Once real: the falls pour, the pool churns and the river runs, mist lifts off the foot of the falls and drifts
      // away, and the birds wheel. All on one clock that eases up from still.
      const clock = eased(t);
      time.value = clock;
      placeMist(clock);
      placeBirds(clock, wakeAt(t));
    },
    geometries,
    materials
  };
}
