/* eslint-disable @typescript-eslint/no-explicit-any -- TSL's node types do not model every operator. */
import * as THREE from "three/webgpu";
import { attribute, cameraPosition, float, mix, normalize, positionWorld, smoothstep, texture, uv, vec2, vec3 } from "three/tsl";
import { COMB, NX, NY, type Comb } from "./comb";
import type { Lighting } from "./light";
import { honeyShade } from "./look";
import { BENCH, BOTTOM_BAR, TRAY } from "./setting";

// The honey, thick as it is: out of every cut cell it wells and creeps down the face of the comb as a heavy film (a grid
// worked out on the processor; the thicker it runs the faster, and it leaves a glossy coat behind), over the bottom bar,
// and off its edge: there it gathers into a bead until the bead is heavy enough to fall, or, fed well, runs on in a
// stream, down through the air into the tray, where it settles into a pool. One honey all the way down.

const CELL = 0.25;
export const FW = Math.round(COMB.width / CELL);
const POOL_Y = BENCH + 0.3;
const FY0 = POOL_Y;
export const FH = Math.round((COMB.height / 2 - FY0) / CELL);
// The coat honey leaves behind it, how readily it runs, and the most it can.
const STAY = 0.012;
const RUN = 12;
const MAX_SPEED = 5;
// How much a full cell holds, as film over one film square.
const CELL_HONEY = 1.3;
const WELL = 0.22;
// The film's rows below the bar's edge hang in the air. A bead on the edge falls once it holds this much, and the edge
// goes on letting go until it is down to the last of it.
const LIP_ROW = Math.round((BOTTOM_BAR - FY0) / CELL);
const LIP_HOLD = 0.16;
const LIP_DONE = 0.03;
const GRAVITY = 980;
const POOL = { w: 96, d: 32 };
const FLAKES = 1400;

export type Honey = ReturnType<typeof buildHoney>;

export function buildHoney(l: Lighting, comb: Comb, low = false) {
  const film = new Float32Array(FW * FH);
  const next = new Float32Array(FW * FH);
  // Each column's own small lean, so the streams wander rather than drop plumb.
  const lean = new Float32Array(FW);
  for (let x = 0; x < FW; x++) lean[x] = Math.sin(x * 0.37) * 0.5 + Math.sin(x * 1.31 + 2) * 0.3 + Math.sin(x * 0.11 + 1) * 0.4;
  const filmData = new Float32Array(FW * FH * 4);
  const filmTexture = new THREE.DataTexture(filmData, FW, FH, THREE.RGBAFormat, THREE.FloatType);
  filmTexture.magFilter = filmTexture.minFilter = THREE.LinearFilter;
  filmTexture.needsUpdate = true;
  // Whether the bar's edge is letting go, column by column.
  const falling = new Uint8Array(FW);

  // The film: a sheet over the face, swollen by its thickness into rounded tongues, see-through where there is none.
  // Two vertices to a film square, or on Low one (a quarter of the vertices, each reading the film five times).
  const dense = low ? 1 : 2;
  const sheet = new THREE.PlaneGeometry(COMB.width, COMB.height / 2 - FY0, FW * dense, FH * dense).translate(0, (COMB.height / 2 + FY0) / 2, 0);
  const px = vec2(1 / FW, 1 / FH) as any;
  const thickAt = (at: any) => texture(filmTexture, at).r as any;
  const air = float(1).sub(smoothstep(BOTTOM_BAR - 0.05, BOTTOM_BAR + 0.05, positionWorld.y)) as any;
  const h = thickAt(uv()).mul(air.mul(0.5).add(1)) as any;
  // Thick honey stands proud of the comb, rounded at its edges as a bead of it is.
  const swell = (t: any) => t.mul(2.2).add(smoothstep(0.015, 0.12, t).mul(0.3)) as any;
  const filmMaterial = new THREE.MeshStandardNodeMaterial({ transparent: true, depthWrite: true, roughness: 1, metalness: 0 });
  filmMaterial.positionNode = attribute("position", "vec3").add(vec3(0, 0, swell(h).add(0.02)));
  const sx = swell(thickAt(uv().add(vec2(px.x, 0)))).sub(swell(thickAt(uv().sub(vec2(px.x, 0))))) as any;
  const sy = swell(thickAt(uv().add(vec2(0, px.y)))).sub(swell(thickAt(uv().sub(vec2(0, px.y))))) as any;
  const filmNormal = normalize(vec3(sx.negate().div(2 * CELL), sy.negate().div(2 * CELL), 1)) as any;
  filmMaterial.colorNode = vec3(0);
  const view = normalize(positionWorld.sub(cameraPosition)) as any;
  // The same honey on the comb, over the bar and falling through the air: one shading, one see-through.
  filmMaterial.emissiveNode = honeyShade(l, filmNormal, view, smoothstep(0.015, 0.15, h), positionWorld, 0);
  // Thin, it is a glaze the comb shows through; thick, a body of honey you cannot see into.
  filmMaterial.opacityNode = smoothstep(0.018, 0.04, h).mul(smoothstep(0.04, 0.2, h).mul(0.2).add(0.75));
  filmMaterial.alphaTest = 0.02;
  filmMaterial.depthWrite = false;
  const filmMesh = new THREE.Mesh(sheet, filmMaterial);
  filmMesh.renderOrder = 1;
  filmMesh.frustumCulled = false;

  // The pool in the tray: a height field, spreading slowly.
  const pool = new Float32Array(POOL.w * POOL.d);
  const poolNext = new Float32Array(POOL.w * POOL.d);
  const poolData = new Float32Array(POOL.w * POOL.d * 4);
  const poolTexture = new THREE.DataTexture(poolData, POOL.w, POOL.d, THREE.RGBAFormat, THREE.FloatType);
  poolTexture.magFilter = poolTexture.minFilter = THREE.LinearFilter;
  poolTexture.needsUpdate = true;
  const PW = TRAY.x * 2 - 0.4;
  const PD = TRAY.z * 2 - 0.4;
  const poolGeometry = new THREE.PlaneGeometry(PW, PD, POOL.w * dense, POOL.d * dense).rotateX(-Math.PI / 2);
  const poolUv = (x: any, z: any) => vec2(x.add(PW / 2).div(PW), float(1).sub(z.add(1.25).add(PD / 2).div(PD))) as any;
  const ph = texture(poolTexture, uv()).r as any;
  const ppx = vec2(1 / POOL.w, 1 / POOL.d) as any;
  const dx = texture(poolTexture, uv().add(vec2(ppx.x, 0))).r.sub(texture(poolTexture, uv().sub(vec2(ppx.x, 0))).r) as any;
  const dz = texture(poolTexture, uv().sub(vec2(0, ppx.y))).r.sub(texture(poolTexture, uv().add(vec2(0, ppx.y))).r) as any;
  const poolMaterial = new THREE.MeshStandardNodeMaterial({ transparent: true, roughness: 1 });
  poolMaterial.positionNode = attribute("position", "vec3").add(vec3(0, ph, 0));
  poolMaterial.colorNode = vec3(0);
  poolMaterial.emissiveNode = honeyShade(l, normalize(vec3(dx.negate().div(2 * (PW / POOL.w)), 1, dz.negate().div(2 * (PD / POOL.d)))), normalize(positionWorld.sub(cameraPosition)), smoothstep(0, 2.5, ph), positionWorld, 0.3);
  poolMaterial.opacityNode = smoothstep(0.02, 0.08, ph);
  poolMaterial.alphaTest = 0.02;
  const poolMesh = new THREE.Mesh(poolGeometry, poolMaterial);
  poolMesh.position.set(0, POOL_Y, -1.25);
  poolMesh.frustumCulled = false;
  // The pool's texture rows run from the tray's front (+z, uv.y 0 after the plane's turn) to its back.
  const poolAt = (x: number, z: number) => {
    const i = Math.round(((x + PW / 2) / PW) * (POOL.w - 1));
    const j = Math.round((1 - (z + 1.25 + PD / 2) / PD) * (POOL.d - 1));
    return i >= 0 && i < POOL.w && j >= 0 && j < POOL.d ? j * POOL.w + i : -1;
  };
  const poolTop = (x: number, z: number) => {
    const k = poolAt(x, z);
    return POOL_Y + (k >= 0 ? pool[k] : 0);
  };
  // Honey poured into the pool at a point, spread over a few cells.
  const pour = (x: number, z: number, volume: number) => {
    const area = (PW / POOL.w) * (PD / POOL.d);
    for (const [ox, oz, w] of [
      [0, 0, 0.4],
      [0.6, 0, 0.15],
      [-0.6, 0, 0.15],
      [0, 0.6, 0.15],
      [0, -0.6, 0.15]
    ]) {
      const k = poolAt(x + ox, z + oz);
      if (k >= 0) pool[k] += (volume * w) / area;
    }
  };

  // Wax cappings cut off: each a little domed disc, falling into the tray and staying there.
  const flakeGeometry = new THREE.CylinderGeometry(0.29, 0.31, 0.05, 6, 1).rotateX(Math.PI / 2);
  const flakeMaterial = new THREE.MeshStandardNodeMaterial({ color: "#efd98e", roughness: 0.55 });
  flakeMaterial.emissiveNode = (l.sun as any).mul(vec3(1, 0.55, 0.12)).mul(0.03);
  const flakes = new THREE.InstancedMesh(flakeGeometry, flakeMaterial, FLAKES);
  flakes.castShadow = true;
  flakes.receiveShadow = true;
  flakes.frustumCulled = false;
  const hidden = new THREE.Matrix4().makeScale(0, 0, 0);
  for (let i = 0; i < FLAKES; i++) flakes.setMatrixAt(i, hidden);
  const flake = Array.from({ length: FLAKES }, () => ({ p: new THREE.Vector3(), v: new THREE.Vector3(), q: new THREE.Quaternion(), spin: new THREE.Vector3(), live: false, rest: false }));
  let nextFlake = 0;
  const m = new THREE.Matrix4();
  const e = new THREE.Euler();
  const dq = new THREE.Quaternion();
  const one = new THREE.Vector3(1, 1, 1);
  const shed = (x: number, y: number, along: number) => {
    const fl = flake[nextFlake];
    nextFlake = (nextFlake + 1) % FLAKES;
    fl.p.set(x, y, 0.12);
    fl.v.set(along * 6 + (Math.random() - 0.5) * 8, 4 + Math.random() * 10, 6 + Math.random() * 10);
    fl.q.identity();
    fl.spin.set((Math.random() - 0.5) * 14, (Math.random() - 0.5) * 14, (Math.random() - 0.5) * 6);
    fl.live = true;
    fl.rest = false;
  };

  let landings = 0;

  const step = (dt: number) => {
    // Out of every cut cell with honey left, welling over its lower lip onto the face.
    const data = comb.data;
    let changed = false;
    for (let n = 0; n < NX * NY; n++) {
      const o = n * 4;
      if (data[o] > 0.5 || data[o + 2] <= 0 || data[o + 1] <= 0.001) continue;
      const out = Math.min(data[o + 1], (data[o + 1] * WELL + 0.02) * dt * (0.4 + comb.seeds[n * 4 + 1] * 1.2));
      data[o + 1] -= out;
      changed = true;
      // Over the lip's width, which is about two film squares.
      const fy = Math.floor((comb.cells[n * 4 + 1] - 0.24 - FY0) / CELL);
      for (const side of [-0.12, 0.12]) {
        const fx = Math.floor((comb.cells[n * 4] + side + COMB.width / 2) / CELL);
        if (fx >= 0 && fx < FW && fy >= 0 && fy < FH) film[fy * FW + fx] += out * CELL_HONEY * 0.5;
      }
    }
    if (changed) comb.state.needsUpdate = true;
    // Down the face, bottom row first so nothing moves twice in a step.
    next.set(film);
    for (let y = 0; y < FH; y++)
      for (let x = 0; x < FW; x++) {
        const k = y * FW + x;
        const h = film[k];
        if (y < LIP_ROW) {
          // Falling through the air, a square a step; into the pool at the bottom (a sound for each drop's arrival).
          if (h <= 0) continue;
          next[k] -= h;
          if (y === 0) {
            if (film[k + FW] <= 0.002 && h > 0.01) landings++;
            pour(x * CELL - COMB.width / 2, 0.1, h * CELL * CELL * 3);
          } else next[k - FW] += h;
          continue;
        }
        if (y === LIP_ROW) {
          // The bar's edge: a bead swells there until it is heavy enough, then lets go.
          if (!falling[x] && h >= LIP_HOLD) falling[x] = 1;
          if (falling[x] && h < LIP_DONE) falling[x] = 0;
          if (!falling[x]) {
            // Drawn along the edge into the fuller bead beside it, so it falls as separate strings, never as a sheet.
            if (x > 0 && x < FW - 1 && Math.max(film[k - 1], film[k + 1]) > h) {
              const t = h * Math.min(1, dt * 5);
              next[k] -= t;
              next[k + (film[k + 1] > film[k - 1] ? 1 : -1)] += t;
            }
            continue;
          }
          const drop = h * Math.min(1, dt * 9);
          next[k] -= drop;
          next[k - FW] += drop;
          continue;
        }
        if (h <= STAY) continue;
        const v = Math.min(MAX_SPEED, RUN * (h - STAY) + 1.5);
        const move = Math.min(h - STAY, ((h - STAY) * v * dt) / CELL);
        next[k] -= move;
        const left = x > 0 ? film[k - FW - 1] : 0;
        const right = x < FW - 1 ? film[k - FW + 1] : 0;
        const side = Math.max(-0.45, Math.min(0.45, (right - left) * 6 + lean[x] * 0.12));
        next[k - FW] += move * (1 - Math.abs(side));
        if (side > 0 && x < FW - 1) next[k - FW + 1] += move * side;
        else if (side < 0 && x > 0) next[k - FW - 1] += move * -side;
        else next[k - FW] += move * Math.abs(side);
        // Spreading sideways a little, as a thick sheet does.
        if (h > 0.3 && x > 0 && x < FW - 1) {
          const spread = (h - 0.3) * dt * 0.3;
          next[k] -= spread * 2;
          next[k - 1] += spread;
          next[k + 1] += spread;
        }
      }
    film.set(next);

    // The pool spreads, slowly.
    poolNext.set(pool);
    for (let j = 1; j < POOL.d - 1; j++)
      for (let i = 1; i < POOL.w - 1; i++) {
        const k = j * POOL.w + i;
        const lap = pool[k - 1] + pool[k + 1] + pool[k - POOL.w] + pool[k + POOL.w] - 4 * pool[k];
        poolNext[k] += lap * Math.min(0.2, dt * (0.1 + pool[k] * 2));
      }
    pool.set(poolNext);
  };

  let acc = 0;
  const STEP = 1 / 60;
  const update = (raw: number, time: number) => {
    acc = Math.min(acc + raw, STEP * 4);
    while (acc >= STEP) {
      acc -= STEP;
      step(STEP);
    }
    for (let k = 0; k < FW * FH; k++) filmData[k * 4] = film[k];
    filmTexture.needsUpdate = true;
    for (let k = 0; k < POOL.w * POOL.d; k++) poolData[k * 4] = pool[k];
    poolTexture.needsUpdate = true;

    // Cappings falling, tumbling, landing in the tray and staying there.
    let moved = false;
    for (let i = 0; i < FLAKES; i++) {
      const fl = flake[i];
      if (!fl.live || fl.rest) continue;
      moved = true;
      fl.v.y -= GRAVITY * 0.35 * raw;
      fl.v.multiplyScalar(1 - Math.min(1, raw * 2.5));
      fl.p.addScaledVector(fl.v, raw);
      if (fl.p.y > BOTTOM_BAR && fl.p.z < 0.15) {
        fl.p.z = 0.15;
        fl.v.z = Math.abs(fl.v.z) * 0.3;
      }
      e.set(fl.spin.x * raw, fl.spin.y * raw, fl.spin.z * raw);
      fl.q.multiply(dq.setFromEuler(e));
      const floor = poolTop(fl.p.x, fl.p.z) + 0.03;
      if (fl.p.y <= floor) {
        fl.p.y = floor;
        fl.rest = true;
        fl.q.setFromEuler(e.set(-Math.PI / 2 + (Math.random() - 0.5) * 0.6, Math.random() * 6, (Math.random() - 0.5) * 0.6));
        fl.p.x = THREE.MathUtils.clamp(fl.p.x, -TRAY.x + 0.5, TRAY.x - 0.5);
        fl.p.z = THREE.MathUtils.clamp(fl.p.z, -1.25 - TRAY.z + 0.5, -1.25 + TRAY.z - 0.5);
      }
      flakes.setMatrixAt(i, m.compose(fl.p, fl.q, one));
    }
    if (moved) flakes.instanceMatrix.needsUpdate = true;
  };

  // A fresh frame: the face wiped, the tray emptied.
  const reset = () => {
    film.fill(0);
    falling.fill(0);
    pool.fill(0);
    for (let i = 0; i < FLAKES; i++) {
      flake[i].live = false;
      flakes.setMatrixAt(i, hidden);
    }
    flakes.instanceMatrix.needsUpdate = true;
  };

  const group = new THREE.Group();
  group.add(filmMesh, poolMesh, flakes);
  return {
    group,
    update,
    shed,
    reset,
    landings: () => landings,
    debug: () => ({ falling: falling.reduce((a, b) => a + b, 0), film: +film.reduce((a, b) => a + b, 0).toFixed(1), pool: +pool.reduce((a, b) => a + b, 0).toFixed(1), landings }),
    geometries: [sheet, poolGeometry, flakeGeometry],
    materials: [filmMaterial, poolMaterial, flakeMaterial],
    textures: [filmTexture, poolTexture]
  };
}
