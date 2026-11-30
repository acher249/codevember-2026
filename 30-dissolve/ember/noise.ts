/* eslint-disable @typescript-eslint/no-explicit-any -- TSL's node types do not model every operator. */
import * as THREE from "three/webgpu";
import { texture, vec2 } from "three/tsl";

// The fire's noise, baked: a small tiling picture of soft value noise, read in one lookup where three's own noise works
// out eight gradients a pixel. Four unrelated channels, the first two of two octaves for plain noise, the last two of
// three for fractal. Eight cells across at its coarsest, so a unit of the month is a cell, as three's noise has it.

const SIZE = 256;
const CELLS = 8;
let map: THREE.DataTexture | null = null;

function valueNoise(seed: number, cells: number) {
  const lattice = new Float32Array(cells * cells);
  let state = seed * 9301 + 49297;
  for (let i = 0; i < lattice.length; i++) {
    state = (state * 9301 + 49297) % 233280;
    lattice[i] = state / 233280;
  }
  const out = new Float32Array(SIZE * SIZE);
  const fade = (t: number) => t * t * (3 - 2 * t);
  for (let y = 0; y < SIZE; y++) {
    const fy = (y / SIZE) * cells;
    const y0 = Math.floor(fy);
    const ty = fade(fy - y0);
    for (let x = 0; x < SIZE; x++) {
      const fx = (x / SIZE) * cells;
      const x0 = Math.floor(fx);
      const tx = fade(fx - x0);
      const at = (i: number, j: number) => lattice[((j % cells) * cells + (i % cells)) | 0];
      const a = at(x0, y0) + (at(x0 + 1, y0) - at(x0, y0)) * tx;
      const b = at(x0, y0 + 1) + (at(x0 + 1, y0 + 1) - at(x0, y0 + 1)) * tx;
      out[y * SIZE + x] = a + (b - a) * ty;
    }
  }
  return out;
}

export function noiseMap() {
  if (map) return map;
  const data = new Uint8Array(SIZE * SIZE * 4);
  for (let c = 0; c < 4; c++) {
    const octaves = c < 2 ? 2 : 3;
    const layers = Array.from({ length: octaves }, (_, o) => valueNoise(c * 17 + o * 5 + 3, CELLS << o));
    const weight = layers.reduce((sum, _, o) => sum + 0.5 ** o, 0);
    for (let i = 0; i < SIZE * SIZE; i++) {
      let v = 0;
      for (let o = 0; o < octaves; o++) v += layers[o][i] * 0.5 ** o;
      data[i * 4 + c] = Math.round((v / weight) * 255);
    }
  }
  map = new THREE.DataTexture(data, SIZE, SIZE, THREE.RGBAFormat, THREE.UnsignedByteType);
  map.wrapS = map.wrapT = THREE.RepeatWrapping;
  map.magFilter = THREE.LinearFilter;
  map.minFilter = THREE.LinearMipmapLinearFilter;
  map.generateMipmaps = true;
  map.needsUpdate = true;
  return map;
}

// Noise about -1 to 1, as three's mx_noise_float at `p`; given `t`, slowly changing with it (two layers drifting apart).
export function noise(p: any, t?: any) {
  const at = p.div(CELLS) as any;
  if (t === undefined) return texture(noiseMap(), at).r.sub(0.5).mul(2.6) as any;
  const a = texture(noiseMap(), at.add(vec2(t.mul(0.061), t.mul(0.037)))).r as any;
  const b = texture(noiseMap(), at.sub(vec2(t.mul(0.043), t.mul(0.067)))).g as any;
  return a.add(b).sub(1).mul(1.9) as any;
}

// Fractal noise about -1 to 1, as mx_fractal_noise_float of three octaves at `p`, with `t` as `noise` has it.
export function fractal(p: any, t?: any) {
  const at = p.div(CELLS) as any;
  if (t === undefined) return texture(noiseMap(), at).b.sub(0.5).mul(2.8) as any;
  const a = texture(noiseMap(), at.add(vec2(t.mul(0.05), t.mul(0.03)))).b as any;
  const b = texture(noiseMap(), at.sub(vec2(t.mul(0.035), t.mul(0.055)))).a as any;
  return a.add(b).sub(1).mul(2) as any;
}
