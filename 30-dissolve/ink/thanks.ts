/* eslint-disable @typescript-eslint/no-explicit-any -- TSL's node types do not model every operator. */
import * as THREE from "three/webgpu";
import { Fn, color, float, mix, mx_fractal_noise_float, mx_noise_vec3, sin, smoothstep, texture, time, uniform, uv, vec3, vec4 } from "three/tsl";
import { canvasTexture } from "../calendar/build";
import { MESSAGE } from "./clouds";

// The thank-you, drawn in pale glowing ink in the water: written on from left to right, the second line after the first,
// each stroke arriving as a soft cloud that tightens into the letters, still wavering a little as ink hung in water does.
// Laid out exactly as textPoints lays the same lines, so the wisps that curl off it start on its strokes. Stood where the
// calendar was, in the month's own frame.

const fontFamilies = () => {
  const style = getComputedStyle(document.documentElement);
  return { display: style.getPropertyValue("--font-display").trim() || "Arial, sans-serif", body: style.getPropertyValue("--font-body").trim() || "Arial, sans-serif" };
};

function lettering(blur: number) {
  const fonts = fontFamilies();
  const W = 2048;
  const H = 512;
  return canvasTexture(W, H, (ctx) => {
    ctx.fillStyle = "#fff";
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    if (blur) ctx.filter = `blur(${blur}px)`;
    const total = MESSAGE.lines.reduce((a, l) => a + l.size * 1.15, 0);
    let y = (H - total * H) / 2;
    for (const l of MESSAGE.lines) {
      const px = l.size * H;
      ctx.font = `${l.weight ?? 800} ${Math.round(px)}px ${l.family === "body" ? fonts.body : fonts.display}`;
      ctx.fillText(l.text, W / 2, y + px * 0.575);
      y += px * 1.15;
    }
  });
}

export function buildThanks(at: THREE.Vector3) {
  const crisp = lettering(0);
  const halo = lettering(14);
  const wide = lettering(40);
  const shown = uniform(0);
  const geometry = new THREE.PlaneGeometry(MESSAGE.width, MESSAGE.width / 4);
  const material = new THREE.MeshBasicNodeMaterial({ transparent: true, depthWrite: false, blending: THREE.AdditiveBlending });
  material.colorNode = Fn(() => {
    const p = uv() as any;
    // How far along the writing is, raggedly, the second line starting once the first is mostly done.
    const second = p.y.lessThan(0.42) as any;
    const along = p.x.add(mx_fractal_noise_float(vec3(p.x.mul(6), p.y.mul(9), 3.3), 3, 2, 0.5).mul(0.08)).add(second.select(float(0.55), float(0))) as any;
    const front = shown.mul(2.3).sub(0.1) as any;
    const here = smoothstep(0, 0.25, front.sub(along)) as any;
    const settle = smoothstep(0, 0.6, front.sub(along)) as any;
    // Each stroke wavers, less once it has settled.
    const sway = mx_noise_vec3(vec3(p.x.mul(5), p.y.mul(2.5), time.mul(0.12))).xy.mul(mix(float(0.02), float(0.0025), settle)) as any;
    const q = p.add(sway) as any;
    const sharp = texture(crisp, q).a.mul(settle) as any;
    const soft = texture(halo, q.add(sway)).a as any;
    const broad = texture(wide, q.add(sway.mul(2.5))).a as any;
    const breathe = sin(time.mul(0.6)).mul(0.08).add(1) as any;
    const glow = sharp.mul(1.05).add(soft.mul(0.5)).add(broad.mul(0.3).mul(breathe)) as any;
    const rgb = mix(color("#9cc6dc"), color("#f2f7fb"), sharp) as any;
    return vec4(rgb.mul(glow.mul(here)), 1);
  })() as any;
  material.fog = false;
  const mesh = new THREE.Mesh(geometry, material);
  mesh.position.copy(at);
  mesh.renderOrder = 2;
  mesh.visible = false;
  const update = (value: number) => {
    shown.value = value;
    mesh.visible = value > 0.001;
  };
  return { mesh, update, dispose: () => [crisp, halo, wide, geometry, material].forEach((d) => d.dispose()) };
}
