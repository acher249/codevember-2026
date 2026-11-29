import * as THREE from "three/webgpu";
import {
  abs,
  atan,
  cos,
  Discard,
  dot,
  exp,
  float,
  floor,
  Fn,
  fract,
  If,
  length,
  max,
  mix,
  mrt,
  mx_fractal_noise_float as fractal,
  mx_noise_float,
  normalize,
  output,
  packNormalToRGB,
  pow,
  screenUV,
  sin,
  smoothstep,
  sqrt,
  step,
  texture,
  uniform,
  uniformArray,
  uv,
  vec2,
  vec3,
  vec4,
  positionView
} from "three/tsl";
import { airAmount, airTint } from "../shared/engine/Post";
import { BLOB_SPAN, BLOBS, HALF, MAX_PORTALS, REACH, RIM, type Portal } from "./portal";

// How the portals look: five edges, each a different way for the hole in the world to end. All are in one shader, picked
// by a uniform, so switching compiles nothing. `index` is the shader's (and the sparks') number for it; the gaps are edges
// that were cut.

export const EDGES = [
  { value: "ember", label: "Ember", index: 0, a: ["#ff4a0a", "#ffd08a"], b: ["#2e52ff", "#b0dcff"] },
  { value: "plasma", label: "Plasma", index: 1, a: ["#0d8cff", "#d0f6ff"], b: ["#ff1f8c", "#ffd0ec"] },
  { value: "pixels", label: "Pixels", index: 3, a: ["#4dff66", "#1a99ff"], b: ["#d94dff", "#ff4d66"] },
  { value: "mercury", label: "Mercury", index: 4, a: ["#8cbfff", "#e6f2ff"], b: ["#ffbf59", "#fff0b3"] },
  { value: "singularity", label: "Singularity", index: 5, a: ["#ff7a1a", "#fff0d0"], b: ["#3a6bff", "#e0ecff"] }
] as const;

// The air the frame is seen through (index.tsx gives the same to the engine's depth of field): laid over what a portal
// shows too, by how far the light came, so the view through one is as hazy as the room it shows.
export const AIR = { amount: 0.06, rate: 0.014 };

export const edgeIndex = uniform(0);
export const clock = uniform(0);
// How strongly the braided thread and inner lip shared by every edge show, set per edge.
export const braid = uniform(1);
export const BRAID = [1, 0.8, 0.55, 0, 0.6, 0.7, 0.9, 0.6];

// Every portal's rim, one row each, written every frame.
export function makeRimTexture() {
  const data = new Uint16Array(RIM * MAX_PORTALS).fill(THREE.DataUtils.toHalfFloat(1));
  const tex = new THREE.DataTexture(data, RIM, MAX_PORTALS, THREE.RedFormat, THREE.HalfFloatType);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.ClampToEdgeWrapping;
  tex.magFilter = THREE.LinearFilter;
  tex.minFilter = THREE.LinearFilter;
  tex.generateMipmaps = false;
  tex.needsUpdate = true;
  return tex;
}

export function writeRim(tex: THREE.DataTexture, row: number, rim: Float32Array) {
  const data = tex.image.data as Uint16Array;
  for (let i = 0; i < RIM; i++) data[row * RIM + i] = THREE.DataUtils.toHalfFloat(rim[i]);
  tex.needsUpdate = true;
}

export type PortalUniforms = ReturnType<typeof portalUniforms>;
export function portalUniforms() {
  return {
    scale: uniform(1),
    linked: uniform(0),
    energy: uniform(1),
    deep: uniform(new THREE.Color()),
    hot: uniform(new THREE.Color()),
    // Where the portal's middle falls on screen, for the lens to pull toward.
    centre: uniform(new THREE.Vector2(0.5, 0.5)),
    // The view's projection, to turn its depth back into distance: the depth row (bent by the oblique near plane) and the
    // two focal terms.
    depthRow: uniform(new THREE.Vector4(0, 0, -1, -0.1)),
    focal: uniform(new THREE.Vector2(1, 1)),
    // The metaballs: x, y and radius, metres at size 1.
    blobs: uniformArray(
      Array.from({ length: BLOBS }, () => new THREE.Vector4()),
      "vec4"
    ) as any
  };
}

export function writeBlobs(u: PortalUniforms, p: Portal) {
  for (let i = 0; i < BLOBS; i++) u.blobs.array[i].set(p.blobs[i * 3], p.blobs[i * 3 + 1], p.blobs[i * 3 + 2], 0);
}

const TAU = Math.PI * 2;
const fbm = fractal as any;
const hash = (c: any) => fract(sin(dot(c, vec2(127.1, 311.7))).mul(43758.5453)) as any;
const palette = (h: any) =>
  vec3(0.5).add(
    vec3(0.5).mul(
      cos(
        vec3(h)
          .add(vec3(0, 0.33, 0.67))
          .mul(TAU)
      )
    )
  ) as any;

// Distance out from a portal's outline at qq (oval units), metres-ish: the merged metaballs' 1/√(Σ r²/d²) over the jelly
// ring's radius there.
function outlineDistance(qq: any, blobs: any, rim: any, size: any) {
  const m = qq.mul(vec2(HALF.x, HALF.y)) as any;
  let f: any = float(0);
  for (let k = 0; k < BLOBS; k++) {
    const b = blobs.element(k) as any;
    const d = m.sub(b.xy) as any;
    f = f.add(b.z.mul(b.z).div(dot(d, d).add(4e-4)));
  }
  return float(1).div(sqrt(f)).div(rim).sub(1).mul(BLOB_SPAN).mul(size) as any;
}

// The portal's surface: what is beyond it (another portal's view, or a slow vortex while it leads nowhere) inside the
// rim, and the chosen edge round it. Drawn premultiplied, so an edge can both glow (add light) and smoke (hide).
export function portalMaterial(row: number, u: PortalUniforms, rimTex: THREE.Texture, view: THREE.RenderTarget | null) {
  const material = new THREE.MeshBasicNodeMaterial({ transparent: true, depthWrite: false, side: THREE.FrontSide });
  material.premultipliedAlpha = true;
  seeThrough(material);
  // The portal's row of the rim texture, as a uniform: a number in the code would make every portal's shader its own, and
  // each of the eight (and their stubs) would compile separately.
  const v = uniform((row + 0.5) / MAX_PORTALS);
  // Every read of the view, so the target it reads can be swapped (portals share a few targets between them).
  const reads: any[] = [];
  const depthReads: any[] = [];

  // Built again once the scene's depth is known (`occlude`), so a portal hides behind whatever stands in front of it: it
  // is drawn in a pass of its own over the finished frame, without the scene's depth buffer.
  const make = (sceneZ: any) =>
    Fn(() => {
      const q = uv()
        .sub(0.5)
        .mul(REACH * 2)
        .toVar() as any;
      const rho = length(q).toVar() as any;
      const theta = atan(q.y, q.x).toVar() as any;
      const rimAt = (qq: any) => texture(rimTex, vec2(atan(qq.y, qq.x).div(TAU).add(0.5), v)).level(float(0)).r as any;
      // Edges grow with the portal, but more slowly than it does, so a small one isn't all edge and a big one stays bold.
      const size = sqrt(u.scale.max(0.02)) as any;
      // Distance out from the outline (metres, roughly): the merged metaballs' 1/√(Σ r²/d²) over the jelly ring there.
      const dmAt = (qq: any) => outlineDistance(qq, u.blobs, rimAt(qq), size);
      const dm = dmAt(q).toVar() as any;
      const p = q.mul(vec2(HALF.x, HALF.y)).mul(size).toVar() as any;
      const dir = normalize(p.add(vec2(1e-5, 0))).toVar() as any;
      const t = clock as any;
      const deep = u.deep as any;
      const hot = u.hot as any;
      const energy = u.energy as any;

      // Beyond: a slow vortex while it leads nowhere.
      const swirlNow = () => {
        const a = theta.add(t.mul(0.45)).sub(rho.mul(2.4)) as any;
        const n = fbm(vec3(cos(a).mul(rho).mul(2.2) as any, sin(a).mul(rho).mul(2.2) as any, t.mul(0.2)), 3, 2, 0.5, 1) as any;
        const s = pow(n.mul(0.5).add(0.5).clamp(0, 1), float(2)) as any;
        return deep
          .mul(s.mul(0.55).add(0.03))
          .mul(float(1.25).sub(rho.mul(0.6)).max(0))
          .add(hot.mul(pow(s, float(5)).mul(0.9))) as any;
      };
      // Only worked out while it shows: a linked portal skips the vortex's noise altogether.
      const swirl = vec3(0).toVar() as any;
      If((u.linked as any).lessThan(0.999), () => {
        swirl.assign(swirlNow());
      });
      const beyond = (offset: any) => {
        if (!view) return swirl;
        const at = screenUV.add(offset) as any;
        const read = texture(view.texture, at).level(float(0)) as any;
        const depthRead = texture(view.depthTexture!, at).level(float(0)) as any;
        reads.push(read);
        depthReads.push(depthRead);
        // Distance from the eye (through the portal) to what is seen, solved from the oblique projection's depth.
        const row = u.depthRow as any;
        const xn = at.x.mul(2).sub(1) as any;
        const yn = float(1).sub(at.y.mul(2)) as any;
        const z = row.w.div(depthRead.r.negate().add(row.x.mul(xn).div(u.focal.x)).add(row.y.mul(yn).div(u.focal.y)).sub(row.z)) as any;
        const thick = float(1)
          .sub(exp(z.max(-400).mul(AIR.rate)))
          .mul(AIR.amount)
          .mul(airAmount) as any;
        const seen = mix(read.rgb, airTint, thick.clamp(0, 1)) as any;
        return mix(swirl, seen, u.linked) as any;
      };

      const out = vec4(0).toVar() as any;
      const style = edgeIndex as any;

      If(style.lessThan(0.5), () => {
        // Ember: the lip burns like paper, white-hot at the line, a thick smouldering crust outside it, flames licking off
        // it (leaning upward) and a broad warm halo. The charring only just reaches in, so the hole stays its full size.
        const flow = p.mul(1.6).sub(dir.mul(t.mul(0.3))) as any;
        const n = fbm(vec3(flow, t.mul(0.15)), 3, 2, 0.5, 1) as any;
        const fray = mx_noise_float(vec3(p.mul(9).sub(dir.mul(t.mul(0.8))), t.mul(0.5))) as any;
        const e = dm.add(n.mul(0.03)).add(fray.mul(0.01)) as any;
        const inside = float(1).sub(smoothstep(-0.003, 0.003, e)) as any;
        const lick = fbm(vec3(vec2(cos(theta), sin(theta)).mul(3.0), rho.mul(3.2).sub(t.mul(1.3))), 3, 2, 0.5, 1)
          .mul(0.5)
          .add(0.5) as any;
        const reach = lick.mul(lick).mul(0.6).mul(dir.y.mul(0.5).add(0.75)).mul(energy).add(0.05) as any;
        const flame = float(1)
          .sub(smoothstep(0, reach, e))
          .mul(smoothstep(-0.01, 0.01, e)) as any;
        const glow = exp(abs(e).mul(-1 / 0.055)).mul(energy) as any;
        const core = exp(abs(e).mul(-1 / 0.012)) as any;
        const crust = float(1)
          .sub(smoothstep(0.04, n.mul(0.05).add(0.13), e))
          .mul(step(0, e))
          .mul(pow(fray.mul(0.5).add(0.5), float(2)).mul(1.6).add(0.3)) as any;
        const halo = exp(e.max(0).mul(-1 / 0.32))
          .mul(step(0, e))
          .mul(0.5)
          .mul(energy) as any;
        const charred = smoothstep(-0.07, -0.004, e).mul(inside) as any;
        const fire = mix(deep, hot, glow.add(core).clamp(0, 1)) as any;
        const light = fire.mul(glow.mul(3.5).add(core.mul(5)).add(halo).add(flame.mul(2.2))).add(mix(deep, hot, crust.mul(0.4)).mul(crust.mul(2.2).mul(energy))) as any;
        const sparks = pow(fray.mul(0.5).add(0.5), float(8))
          .mul(smoothstep(0.0, 0.04, e))
          .mul(float(1).sub(smoothstep(0.06, 0.5, e)))
          .mul(8) as any;
        const ash = beyond(vec2(0))
          .mul(float(1).sub(charred.mul(0.95)))
          .add(deep.mul(charred.mul(charred).mul(0.6))) as any;
        out.assign(
          vec4(
            ash.mul(inside).add(light).add(hot.mul(sparks)),
            inside.add(
              float(1)
                .sub(inside)
                .mul(halo.mul(0.2).add(flame.mul(0.2)).add(crust.mul(0.6)).min(1))
            )
          )
        );
      })
        .ElseIf(style.lessThan(1.5), () => {
          // Plasma: long tongues of flame running outward round the rim, a thick blazing core, arcs crackling through
          // the flames, and the view behind wavering in the heat.
          const ring = vec2(cos(theta), sin(theta)) as any;
          const n = fbm(vec3(ring.mul(2.3), rho.mul(2.4).sub(t.mul(1.9))), 4, 2, 0.5, 1) as any;
          const tongue = n.mul(0.5).add(0.5).clamp(0, 1) as any;
          const reach = tongue.mul(tongue).mul(1.05).mul(energy).add(0.08) as any;
          const flame = float(1)
            .sub(smoothstep(0, reach, dm))
            .mul(smoothstep(-0.02, 0.0, dm)) as any;
          const core = exp(abs(dm).mul(-1 / 0.03)).add(exp(abs(dm.sub(0.03)).mul(-1 / 0.06)).mul(0.5)) as any;
          const crackle = abs(mx_noise_float(vec3(p.mul(6), t.mul(2.6)))) as any;
          const arc = float(1)
            .sub(smoothstep(0, 0.03, crackle))
            .mul(float(1).sub(smoothstep(0, 0.7, dm)))
            .mul(step(0, dm)) as any;
          const inside = float(1).sub(smoothstep(-0.002, 0.002, dm)) as any;
          const heat = mx_noise_float(vec3(p.mul(9), t.mul(2.2)))
            .mul(smoothstep(-0.3, 0, dm))
            .mul(inside)
            .mul(0.01) as any;
          const light = mix(deep, hot, core.add(flame.mul(flame).mul(0.5)).clamp(0, 1))
            .mul(flame.mul(3.0).add(core.mul(4.5)).add(arc.mul(4)))
            .mul(energy) as any;
          out.assign(
            vec4(
              beyond(vec2(heat, heat.mul(-0.7)))
                .mul(inside)
                .add(light),
              inside.add(
                float(1)
                  .sub(inside)
                  .mul(flame.mul(0.3).add(core.mul(0.3)).min(1))
              )
            )
          );
        })
        .ElseIf(style.lessThan(3.5), () => {
          // Pixels: the edge broken into glowing blocks, a solid band of them just outside the line and more scattered out
          // past it, flickering on a fast tick; only the blocks right at the line drop out, so the view stays clear.
          const cell = float(0.06) as any;
          const index = floor(p.div(cell)) as any;
          const centre = index.add(0.5).mul(cell) as any;
          const cq = centre.div(vec2(HALF.x, HALF.y).mul(size)) as any;
          const cdm = dmAt(cq) as any;
          const tick = floor(t.mul(9)) as any;
          const h = hash(index.add(vec2(tick.mul(17.3), tick.mul(3.1)))) as any;
          const h2 = hash(index) as any;
          const scatter = smoothstep(0.05, 0.55, cdm) as any;
          const solid = step(cdm, 0.1).mul(step(0.12, h)) as any;
          const on = max(solid, step(scatter, h.mul(0.96))).mul(step(0, cdm)) as any;
          const band = smoothstep(-0.07, 0, cdm).mul(step(cdm, 0)) as any;
          const hole = step(h, band.mul(0.45)) as any;
          const inside = step(dm, 0)
            .mul(step(cdm, 0.0).max(step(dm, -0.08)))
            .mul(float(1).sub(hole)) as any;
          const f = fract(p.div(cell)) as any;
          const bevel = smoothstep(0, 0.12, f.x)
            .mul(smoothstep(0, 0.12, float(1).sub(f.x)))
            .mul(smoothstep(0, 0.12, f.y))
            .mul(smoothstep(0, 0.12, float(1).sub(f.y))) as any;
          const block = mix(deep, hot, h2)
            .mul(h.mul(2.4).add(0.8))
            .mul(mix(float(0.4), float(1), bevel))
            .mul(energy) as any;
          const jump = vec2(hash(index.add(7.0)), hash(index.add(13.0)))
            .sub(0.5)
            .mul(0.015)
            .mul(band)
            .mul(step(0.6, hash(index.add(tick)))) as any;
          const seen = beyond(jump).add(deep.mul(band.mul(step(0.85, h)).mul(0.8))) as any;
          out.assign(vec4(seen.mul(inside).add(block.mul(on).mul(float(1).sub(inside))), inside.add(on.mul(float(1).sub(inside)).mul(0.92))));
        })
        .ElseIf(style.lessThan(4.5), () => {
          // Mercury: a thick lip of liquid chrome riding the rim, ripples running round it, mirroring the view with a
          // thin-film sheen at its edges and a cold glow off it, and bending the view just inside.
          const ripple = sin(theta.mul(7).add(t.mul(2.1)))
            .mul(0.014)
            .add(sin(theta.mul(12).sub(t.mul(3.3))).mul(0.007))
            .add(sin(theta.mul(3).add(t.mul(0.7))).mul(0.012)) as any;
          const swell = fbm(vec3(cos(theta).mul(1.6) as any, sin(theta).mul(1.6) as any, t.mul(0.35)), 3, 2, 0.5, 1) as any;
          const width = swell.mul(0.07).add(0.2) as any;
          const d = dm.add(ripple.mul(1.4)) as any;
          const x = d.sub(width.mul(0.38)).div(width) as any;
          const tube = float(1).sub(smoothstep(0.85, 1.0, abs(x))) as any;
          const lift = sqrt(float(1).sub(x.mul(x)).max(0)) as any;
          const normal = normalize(vec3(dir.mul(x), lift.add(0.05))) as any;
          const spec = pow(dot(normal, normalize(vec3(-0.4, 0.7, 0.6))).max(0), float(60))
            .mul(4)
            .add(pow(dot(normal, normalize(vec3(0.5, -0.35, 0.8))).max(0), float(16)).mul(0.7)) as any;
          const mirrored = beyond(dir.mul(x.mul(-0.09))) as any;
          const grey = dot(mirrored, vec3(0.3, 0.59, 0.11)) as any;
          const chrome = mix(vec3(grey), mirrored, 0.35).mul(1.25).add(deep.mul(0.12)) as any;
          const sheen = palette(x.mul(0.9).add(theta.mul(0.08)).add(t.mul(0.05))) as any;
          const fresnel = pow(abs(x), float(2.5)) as any;
          const lip = mix(chrome, chrome.mul(sheen).mul(1.8), fresnel.mul(0.45).add(0.12)).add(hot.mul(spec)).mul(energy.mul(0.3).add(0.7)) as any;
          const inner = float(1).sub(smoothstep(-0.002, 0.002, d)) as any;
          const glow = exp(
            d
              .sub(width.mul(1.38))
              .max(0)
              .mul(-1 / 0.12)
          )
            .mul(step(width.mul(1.38), d))
            .mul(0.5) as any;
          const bend = dir.mul(smoothstep(-0.5, width.mul(-0.5), d).mul(-0.03)) as any;
          const seen = beyond(bend).mul(inner) as any;
          out.assign(vec4((mix(seen, lip, tube) as any).add(deep.mul(glow)), max(inner, tube)));
        })
        .Else(() => {
          // Singularity: a black hole's shadow round the portal, a hot accretion ring spirals into the
          // rim, brighter on the side swinging toward you, and a black horizon rings the view inside.
          const band = float(1)
            .sub(smoothstep(0, 0.55, dm))
            .mul(smoothstep(-0.02, 0.0, dm)) as any;
          const swirlAngle = theta.sub(t.mul(1.2)).add(dm.mul(9)) as any;
          const streak = fbm(vec3(cos(swirlAngle).mul(3) as any, sin(swirlAngle).mul(3) as any, dm.mul(13)), 3, 2, 0.5, 1)
            .mul(0.5)
            .add(0.5) as any;
          const doppler = dir.x.mul(0.6).add(1) as any;
          const disc = band.mul(streak.mul(streak).mul(2.5).add(0.3)).mul(doppler).mul(energy) as any;
          const horizon = smoothstep(-0.07, -0.005, dm).mul(step(dm, 0)).mul(0.85) as any;
          const photon = exp(abs(dm.sub(0.01)).mul(-1 / 0.014)).mul(2.2) as any;
          const inside = float(1).sub(smoothstep(-0.002, 0.002, dm)) as any;
          const fade = float(1).sub(smoothstep(0.5, 0.85, dm)) as any;
          const light = mix(deep, hot, streak.mul(band)).mul(disc.mul(3).add(photon)) as any;
          const seen = beyond(vec2(0)).mul(float(1).sub(horizon)) as any;
          // A shadow round the hole, where the disc swallows the light behind it.
          const shadow = band.mul(fade).mul(0.35) as any;
          out.assign(vec4(seen.mul(inside).add(light), max(inside, shadow)));
        });

      // Shared by every edge: two bright threads braiding round the outline with beads of light running along them, and a
      // shadowed lip just inside, as if the hole had depth.
      const b = braid as any;
      const offA = sin(
        theta
          .mul(5)
          .sub(t.mul(1.7))
          .add(sin(theta.mul(2).add(t.mul(0.6))).mul(1.5))
      ).mul(0.02) as any;
      const offB = sin(theta.mul(7).add(t.mul(2.3)).add(1.3)).mul(0.016) as any;
      const thread = exp(abs(dm.sub(offA)).mul(-1 / 0.003)).add(exp(abs(dm.add(offB)).mul(-1 / 0.003))) as any;
      const bead = pow(
        sin(theta.mul(3).sub(t.mul(2.6)))
          .mul(0.5)
          .add(0.5),
        float(10)
      ).add(
        pow(
          sin(theta.mul(4).add(t.mul(1.9)).add(2.0))
            .mul(0.5)
            .add(0.5),
          float(14)
        )
      ) as any;
      const lipShade = smoothstep(-0.1, 0, dm).mul(step(dm, 0)).mul(0.35).mul(b) as any;
      const threadLight = mix(deep, hot, bead.clamp(0, 1))
        .mul(thread.mul(bead.mul(3).add(0.7)))
        .mul(b)
        .mul(energy) as any;
      out.assign(vec4(out.rgb.mul(float(1).sub(lipShade)).add(threadLight), out.a.add(thread.mul(0.3).mul(b)).min(1)));

      // Nothing reaches the quad's own edge.
      const fade = float(1).sub(smoothstep(REACH * 0.82, REACH * 0.98, rho)) as any;
      const final = out.mul(fade).toVar() as any;
      // Where it draws (next to) nothing, it writes nothing: the scene pass's normal and motion outputs aren't blended,
      // so even a clear fragment would overwrite them and occlusion would darken the whole quad.
      If(final.a.max(final.r).max(final.g).max(final.b).lessThan(0.004), () => Discard());
      if (sceneZ) If((sceneZ as any).greaterThan((positionView as any).z.add(0.03)), () => Discard());
      return final;
    })();
  material.colorNode = make(null);
  let current = view;
  const setView = (target: THREE.RenderTarget) => {
    current = target;
    for (const read of reads) read.value = target.texture;
    for (const read of depthReads) read.value = target.depthTexture;
  };
  const occlude = (sceneZ: any) => {
    reads.length = 0;
    depthReads.length = 0;
    material.colorNode = make(sceneZ);
    if (current) setView(current);
    material.needsUpdate = true;
  };
  return { material, setView, occlude };
}

// What a see-through surface leaves in the scene pass's other outputs: a normal facing the eye, which occlusion and
// bounce light read as open air. The "" output is for targets without named outputs (the views through portals).
function seeThrough(material: THREE.NodeMaterial) {
  material.mrtNode = mrt({ output, "": output, normal: packNormalToRGB(vec3(0, 0, 1)) });
}

// Where a carried portal would land, so a shot can be lined up: its own living outline (the same metaballs and jelly rim
// as the one in hand, so it wobbles as that does), traced in glowing dashes that run round it, with a soft glow either
// side. Bright enough for bloom to catch.
export const GHOST_REACH = 2.6;
export function ghostUniforms() {
  return {
    colour: uniform(new THREE.Color()),
    row: uniform(0),
    scale: uniform(1),
    blobs: uniformArray(
      Array.from({ length: BLOBS }, () => new THREE.Vector4()),
      "vec4"
    ) as any
  };
}
export function ghostMaterial(g: ReturnType<typeof ghostUniforms>, rimTex: THREE.Texture) {
  const material = new THREE.MeshBasicNodeMaterial({ transparent: true, depthWrite: false });
  material.premultipliedAlpha = true;
  seeThrough(material);
  material.colorNode = Fn(() => {
    const q = uv().sub(0.5).mul(GHOST_REACH) as any;
    const theta = atan(q.y, q.x) as any;
    const v = (g.row as any).add(0.5).div(MAX_PORTALS) as any;
    const rim = texture(rimTex, vec2(theta.div(TAU).add(0.5), v)).level(float(0)).r as any;
    const d = outlineDistance(q, g.blobs, rim, sqrt((g.scale as any).max(0.02))) as any;
    const line = exp(abs(d).mul(-1 / 0.012)) as any;
    const dash = smoothstep(0.35, 0.45, fract(theta.div(TAU).mul(40).add(clock.mul(0.5))))
      .mul(float(1).sub(smoothstep(0.85, 0.95, fract(theta.div(TAU).mul(40).add(clock.mul(0.5))))))
      .mul(0.85)
      .add(0.15) as any;
    const pulse = sin(clock.mul(4)).mul(0.15).add(0.85) as any;
    const glow = exp(abs(d).mul(-1 / 0.07)).mul(0.25) as any;
    const fill = smoothstep(0, -0.3, d).mul(0.05) as any;
    const a = line.mul(dash).add(glow).mul(pulse).add(fill) as any;
    If(a.lessThan(0.004), () => Discard());
    return vec4((g.colour as any).mul(line.mul(dash).mul(4).add(glow.mul(1.5)).add(fill).mul(pulse)), a.mul(0.25).min(1));
  })();
  return material;
}

// A portal's two colours: its end of the pair, turned a little round the colour wheel for each further pair so pairs can
// be told apart.
export const edgeColours = (edge: number, portal: number) => {
  const e = EDGES.find((x) => x.index === edge) ?? EDGES[0];
  const pair = portal % 2 === 0 ? e.a : e.b;
  const turn = Math.floor(portal / 2) * 0.11;
  return [new THREE.Color(pair[0]).offsetHSL(turn, 0, 0), new THREE.Color(pair[1]).offsetHSL(turn * 0.5, 0, 0)] as const;
};
