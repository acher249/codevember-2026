import * as THREE from "three/webgpu";
import { abs, cameraPosition, clamp, float, instanceIndex, length, max, mix, mx_fractal_noise_float, mx_noise_float, normalMap, normalView, positionGeometry, positionLocal, positionWorld, pow, sin, smoothstep, texture, uniform, uv, vec2, vec3 } from "three/tsl";
import { footprint, glide, hangingRoots, holeInView, inward, mergeWith, nearDepth, type Root, shadeFor, SLAB, wakeAt, walls, wobble, wokenFor, zigzag, zigzagNode, type Drawing, type Scans } from "../drawings";

// A hole broken through the sidewalk, and under it nothing: open sky, upside down. The slab's cut edge and a crust of
// earth with roots hanging out of it, then blue sky far below, a deck of fair-weather clouds, swifts wheeling between
// the clouds and the slab, and far off an airliner drawing a contrail. Once real the clouds drift, the swifts wheel and
// beat their wings, the airliner glints and crawls on, and the roots sway in the updraught.
// Nothing down there is lit by the street's sun (the slab shades it all): the sky and the clouds make their own light.

// Textures this drawing loads for itself, by name: given to `build` once loaded. `colour` for colour maps.
export const textures: Record<string, { url: string; colour?: boolean }> = {};

// The edge: straight runs and sharp turns, as concrete breaks.
const reach = (a: number) => 1 + 0.06 * Math.sin(2 * a + 0.5) + 0.035 * Math.sin(3 * a + 2.1) + 0.045 * zigzag((a * 5) / (Math.PI * 2) + 0.13) * (0.6 + 0.4 * Math.sin(a + 1)) + 0.025 * zigzag((a * 11) / (Math.PI * 2) + 0.71) * (0.5 + 0.5 * Math.sin(2 * a)) + 0.012 * zigzag((a * 23) / (Math.PI * 2) + 0.3);
const reachNode = (a: any) =>
  sin(a.mul(2).add(0.5)).mul(0.06).add(sin(a.mul(3).add(2.1)).mul(0.035))
    .add(zigzagNode(a.mul(5 / (Math.PI * 2)).add(0.13)).mul(0.045).mul(sin(a.add(1)).mul(0.4).add(0.6)))
    .add(zigzagNode(a.mul(11 / (Math.PI * 2)).add(0.71)).mul(0.025).mul(sin(a.mul(2)).mul(0.5).add(0.5)))
    .add(zigzagNode(a.mul(23 / (Math.PI * 2)).add(0.3)).mul(0.012))
    .add(1);

// The sun of the sky below, off to one side of the view through the hole, so its glow warms that side.
const SUN = new THREE.Vector3(-0.75, -0.42, -1).normalize();
const CLOUDS = -24;
const LOWER = -62;
const HIGH = -120;

// The colour of the sky below in a direction: pale at its horizon, deepening to blue straight down, warm toward its sun.
export function skyBelow(way: any, sun: THREE.Vector3) {
  const down = clamp(way.y.negate(), 0, 1);
  const horizon = vec3(0.6, 0.71, 0.83);
  const middle = vec3(0.2, 0.4, 0.76);
  const deep = vec3(0.07, 0.2, 0.56);
  const toward = max(way.dot(vec3(sun.x, sun.y, sun.z)), 0);
  const sky = mix(mix(horizon, middle, smoothstep(0.0, 0.16, down)), deep, smoothstep(0.16, 0.7, down));
  return sky.add(vec3(1, 0.84, 0.62).mul(pow(toward, 14).mul(0.22).add(pow(toward, 90).mul(0.7))));
}

// The sidewalk broken through over open air: the slab's cut edge, chunky and chipped, then a crust of packed earth
// under it broken off raggedly, roots hanging out of that and a few rusty wires of the slab's mesh sticking out of
// its face. `below` is the colour of the light coming up from underneath. Shared with the city drawing.
export function slabEdge(edge: THREE.Vector3[], scans: Scans, time: any, wake: any, below: any) {
  const middle = edge.reduce((sum, p) => sum.add(p), new THREE.Vector3()).divideScalar(edge.length);
  const meshes: THREE.Mesh[] = [];
  const geometries: THREE.BufferGeometry[] = [];
  const materials: THREE.Material[] = [];
  // The cut edge: the slab, then a crust of packed earth, its underside broken off raggedly.
  const CRUST = 0.46;
  // The concrete broken in chunks, its top edge chipped back; the earth under it crumbled further back still.
  const wallGeometry = walls(edge, CRUST, 0.9, (p, y) => (y < -SLAB ? 0.04 + 0.035 * wobble(p.x * 9, y * 7, p.z * 8) : 0.012 * wobble(p.x * 23, y * 31, p.z * 19) + 0.015 * Math.max(0, 1 + y / 0.03)), 16);
  const wp = wallGeometry.getAttribute("position");
  for (let i = 0; i < wp.count; i++) {
    const y = wp.getY(i);
    if (y < -CRUST + 0.01) wp.setY(i, y + 0.12 * (0.5 + 0.5 * wobble(wp.getX(i) * 4.1, 0, wp.getZ(i) * 3.3)));
  }
  wallGeometry.computeVertexNormals();
  const y = positionWorld.y;
  const slabColour = texture(scans.slab, uv().mul(vec2(1, 2.5))).rgb.mul(0.92);
  const earth = vec3(0.13, 0.095, 0.065).mul(texture(scans.rock, uv().mul(1.7)).r.mul(0.9).add(0.45));
  const cut = mix(earth, slabColour, smoothstep(-SLAB - 0.025, -SLAB, y));
  const wallMaterial = new THREE.MeshStandardNodeMaterial({ roughness: 0.95 });
  wallMaterial.colorNode = cut;
  // Lit from below by the open air it hangs over, more toward the broken underside.
  wallMaterial.emissiveNode = below.mul(smoothstep(-0.12, -0.32, y).mul(0.5)).mul(cut);
  wallMaterial.normalNode = normalMap(texture(scans.rockNormal, uv().mul(1.7)), vec2(0.9));
  const wall = new THREE.Mesh(wallGeometry, wallMaterial);
  wall.castShadow = wall.receiveShadow = true;
  meshes.push(wall);
  geometries.push(wallGeometry);
  materials.push(wallMaterial);

  // Roots hanging out of the crust, and a few rusty wires of the slab's mesh sticking out of its cut face.
  const roots: Root[] = [];
  for (let k = 0; k < 16; k++) {
    const p = edge[Math.floor(((k + 0.5 * wobble(k, 1, 2)) / 16) * edge.length + edge.length) % edge.length];
    const out = middle.clone().sub(p).setY(0).normalize();
    const f = 0.5 + 0.5 * wobble(k * 1.9, 3, 1);
    roots.push({ at: p.clone().setY(-0.2 - f * 0.1).addScaledVector(out, -0.02), out, length: 0.08 + Math.pow(f, 3) * 0.4, thick: 0.004 + f * 0.007 });
  }
  const hanging = hangingRoots(roots, time, wake, 0.06);
  meshes.push(hanging.mesh);
  geometries.push(hanging.geometry);
  materials.push(hanging.material);

  const wireParts: THREE.BufferGeometry[] = [];
  [0.07, 0.19, 0.33, 0.52, 0.64, 0.81, 0.93].forEach((f, k) => {
    const p = edge[Math.floor(f * edge.length)];
    const out = middle.clone().sub(p).setY(0).normalize();
    const side = new THREE.Vector3(-out.z, 0, out.x);
    const start = p.clone().setY(-0.075).addScaledVector(out, -0.03);
    const long = 0.05 + 0.05 * (0.5 + 0.5 * wobble(k, 2, 3));
    const path = new THREE.CatmullRomCurve3([start, start.clone().addScaledVector(out, long * 0.6), start.clone().addScaledVector(out, long).addScaledVector(side, 0.02 * wobble(k, 4, 1)).add(new THREE.Vector3(0, -0.025 * (k % 3), 0))]);
    wireParts.push(new THREE.TubeGeometry(path, 6, 0.0035, 4));
  });
  const wireGeometry = mergeWith(wireParts, []);
  const rust = new THREE.MeshStandardNodeMaterial({ color: "#5a2f1a", roughness: 0.8, metalness: 0.3 });
  const wires = new THREE.Mesh(wireGeometry, rust);
  meshes.push(wires);
  geometries.push(wireGeometry);
  materials.push(rust);
  return { meshes, geometries, materials };
}

export function build(scans: Scans, extra: Record<string, THREE.Texture>): Drawing {
  void extra;
  const { edge, inside } = holeInView(0.42, 0.2, reach, reachNode, 360);
  // The swifts' and roots' own clock, the clouds' drift, and how far it has woken.
  const time = uniform(0);
  const wake = uniform(0);
  const real = new THREE.Group();
  const geometries: THREE.BufferGeometry[] = [];
  const materials: THREE.Material[] = [];

  const cut = slabEdge(edge, scans, time, wake, vec3(0.3, 0.42, 0.6));
  real.add(...cut.meshes);
  geometries.push(...cut.geometries);
  materials.push(...cut.materials);

  // The sky below: a great bowl under everything, coloured only by the way it is looked at, so it is as far away as
  // the sky is, from wherever it is seen.
  const bowlGeometry = inward(new THREE.SphereGeometry(320, 48, 20, 0, Math.PI * 2, Math.PI / 2, Math.PI / 2));
  bowlGeometry.translate(0, -1, -20);
  const bowlMaterial = new THREE.MeshBasicNodeMaterial();
  const way = positionWorld.sub(cameraPosition).normalize();
  bowlMaterial.colorNode = skyBelow(way, SUN);
  const bowl = new THREE.Mesh(bowlGeometry, bowlMaterial);
  real.add(bowl);
  geometries.push(bowlGeometry);
  materials.push(bowlMaterial);

  // Two decks of cloud: fair-weather cumulus, and thin high cirrus far below them. Each is a flat layer whose thickness
  // is drawn into it: denser cores shaded, edges thin and bright, lit from the side toward the sun.
  const deck = (depth: number, radius: number, size: number, wind: [number, number], cover: number, stretch: number, opacity: number) => {
    const geometry = new THREE.CircleGeometry(radius, 64);
    geometry.rotateX(-Math.PI / 2);
    geometry.translate(0, depth, -radius * 0.35);
    const material = new THREE.MeshBasicNodeMaterial({ transparent: true, depthWrite: false });
    const at = positionWorld.xz.add(vec2(wind[0], wind[1]).mul(time)).mul(vec2(1, stretch)).div(size);
    const density = (q: any) => mx_fractal_noise_float(vec3(q, 0.37), 5, 2.03, 0.5, 1).mul(0.5).add(mx_noise_float(vec3(q.mul(0.31), 4.1)).mul(0.6));
    const d = density(at);
    const lit = density(at.add(vec2(SUN.x, SUN.z).mul(0.08)));
    const body = smoothstep(cover, cover + 0.3, d);
    // Toward the sun the puffs are bright; their far sides and thick cores fall into blue-grey shade.
    const shading = clamp(d.sub(lit).mul(5).add(0.5), 0, 1);
    const core = smoothstep(cover + 0.2, cover + 0.75, d);
    const white = vec3(1.15, 1.12, 1.06);
    const grey = vec3(0.42, 0.49, 0.62);
    const cloud = mix(mix(grey, white, shading), grey.mul(0.85), core.mul(0.55)).add(vec3(1, 0.82, 0.55).mul(shading.mul(0.18)));
    // Hazier the further off, and gone before the layer's own edge.
    const off = length(positionWorld.xz.sub(vec2(0, -radius * 0.35)));
    const far = smoothstep(radius * 0.45, radius * 0.95, off);
    material.colorNode = mix(cloud, skyBelow(way, SUN), far.mul(0.6).add(0.1));
    material.opacityNode = body.mul(float(1).sub(far)).mul(opacity);
    const mesh = new THREE.Mesh(geometry, material);
    geometries.push(geometry);
    materials.push(material);
    real.add(mesh);
  };
  deck(HIGH, 280, 80, [1.2, 0.4], 0.25, 3.2, 0.5);
  deck(LOWER, 290, 34, [1.9, 0.6], 0.12, 1, 0.95);
  deck(CLOUDS, 280, 30, [2.6, 0.9], 0.08, 1, 0.98);

  // Swifts wheeling between the slab and the clouds: dark sickle-winged shapes, each on its own circle, beating their
  // wings in bursts and gliding.
  const BIRDS = 14;
  const outline = [
    // Body, nose to forked tail.
    [0, 0.13, 0.03, 0.03, -0.03, 0.03],
    [0.03, 0.03, 0.03, -0.06, -0.03, 0.03],
    [-0.03, 0.03, 0.03, -0.06, -0.03, -0.06],
    [0.03, -0.06, 0.055, -0.15, 0, -0.08],
    [-0.03, -0.06, 0, -0.08, -0.055, -0.15],
    [0.03, -0.06, 0, -0.08, -0.03, -0.06],
    // Wings, long and swept back to a point.
    [0.03, 0.045, 0.14, 0.03, 0.03, -0.035],
    [0.14, 0.03, 0.25, -0.07, 0.03, -0.035],
    [-0.03, 0.045, -0.03, -0.035, -0.14, 0.03],
    [-0.14, 0.03, -0.03, -0.035, -0.25, -0.07]
  ];
  const birdPositions: number[] = [];
  outline.forEach((tri) => {
    for (let k = 0; k < 3; k++) birdPositions.push(tri[k * 2], 0, tri[k * 2 + 1]);
  });
  const birdGeometry = new THREE.BufferGeometry();
  birdGeometry.setAttribute("position", new THREE.Float32BufferAttribute(birdPositions, 3));
  birdGeometry.computeVertexNormals();
  // Thin cards, seen from above and below.
  const birdMaterial = new THREE.MeshBasicNodeMaterial({ side: THREE.DoubleSide });
  const seed = instanceIndex.toFloat();
  const beat = sin(time.mul(14).add(seed.mul(2.3)));
  const gliding = smoothstep(-0.2, 0.4, sin(time.mul(0.9).add(seed.mul(1.7))));
  const flap = beat.mul(gliding.mul(0.9).add(0.12)).add(0.15);
  birdMaterial.positionNode = positionLocal.add(vec3(0, abs(positionGeometry.x).mul(flap).mul(1.1), 0));
  // Dark against the sky, softened a little by the air between.
  birdMaterial.colorNode = mix(vec3(0.05, 0.055, 0.065), vec3(0.42, 0.55, 0.72), 0.16);
  // A few more that, once it is real, break away from the rest and fly up out through the hole into the street and
  // off over the houses.
  const ESCAPE = 5;
  const birds = new THREE.InstancedMesh(birdGeometry, birdMaterial, BIRDS + ESCAPE);
  birds.castShadow = true;
  const flock = Array.from({ length: BIRDS }, (_, i) => {
    const r = (n: number) => {
      const v = Math.sin(i * 61.7 + n * 13.3) * 43758.5453;
      return v - Math.floor(v);
    };
    return { centre: new THREE.Vector3(-2 + r(1) * 4, -3.5 - r(2) * 3.5, -15 - r(3) * 7), radius: 2.5 + r(4) * 4, squash: 0.55 + r(5) * 0.35, angle: r(6) * Math.PI * 2, speed: (0.35 + r(7) * 0.25) * (r(8) < 0.3 ? -1 : 1), size: 1.2 + r(9) * 0.5 };
  });
  real.add(birds);
  geometries.push(birdGeometry);
  materials.push(birdMaterial);

  // An airliner far off below the clouds, a silver glint drawing a contrail that spreads behind it.
  const plane = new THREE.Group();
  const hullGeometry = new THREE.CapsuleGeometry(0.12, 2.2, 3, 8);
  hullGeometry.rotateZ(Math.PI / 2);
  const wingGeometry = new THREE.BoxGeometry(0.5, 0.03, 2.6);
  const planeColour = new THREE.Color("#e8edf2");
  const planeMaterial = new THREE.MeshBasicNodeMaterial({ color: planeColour.clone() });
  plane.add(new THREE.Mesh(hullGeometry, planeMaterial), new THREE.Mesh(wingGeometry, planeMaterial));
  const TRAIL = 90;
  const trailGeometry = new THREE.CylinderGeometry(0.25, 1.4, TRAIL, 10, 1, true);
  trailGeometry.rotateZ(Math.PI / 2);
  trailGeometry.translate(-TRAIL / 2 - 1.6, 0, 0);
  // A soft tube, seen from either side.
  const trailMaterial = new THREE.MeshBasicNodeMaterial({ transparent: true, depthWrite: false, side: THREE.DoubleSide });
  const along = uv().y;
  trailMaterial.colorNode = vec3(0.97, 0.98, 1);
  trailMaterial.opacityNode = smoothstep(0, 0.6, along).mul(smoothstep(1, 0.93, along)).mul(0.55);
  plane.add(new THREE.Mesh(trailGeometry, trailMaterial));
  // Its line across the view; it wraps round well out of sight of the hole.
  const FLIGHT = { y: -46, z: -215, from: -42, speed: 2.4, wrap: 130 };
  real.add(plane);
  geometries.push(hullGeometry, wingGeometry, trailGeometry);
  materials.push(planeMaterial, trailMaterial);

  const m = new THREE.Matrix4();
  const q = new THREE.Quaternion();
  const e = new THREE.Euler(0, 0, 0, "YXZ");
  const p = new THREE.Vector3();
  const s = new THREE.Vector3();

  // Each escaping swift's way: from among the flock below, up under the hole, out through the middle of it, and away
  // over the house fronts; wherever its own clock puts it, so it runs as well backwards.
  const hole = edge.reduce((sum, p) => sum.add(p), new THREE.Vector3()).divideScalar(edge.length);
  const ESCAPE_CYCLE = 34;
  const from = new THREE.Vector3();
  const under = new THREE.Vector3();
  const over = new THREE.Vector3();
  const away = new THREE.Vector3();
  const bend = new THREE.Vector3();
  const flight = (into: THREE.Vector3, j: number, u: number) => {
    from.set(-2 + j, -6 - (j % 3), -17 - j * 1.5);
    under.set(hole.x + 0.25 * (j - 2), -0.9, hole.z + 0.3 * Math.sin(j));
    over.set(hole.x + 0.3 * (j - 2), 1.4, hole.z + 0.2);
    away.set(16 + j * 2.5, 15 + j * 1.5, -6 - j * 4);
    if (u < 1.6) return glide(into, from, under, u / 1.6);
    if (u < 2.1) return into.lerpVectors(under, over, (u - 1.6) / 0.5);
    // A curve from over the hole, rising and swinging off toward the houses.
    const f = Math.min(1, (u - 2.1) / 3.6);
    bend.set(over.x + 1.5, over.y + 2.2, over.z);
    return into.copy(over).multiplyScalar((1 - f) * (1 - f)).addScaledVector(bend, 2 * f * (1 - f)).addScaledVector(away, f * f);
  };
  const flyAt = new THREE.Vector3();
  const flyNext = new THREE.Vector3();
  const flyQ = new THREE.Quaternion();
  const flyM = new THREE.Matrix4();
  const flyUp = new THREE.Vector3(0, 1, 0);
  const flySize = new THREE.Vector3();

  // A puff of cloud breathing up out of the opening now and then, swelling and thinning as it rises into the street.
  const PUFF_CYCLE = 19;
  const puffGeometry = new THREE.IcosahedronGeometry(1, 3);
  const puffFade = uniform(0);
  const puffMaterial = new THREE.MeshBasicNodeMaterial({ transparent: true, depthWrite: false });
  puffMaterial.colorNode = vec3(1.02, 1.03, 1.05);
  puffMaterial.opacityNode = pow(abs(normalView.z), 1.6).mul(mx_noise_float(positionWorld.mul(2.3).add(vec3(0, time.mul(-0.3), 0))).mul(0.35).add(0.65)).mul(puffFade);
  const PUFFS = 5;
  const puffs = new THREE.InstancedMesh(puffGeometry, puffMaterial, PUFFS);
  puffs.visible = false;
  const puffBits = Array.from({ length: PUFFS }, (_, i) => ({ at: new THREE.Vector3(Math.sin(i * 2.4) * 0.35, i * 0.12, Math.cos(i * 2.4) * 0.3), size: 0.32 + (i % 3) * 0.08 }));
  real.add(puffs);
  geometries.push(puffGeometry);
  materials.push(puffMaterial);

  const cap = nearDepth(edge);
  real.add(cap.mesh);
  const shade = shadeFor(edge);
  geometries.push(shade.geometry, cap.geometry);
  materials.push(shade.material, cap.material);
  // Nothing stands up out of it: the edge is all.
  const extent = [...edge];
  return {
    real,
    shade: shade.mesh,
    edge,
    extent,
    covers: footprint(extent),
    inside,
    animate: (t) => {
      // Once real: the clouds drift, the swifts wheel and beat their wings, the airliner crawls on and now and then
      // the sun glints off it, the roots sway; a few swifts break away up through the hole and off over the houses,
      // and now and then a puff of cloud breathes up out of it into the street.
      const w = wakeAt(t);
      const go = wokenFor(t);
      time.value = go;
      wake.value = w;
      flock.forEach((b, i) => {
        const a = b.angle + b.speed * go;
        p.set(b.centre.x + Math.cos(a) * b.radius, b.centre.y + 0.4 * Math.sin(a * 2 + i), b.centre.z + Math.sin(a) * b.radius * b.squash);
        // Heading along the circle, banked into the turn.
        const dx = -Math.sin(a) * Math.sign(b.speed);
        const dz = Math.cos(a) * b.squash * Math.sign(b.speed);
        e.set(0, Math.atan2(dx, dz), -0.45 * Math.sign(b.speed));
        q.setFromEuler(e);
        s.setScalar(b.size);
        birds.setMatrixAt(i, m.compose(p, q, s));
      });
      for (let j = 0; j < ESCAPE; j++) {
        const since = t - (3 + j * 0.7);
        const u = since % ESCAPE_CYCLE;
        const size = since > 0 && u < 5.7 ? 1.3 * THREE.MathUtils.smoothstep(u, 0, 0.5) * (1 - THREE.MathUtils.smoothstep(u, 5.3, 5.7)) : 0;
        if (size <= 0) {
          birds.setMatrixAt(BIRDS + j, flyM.makeScale(0, 0, 0));
          continue;
        }
        flight(flyAt, j, u);
        flight(flyNext, j, u + 0.03);
        flyM.lookAt(flyNext, flyAt, flyUp);
        flyQ.setFromRotationMatrix(flyM);
        birds.setMatrixAt(BIRDS + j, flyM.compose(flyAt, flyQ, flySize.setScalar(size)));
      }
      birds.instanceMatrix.needsUpdate = true;
      // The puff: out of the opening and up, swelling, thinning away.
      const ps = t - 5;
      const pu = ps % PUFF_CYCLE;
      const fade = ps > 0 ? THREE.MathUtils.smoothstep(pu, 0, 0.9) * (1 - THREE.MathUtils.smoothstep(pu, 2.2, 6.5)) * 0.6 : 0;
      puffFade.value = fade;
      puffs.visible = fade > 0;
      puffBits.forEach((b, i) => {
        const grow = 0.6 + Math.min(1, pu / 5) * 1.1;
        flyAt.set(hole.x + b.at.x * grow, -0.4 + pu * 0.45 + b.at.y, hole.z + b.at.z * grow);
        puffs.setMatrixAt(i, flyM.makeScale(b.size * grow, b.size * grow * 0.8, b.size * grow).setPosition(flyAt));
      });
      puffs.instanceMatrix.needsUpdate = true;
      const x = ((((FLIGHT.from + FLIGHT.speed * go + FLIGHT.wrap) % (FLIGHT.wrap * 2)) + FLIGHT.wrap * 2) % (FLIGHT.wrap * 2)) - FLIGHT.wrap;
      plane.position.set(x, FLIGHT.y, FLIGHT.z);
      const glint = Math.pow(Math.max(0, Math.sin(go * 0.45 + 0.6)), 24) * w;
      planeMaterial.color.copy(planeColour).multiplyScalar(1 + glint * 5);
    },
    geometries,
    materials
  };
}
