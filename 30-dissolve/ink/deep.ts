/* eslint-disable @typescript-eslint/no-explicit-any -- TSL's node types do not model every operator. */
import * as THREE from "three/webgpu";
import { Fn, abs, attribute, cameraPosition, color, float, length, mix, mod, normalize, positionGeometry, positionWorld, sin, smoothstep, time, uniform, uv, vec3, vec4 } from "three/tsl";
import { lehmer } from "../../shared/engine/random";
import { wet } from "./soluble";

// The water the calendar lets go into, come softly over the hub's own sky rather than flooding it: the deep round the eye,
// a blue-grey paler toward the light above, faint rays fanning down; fine specks hung round the month, sinking slowly and
// catching the light; and soft shafts slanting down behind it. All in the world, round where the month hangs, and nothing
// at all while the water is out.

export function buildDeep() {
  const disposables: { dispose: () => void }[] = [];
  // Where the month is, for the specks and the shafts to gather round.
  const around = uniform(new THREE.Vector3());

  // The deep, a sphere round the eye, drawn over the sky (but under everything nearer) as the water comes in.
  const deepGeometry = new THREE.SphereGeometry(32, 48, 24);
  const deepMaterial = new THREE.MeshBasicNodeMaterial({ side: THREE.BackSide, transparent: true, depthWrite: false });
  deepMaterial.colorNode = Fn(() => {
    const d = normalize(positionWorld.sub(cameraPosition)) as any;
    let rgb: any = mix(color("#06111a"), color("#15303c"), smoothstep(-0.6, 0.1, d.y));
    rgb = mix(rgb, color("#4f7b88"), smoothstep(0.1, 0.9, d.y));
    // Faint rays fanning down from the light above.
    const fan = sin(d.x.div(d.y.add(1.2)).mul(23).add(time.mul(0.15))).mul(sin(d.z.div(d.y.add(1.2)).mul(17).sub(time.mul(0.11)))) as any;
    rgb = rgb.add(color("#9cc0c7").mul(smoothstep(0.4, 1, fan).mul(smoothstep(-0.2, 0.5, d.y)).mul(0.07)));
    return vec4(rgb, wet.mul(0.9));
  })() as any;
  deepMaterial.fog = false;
  const deep = new THREE.Mesh(deepGeometry, deepMaterial);
  deep.frustumCulled = false;
  deep.renderOrder = -9;
  deep.visible = false;
  disposables.push(deepGeometry, deepMaterial);

  // Fine specks hung round the month, sinking slowly and wandering, catching the light.
  const random = lehmer(3030);
  const SPECKS = 1400;
  const speckGeometry = new THREE.InstancedBufferGeometry();
  speckGeometry.setAttribute("position", new THREE.Float32BufferAttribute([-1, -1, 0, 1, -1, 0, 1, 1, 0, -1, 1, 0], 3));
  speckGeometry.setIndex([0, 1, 2, 0, 2, 3]);
  const at = new Float32Array(SPECKS * 4);
  for (let i = 0; i < SPECKS; i++) at.set([(random() - 0.5) * 18, random() * 12, -5 + random() * 11, 0.006 + 0.02 * random() ** 3], i * 4);
  speckGeometry.setAttribute("aAt", new THREE.InstancedBufferAttribute(at, 4));
  speckGeometry.instanceCount = SPECKS;
  const speckMaterial = new THREE.MeshBasicNodeMaterial({ transparent: true, depthWrite: false, blending: THREE.AdditiveBlending });
  const placed = attribute("aAt", "vec4") as any;
  const fall = mod(placed.y.sub(time.mul(0.05)), 12).sub(6) as any;
  const wander = vec3(sin(time.mul(0.13).add(placed.z.mul(3))), sin(time.mul(0.11).add(placed.x.mul(2))).mul(0.4), sin(time.mul(0.09).add(placed.x))).mul(0.25) as any;
  const centre = vec3(placed.x, fall, placed.z).add(wander).add(around) as any;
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
    return vec4(color("#cfe3e6").mul(glow.mul(twinkle).mul(wet).mul(0.6)), 1);
  })() as any;
  speckMaterial.fog = false;
  const specks = new THREE.Mesh(speckGeometry, speckMaterial);
  specks.frustumCulled = false;
  disposables.push(speckGeometry, speckMaterial);

  // Soft shafts of light slanting down from above, each its own width and lean, behind and beside the month.
  const shaftGeometry = new THREE.PlaneGeometry(1, 1);
  const shaftMaterial = new THREE.MeshBasicNodeMaterial({ transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, side: THREE.DoubleSide });
  shaftMaterial.colorNode = Fn(() => {
    const p = uv() as any;
    const across = float(1).sub(abs(p.x.sub(0.5)).mul(2)) as any;
    const streak = sin(p.x.mul(9).add(positionWorld.x.mul(0.7)).add(time.mul(0.2))).mul(0.3).add(0.7) as any;
    const a = across.mul(across).mul(smoothstep(0, 0.75, p.y)).mul(streak).mul(wet).mul(0.05) as any;
    return vec4(color("#a7ccd3").mul(a), 1);
  })() as any;
  shaftMaterial.fog = false;
  const shafts = new THREE.Group();
  for (let k = 0; k < 8; k++) {
    const m = new THREE.Mesh(shaftGeometry, shaftMaterial);
    const x = -9 + (k / 7) * 18 + (random() - 0.5) * 2;
    m.position.set(x, 3, -4 + random() * 3);
    m.scale.set(1.2 + random() * 2.4, 20, 1);
    m.rotation.set(0, (random() - 0.5) * 0.6, -0.18 - random() * 0.12);
    m.frustumCulled = false;
    shafts.add(m);
  }
  disposables.push(shaftGeometry, shaftMaterial);

  const group = new THREE.Group();
  const near = new THREE.Group();
  near.add(specks, shafts);
  group.add(deep, near);
  group.visible = false;

  // Each frame: how far the water is in, where the eye and the month are.
  const update = (amount: number, eye: THREE.Vector3, month: THREE.Vector3) => {
    wet.value = amount;
    deep.position.copy(eye);
    around.value.copy(month);
    shafts.position.copy(month);
    group.visible = deep.visible = amount > 0.001;
  };

  return { group, update, dispose: () => disposables.forEach((d) => d.dispose()) };
}
