/* eslint-disable @typescript-eslint/no-explicit-any -- TSL's node types do not model every operator. */
import * as THREE from "three/webgpu";
import { Fn, abs, attribute, cameraPosition, color, dot, float, frontFacing, length, max, mix, mod, mx_noise_vec3, mx_worley_noise_vec3, normalize, positionGeometry, positionWorld, pow, reflect, sin, smoothstep, time, uniform, uv, vec2, vec3, vec4 } from "three/tsl";
import { lehmer } from "../../shared/engine/random";

// The water the calendar is let go into: a surface that rises from under the plate to over the eye, the deep round the
// eye once it is under (pale toward the light above, dark below), light rippling over everything under the surface,
// fine specks hung in it and soft shafts slanting down from the top. All of it held at nothing until the flood comes.

export const water = {
  // The surface's height, and how far under it the eye is (0 dry, 1 under).
  level: uniform(-6),
  under: uniform(0)
};

export const DEEP = new THREE.Color("#1c323a");

// Light focused by the rippling surface, as it falls on whatever is under it: a net of bright lines drifting down, two
// layers of it a little apart, nothing above the surface. 0 to about 1.5.
export const caustic = (p: any) => {
  const q = vec3(p.x.mul(1.1), p.y.mul(0.6).add(time.mul(0.32)), p.z.mul(1.1).add(time.mul(0.1))) as any;
  const warp = mx_noise_vec3(q.mul(0.35).add(vec3(0, time.mul(0.05), 0))).mul(0.5) as any;
  const a = mx_worley_noise_vec3(q.add(warp).mul(1.4), 1, 0) as any;
  const b = mx_worley_noise_vec3(q.sub(warp).mul(2.2).add(vec3(3.1, time.mul(0.21), 7.7)), 1, 0) as any;
  const ea = smoothstep(0.14, 0, a.y.sub(a.x)) as any;
  const eb = smoothstep(0.11, 0, b.y.sub(b.x)) as any;
  const deep = smoothstep(0, 0.6, water.level.sub(p.y)) as any;
  return ea.mul(0.6).add(eb.mul(0.4)).add(ea.mul(eb).mul(0.7)).mul(deep) as any;
};

export function buildWater() {
  const disposables: { dispose: () => void }[] = [];

  // The surface: seen from above, a dark glassy sheet over what it has covered, catching the key light in glints and
  // fading out at its edges so it reads as the water round the calendar rather than a sea to the horizon; from below, the
  // light coming down through it, brightest straight up.
  const surfaceGeometry = new THREE.PlaneGeometry(90, 90, 1, 1);
  surfaceGeometry.rotateX(-Math.PI / 2);
  const surfaceMaterial = new THREE.MeshBasicNodeMaterial({ transparent: true, depthWrite: false, side: THREE.DoubleSide });
  surfaceMaterial.colorNode = Fn(() => {
    const w = positionWorld as any;
    const view = normalize(w.sub(cameraPosition)) as any;
    const big = mx_noise_vec3(vec3(w.x.mul(0.6), w.z.mul(0.6), time.mul(0.22))) as any;
    const small = mx_noise_vec3(vec3(w.x.mul(2.4), w.z.mul(2.4), time.mul(0.55))) as any;
    const n = normalize(vec3(big.x.add(small.x.mul(0.4)).mul(0.16), 1, big.y.add(small.y.mul(0.4)).mul(0.16))) as any;
    const across = length(w.xz.sub(vec2(0, 3))) as any;
    const fresnel = pow(float(1).sub(abs(dot(view, n))), 4) as any;
    const glint = pow(max(dot(reflect(view, n), normalize(vec3(-6, 8, 10))), 0), 160) as any;
    const above = mix(color("#24404a"), color("#5b6870"), fresnel).add(vec3(1, 0.96, 0.9).mul(glint.mul(3))) as any;
    const aboveAlpha = mix(float(0.42), float(0.72), fresnel).mul(smoothstep(30, 11, across)) as any;
    const ripple = mx_worley_noise_vec3(vec3(w.x.mul(0.9), w.z.mul(0.9), time.mul(0.3)), 1, 0) as any;
    const lines = smoothstep(0.12, 0, ripple.y.sub(ripple.x)) as any;
    const below = mix(color("#203a43"), color("#a9c9cf"), smoothstep(0.3, 0.9, view.y)).add(color("#cfe6ea").mul(lines.mul(0.18))) as any;
    const belowAlpha = smoothstep(55, 18, across).mul(0.92) as any;
    return frontFacing.select(vec4(above, aboveAlpha), vec4(below, belowAlpha));
  })() as any;
  surfaceMaterial.fog = false;
  const surface = new THREE.Mesh(surfaceGeometry, surfaceMaterial);
  surface.position.set(0, -6, 3);
  surface.frustumCulled = false;
  surface.visible = false;
  disposables.push(surfaceGeometry, surfaceMaterial);

  // The deep round the eye, drawn over the hub's sky as the eye goes under.
  const deepGeometry = new THREE.SphereGeometry(250, 48, 24);
  const deepMaterial = new THREE.MeshBasicNodeMaterial({ side: THREE.BackSide, transparent: true, depthWrite: false });
  deepMaterial.colorNode = Fn(() => {
    const d = normalize(positionWorld.sub(cameraPosition)) as any;
    let rgb: any = mix(color("#081217"), color(DEEP), smoothstep(-0.7, 0.05, d.y));
    rgb = mix(rgb, color("#6f939c"), smoothstep(0.05, 0.85, d.y));
    // Faint rays fanning down from the light above.
    const fan = sin(d.x.div(d.y.add(1.2)).mul(23).add(time.mul(0.15))).mul(sin(d.z.div(d.y.add(1.2)).mul(17).sub(time.mul(0.11)))) as any;
    rgb = rgb.add(color("#9cc0c7").mul(smoothstep(0.4, 1, fan).mul(smoothstep(-0.2, 0.5, d.y)).mul(0.06)));
    return vec4(rgb, water.under);
  })() as any;
  deepMaterial.fog = false;
  const deep = new THREE.Mesh(deepGeometry, deepMaterial);
  deep.frustumCulled = false;
  deep.renderOrder = -9;
  deep.visible = false;
  disposables.push(deepGeometry, deepMaterial);

  // Fine specks hung in the water round the calendar, sinking slowly and wandering, catching the light.
  const random = lehmer(3030);
  const SPECKS = 1600;
  const speckGeometry = new THREE.InstancedBufferGeometry();
  speckGeometry.setAttribute("position", new THREE.Float32BufferAttribute([-1, -1, 0, 1, -1, 0, 1, 1, 0, -1, 1, 0], 3));
  speckGeometry.setIndex([0, 1, 2, 0, 2, 3]);
  const at = new Float32Array(SPECKS * 4);
  for (let i = 0; i < SPECKS; i++) at.set([(random() - 0.5) * 22, random() * 14, -2 + random() * 14, 0.006 + 0.02 * random() ** 3], i * 4);
  speckGeometry.setAttribute("aAt", new THREE.InstancedBufferAttribute(at, 4));
  speckGeometry.instanceCount = SPECKS;
  const speckMaterial = new THREE.MeshBasicNodeMaterial({ transparent: true, depthWrite: false, blending: THREE.AdditiveBlending });
  const placed = attribute("aAt", "vec4") as any;
  const fall = mod(placed.y.sub(time.mul(0.05)), 14).sub(6) as any;
  const wander = vec3(sin(time.mul(0.13).add(placed.z.mul(3))), sin(time.mul(0.11).add(placed.x.mul(2))).mul(0.4), sin(time.mul(0.09).add(placed.x))).mul(0.25) as any;
  const centre = vec3(placed.x, fall, placed.z).add(wander) as any;
  const toEye = normalize(cameraPosition.sub(centre)) as any;
  const right = normalize(vec3(toEye.z, 0, toEye.x.negate())) as any;
  const upward = normalize(toEye.cross(right).negate()) as any;
  // Near the lens a speck spreads into a faint disc, as the lens would.
  const away = length(cameraPosition.sub(centre)) as any;
  const size = placed.w.add(smoothstep(6, 0.5, away).mul(0.05)) as any;
  speckMaterial.positionNode = centre.add(right.mul(positionGeometry.x.mul(size))).add(upward.mul(positionGeometry.y.mul(size))) as any;
  speckMaterial.colorNode = Fn(() => {
    const r = positionGeometry.xy.length() as any;
    const glow = smoothstep(1, 0.1, r).mul(placed.w.div(size).pow(2).mul(0.85).add(0.15)) as any;
    const twinkle = sin(time.mul(0.7).add(placed.x.mul(9))).mul(0.3).add(0.7) as any;
    return vec4(color("#cfe3e6").mul(glow.mul(twinkle).mul(water.under).mul(0.55)), 1);
  })() as any;
  const specks = new THREE.Mesh(speckGeometry, speckMaterial);
  specks.frustumCulled = false;
  specks.visible = false;
  disposables.push(speckGeometry, speckMaterial);

  // Soft shafts of light slanting down from the surface, each its own width and lean, behind and beside the calendar.
  const shaftGeometry = new THREE.PlaneGeometry(1, 1);
  const shaftMaterial = new THREE.MeshBasicNodeMaterial({ transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, side: THREE.DoubleSide });
  shaftMaterial.colorNode = Fn(() => {
    const p = uv() as any;
    const across = float(1).sub(abs(p.x.sub(0.5)).mul(2)) as any;
    const streak = sin(p.x.mul(9).add(positionWorld.x.mul(0.7)).add(time.mul(0.2))).mul(0.3).add(0.7) as any;
    const a = across.mul(across).mul(smoothstep(0, 0.75, p.y)).mul(streak).mul(water.under).mul(0.05) as any;
    return vec4(color("#a7ccd3").mul(a), 1);
  })() as any;
  const shafts = new THREE.Group();
  for (let k = 0; k < 9; k++) {
    const m = new THREE.Mesh(shaftGeometry, shaftMaterial);
    const x = -11 + (k / 8) * 22 + (random() - 0.5) * 2;
    m.position.set(x, 3.5, -2.5 + random() * 7);
    m.scale.set(1.2 + random() * 2.4, 20, 1);
    m.rotation.set(0, (random() - 0.5) * 0.6, -0.18 - random() * 0.12);
    m.frustumCulled = false;
    shafts.add(m);
  }
  shafts.visible = false;
  disposables.push(shaftGeometry, shaftMaterial);

  const group = new THREE.Group();
  group.add(deep, surface, specks, shafts);

  // Each frame: where the surface is, how far under the eye is.
  const update = (level: number, eye: THREE.Vector3) => {
    water.level.value = level;
    const under = THREE.MathUtils.smoothstep(level, eye.y - 0.1, eye.y + 0.6);
    water.under.value = under;
    surface.position.y = level;
    surface.visible = level > -5.9;
    deep.position.copy(eye);
    deep.visible = specks.visible = shafts.visible = under > 0.001;
    return under;
  };

  return { group, update, dispose: () => disposables.forEach((d) => d.dispose()) };
}
