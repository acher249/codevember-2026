import * as THREE from "three/webgpu";
import { abs, attribute, cos, cross, float, Fn, mix, normalize, normalLocal, positionGeometry, sin, smoothstep, time, vec3 } from "three/tsl";
import { mulberry32 } from "../shared/engine/random";

/* eslint-disable @typescript-eslint/no-explicit-any -- TSL's node types do not model every operator. */

// Birds over the courtyard: two loose flocks of swifts and pigeons' size, one wheeling wide beyond the north wall, the
// other high over the court, each bird a dark silhouette against the sky that flaps in bursts and glides between, banks
// into its turns and keeps its own place in the flock, wandering about it. All of it in the vertex stage from time (no
// work on the CPU a frame): every bird is an instance of one small shape.

// A bird, facing +z, wings along x: a body tapering to a forked tail, and each wing in two parts, swept back toward its
// tip, the outer part flexing more. `aWing` is how far out along the wing a vertex is (0 on the body, 1 at the tip).
function birdShape() {
  const position: number[] = [];
  const wing: number[] = [];
  const tri = (a: number[], b: number[], c: number[], wa: number, wb: number, wc: number) => {
    position.push(...a, ...b, ...c);
    wing.push(wa, wb, wc);
  };
  // Body: a flattened diamond, head to tail.
  const head = [0, 0, 0.17];
  const neck = [0, 0.012, 0.1];
  const chestL = [-0.035, 0, 0.04];
  const chestR = [0.035, 0, 0.04];
  const belly = [0, -0.025, 0.02];
  const rump = [0, 0, -0.1];
  const tailL = [-0.05, 0, -0.2];
  const tailR = [0.05, 0, -0.2];
  const tailMid = [0, 0, -0.15];
  tri(head, chestR, neck, 0, 0, 0);
  tri(head, neck, chestL, 0, 0, 0);
  tri(head, belly, chestR, 0, 0, 0);
  tri(head, chestL, belly, 0, 0, 0);
  tri(chestR, rump, neck, 0, 0, 0);
  tri(neck, rump, chestL, 0, 0, 0);
  tri(chestR, belly, rump, 0, 0, 0);
  tri(belly, chestL, rump, 0, 0, 0);
  tri(rump, tailR, tailMid, 0, 0, 0);
  tri(rump, tailMid, tailL, 0, 0, 0);
  // Wings: root on the body, elbow, tip swept back.
  for (const s of [-1, 1]) {
    const rootF = [s * 0.03, 0.005, 0.07];
    const rootB = [s * 0.03, 0.005, -0.03];
    const elbowF = [s * 0.2, 0.01, 0.06];
    const elbowB = [s * 0.19, 0.01, -0.04];
    const tip = [s * 0.42, 0.0, -0.08];
    const tipB = [s * 0.36, 0.0, -0.1];
    const t = (a: number[], b: number[], c: number[], wa: number, wb: number, wc: number) => (s > 0 ? tri(a, b, c, wa, wb, wc) : tri(a, c, b, wa, wc, wb));
    t(rootF, rootB, elbowB, 0, 0, 0.45);
    t(rootF, elbowB, elbowF, 0, 0.45, 0.48);
    t(elbowF, elbowB, tipB, 0.48, 0.45, 0.88);
    t(elbowF, tipB, tip, 0.48, 0.88, 1);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.Float32BufferAttribute(position, 3));
  g.setAttribute("aWing", new THREE.Float32BufferAttribute(wing, 1));
  g.computeVertexNormals();
  return g;
}

// `count` birds in two flocks. Each instance: its flock (0 or 1), its seed, its size, its place in the flock.
export function buildBirds(count: number) {
  const shape = birdShape();
  const g = new THREE.InstancedBufferGeometry();
  for (const name of ["position", "normal", "aWing"]) g.setAttribute(name, shape.getAttribute(name).clone());
  shape.dispose();
  const rand = mulberry32(4242);
  const data = new Float32Array(count * 4);
  const place = new Float32Array(count * 4);
  for (let i = 0; i < count; i++) {
    const flock = i < count * 0.65 ? 0 : 1;
    data.set([flock, rand() * 100, 0.85 + rand() * 0.4, 0], i * 4);
    // Where it keeps in the flock (spread out, loose), and how far it wanders from there.
    place.set([(rand() - 0.5) * 9, (rand() - 0.5) * 3, (rand() - 0.5) * 9, 1 + rand() * 2], i * 4);
  }
  g.setAttribute("iBird", new THREE.InstancedBufferAttribute(data, 4));
  g.setAttribute("iPlace", new THREE.InstancedBufferAttribute(place, 4));
  g.instanceCount = count;

  const material = new THREE.MeshStandardNodeMaterial({ side: THREE.DoubleSide, roughness: 0.9 });
  material.colorNode = vec3(0.045, 0.042, 0.04);
  material.positionNode = Fn(() => {
    const bird = attribute("iBird", "vec4") as any;
    const at = attribute("iPlace", "vec4") as any;
    const flock = bird.x as any;
    const seed = bird.y as any;
    // The flock's path: a wide loop beyond the north wall (low enough to be seen over it) or high over the court,
    // drifting; each bird about its place, wandering slowly.
    const path = (t: any) => {
      const a = t.mul(mix(float(0.075), float(0.05), flock)) as any;
      const centre = mix(vec3(0, 17, -27), vec3(-2, 27, -2), flock) as any;
      const reach = mix(vec3(24, 3, 8), vec3(18, 2, 14), flock) as any;
      const loop = vec3(sin(a), sin(a.mul(2.3)).mul(0.5), cos(a).mul(sin(a.mul(0.37).add(1)).mul(0.4).add(0.8))).mul(reach) as any;
      const wander = vec3(sin(t.mul(0.21).add(seed)), sin(t.mul(0.17).add(seed.mul(1.7))), sin(t.mul(0.19).add(seed.mul(2.3)))).mul(at.w) as any;
      return centre.add(loop).add(at.xyz).add(wander) as any;
    };
    const t = time.add(seed.mul(0.02)) as any;
    const here = path(t) as any;
    const ahead = path(t.add(0.25)) as any;
    const further = path(t.add(0.5)) as any;
    const forward = normalize(ahead.sub(here)) as any;
    // Banked into the turn: by how the heading swings over the next moment.
    const turn = (cross(forward, normalize(further.sub(ahead)) as any) as any).y as any;
    const level = normalize(cross(vec3(0, 1, 0), forward)) as any;
    const bank = turn.mul(9).clamp(-0.9, 0.9) as any;
    const side = normalize(level.mul(cos(bank)).add(vec3(0, 1, 0).mul(sin(bank)))) as any;
    const lift = normalize(cross(forward, side)) as any;
    // Flapping in bursts, gliding between with the wings held a little up.
    const burst = smoothstep(-0.2, 0.35, sin(time.mul(0.6).add(seed.mul(3.1)))) as any;
    const beat = sin(time.mul(mix(float(11), float(7), flock)).add(seed.mul(6.3))) as any;
    const w = attribute("aWing", "float") as any;
    const p = positionGeometry.mul(bird.z).mul(mix(float(1.35), float(1.6), flock)) as any;
    const flap = beat.mul(burst).mul(0.55).add(float(1).sub(burst).mul(0.12)) as any;
    const wingY = abs(p.x)
      .sub(0.03)
      .max(0)
      .mul(flap)
      .add(w.mul(w).mul(beat.mul(burst).mul(0.08))) as any;
    const local = vec3(p.x.mul(float(1).sub(abs(flap).mul(w).mul(0.25))), p.y.add(wingY), p.z) as any;
    normalLocal.assign(lift);
    return here.add(side.mul(local.x)).add(lift.mul(local.y)).add(forward.mul(local.z)) as any;
  })();

  const mesh = new THREE.Mesh(g, material);
  mesh.frustumCulled = false;
  mesh.castShadow = false;
  mesh.receiveShadow = false;
  return { mesh, geometry: g as THREE.BufferGeometry, material };
}
