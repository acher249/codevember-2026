import { useEffect, useRef } from "react";
import { sound } from "../../shared/engine/sound";
import type { Impact } from "./pile";

// The cubes' sounds. Each landing a little glazed ceramic tick: a bright ring at a pitch set by its size (the small ones
// high, the plate's blocks lower), a second partial a little off a harmonic as fired clay has, and a dry grain of noise
// for the knock; as loud as it hit. Many land at once in a heap, so only the hardest few a frame are heard, and not too
// many a second. Locking into a letter: a short, firm snap that climbs as the message fills in.

let noise: AudioBuffer | null = null;
function grain(context: AudioContext) {
  if (noise && noise.sampleRate === context.sampleRate) return noise;
  noise = context.createBuffer(1, Math.floor(context.sampleRate * 0.5), context.sampleRate);
  const data = noise.getChannelData(0);
  for (let i = 0; i < data.length; i++) data[i] = Math.random() * 2 - 1;
  return noise;
}

function tick(level: number, pitch: number, pan: number, body: number, ring: number) {
  sound.custom((context, out, at) => {
    const p = context.createStereoPanner();
    p.pan.value = Math.max(-1, Math.min(1, pan));
    p.connect(out);
    for (const [ratio, gain] of [
      [1, 1],
      [2.76, 0.45]
    ]) {
      const osc = context.createOscillator();
      osc.type = "sine";
      osc.frequency.value = pitch * ratio;
      const env = context.createGain();
      env.gain.setValueAtTime(0, at);
      env.gain.linearRampToValueAtTime(0.16 * level * gain, at + 0.0015);
      env.gain.exponentialRampToValueAtTime(0.0001, at + ring / ratio);
      osc.connect(env);
      env.connect(p);
      osc.start(at);
      osc.stop(at + ring + 0.02);
    }
    const src = context.createBufferSource();
    src.buffer = grain(context);
    const band = context.createBiquadFilter();
    band.type = "bandpass";
    band.frequency.value = pitch * 1.6;
    band.Q.value = 1.4;
    const env = context.createGain();
    env.gain.setValueAtTime(0, at);
    env.gain.linearRampToValueAtTime(0.35 * level, at + 0.001);
    env.gain.exponentialRampToValueAtTime(0.0001, at + 0.012);
    src.connect(band);
    band.connect(env);
    env.connect(p);
    src.start(at, Math.random() * 0.4);
    src.stop(at + 0.03);
    if (body > 0) {
      const low = context.createOscillator();
      low.type = "sine";
      low.frequency.setValueAtTime(pitch * 0.22, at);
      low.frequency.exponentialRampToValueAtTime(pitch * 0.12, at + 0.04);
      const lenv = context.createGain();
      lenv.gain.setValueAtTime(0, at);
      lenv.gain.linearRampToValueAtTime(0.2 * body, at + 0.002);
      lenv.gain.exponentialRampToValueAtTime(0.0001, at + 0.05);
      low.connect(lenv);
      lenv.connect(p);
      low.start(at);
      low.stop(at + 0.07);
    }
    window.setTimeout(() => p.disconnect(), 600);
  });
}

// The clatter, from the frame's landings: the hardest three, if it is time for another.
let last = 0;
export function clatter(impacts: Impact[], now: number) {
  if (!impacts.length || now - last < 0.018) return;
  last = now;
  impacts.sort((a, b) => b.speed - a.speed);
  const many = Math.min(impacts.length, 3);
  for (let k = 0; k < many; k++) {
    const { speed, size, x } = impacts[k];
    const level = Math.min(1, (speed - 0.8) / 6) * (0.5 + Math.min(1, size / 0.12) * 0.5);
    const pitch = 3600 * Math.sqrt(0.0625 / size) * (0.85 + Math.random() * 0.3);
    tick(level * (k === 0 ? 1 : 0.6), Math.min(7000, pitch), x / 8, size > 0.1 ? level : 0, 0.05 + size * 0.4);
  }
}

// A cube clicking into the message, `progress` 0 to 1 through it.
let lastSnap = 0;
export function snap(progress: number, now: number) {
  if (now - lastSnap < 0.03) return;
  lastSnap = now;
  tick(0.55, 1500 + progress * 1600 + Math.random() * 120, (progress - 0.5) * 1.2, 0.8, 0.07);
}

// Made ahead, on the first press anywhere, so that the first clatter costs nothing: the grain of noise the ticks share.
export function warmSound() {
  sound.custom((context) => void grain(context));
}

// The message finished: a soft glassy chord, a major ninth spread across the stereo field, each note struck a moment after
// the last and ringing out long, with a shimmer of the octave above.
export function chord() {
  sound.custom((context, out, at) => {
    const notes = [261.63, 329.63, 392, 493.88, 587.33];
    notes.forEach((f, k) => {
      const t = at + k * 0.07;
      const p = context.createStereoPanner();
      p.pan.value = (k / (notes.length - 1) - 0.5) * 1.2;
      p.connect(out);
      for (const [ratio, gain] of [
        [1, 0.07],
        [2, 0.025],
        [3.01, 0.01]
      ]) {
        const osc = context.createOscillator();
        osc.type = "sine";
        osc.frequency.value = f * ratio;
        const env = context.createGain();
        env.gain.setValueAtTime(0, t);
        env.gain.linearRampToValueAtTime(gain, t + 0.01);
        env.gain.exponentialRampToValueAtTime(0.0001, t + 3.2 / ratio);
        osc.connect(env);
        env.connect(p);
        osc.start(t);
        osc.stop(t + 3.3);
      }
      window.setTimeout(() => p.disconnect(), 4000);
    });
  });
}

// The message let go: a soft low thump as it is struck, a bright glassy shiver spreading out from it, and a slow falling
// sigh of filtered noise as it pours away.
export function tumble() {
  sound.custom((context, out, at) => {
    const low = context.createOscillator();
    low.type = "sine";
    low.frequency.setValueAtTime(140, at);
    low.frequency.exponentialRampToValueAtTime(45, at + 0.35);
    const lowGain = context.createGain();
    lowGain.gain.setValueAtTime(0, at);
    lowGain.gain.linearRampToValueAtTime(0.35, at + 0.006);
    lowGain.gain.exponentialRampToValueAtTime(0.0001, at + 0.5);
    low.connect(lowGain);
    lowGain.connect(out);
    low.start(at);
    low.stop(at + 0.55);
    [1568, 2093, 2637, 3136, 3951].forEach((f, k) => {
      const t = at + 0.02 + k * 0.035;
      const osc = context.createOscillator();
      osc.type = "sine";
      osc.frequency.setValueAtTime(f, t);
      osc.frequency.exponentialRampToValueAtTime(f * 0.94, t + 1.2);
      const env = context.createGain();
      env.gain.setValueAtTime(0, t);
      env.gain.linearRampToValueAtTime(0.035, t + 0.004);
      env.gain.exponentialRampToValueAtTime(0.0001, t + 1.2);
      const pan = context.createStereoPanner();
      pan.pan.value = (k / 4 - 0.5) * 1.4;
      osc.connect(env);
      env.connect(pan);
      pan.connect(out);
      osc.start(t);
      osc.stop(t + 1.25);
    });
    const src = context.createBufferSource();
    src.buffer = grain(context);
    src.loop = true;
    const band = context.createBiquadFilter();
    band.type = "bandpass";
    band.Q.value = 0.8;
    band.frequency.setValueAtTime(3200, at);
    band.frequency.exponentialRampToValueAtTime(500, at + 1.6);
    const env = context.createGain();
    env.gain.setValueAtTime(0, at);
    env.gain.linearRampToValueAtTime(0.06, at + 0.15);
    env.gain.exponentialRampToValueAtTime(0.0001, at + 1.8);
    src.connect(band);
    band.connect(env);
    env.connect(out);
    src.start(at);
    src.stop(at + 1.85);
  });
}

// The dust's own sounds, after Dust's (days/30-dissolve/dust/sound.ts). The hiss of it in the air: a seamless loop of fine
// grains (a soft noise bed with thousands of tiny ticks in it), louder the more is being let off.
const RATE = 44100;
let sandLoop: Float32Array[] | null = null;
function sandBed() {
  if (sandLoop) return sandLoop;
  const length = 3 * RATE;
  const channels = [new Float32Array(length), new Float32Array(length)];
  for (const out of channels) {
    for (let i = 0; i < length; i++) out[i] = (Math.random() * 2 - 1) * 0.05;
    for (let g = 0; g < 9000; g++) {
      const at = Math.floor(Math.random() * length);
      const span = Math.floor(RATE * (0.0008 + Math.random() * 0.004));
      const level = Math.random() ** 3 * 0.5;
      for (let k = 0; k < span; k++) out[(at + k) % length] += (Math.random() * 2 - 1) * level * Math.exp(-k / (span * 0.3));
    }
  }
  sandLoop = channels;
  return sandLoop;
}

// The hiss, its level set each frame (0 to 1); made a moment after the page comes up, not on the first press.
export function useHiss() {
  const state = useRef({ gain: null as GainNode | null, context: null as AudioContext | null, asked: false, level: 0 });
  useEffect(() => {
    const s = state.current;
    const early = window.setTimeout(() => sandBed(), 1000);
    const timer = window.setInterval(() => {
      if (s.gain || s.asked || !sandLoop) return;
      sound.custom((context, out) => {
        if (s.gain) return;
        s.asked = true;
        grain(context);
        const [left, right] = sandBed();
        const buffer = context.createBuffer(2, left.length, RATE);
        buffer.copyToChannel(left as Float32Array<ArrayBuffer>, 0);
        buffer.copyToChannel(right as Float32Array<ArrayBuffer>, 1);
        const source = context.createBufferSource();
        source.buffer = buffer;
        source.loop = true;
        const high = context.createBiquadFilter();
        high.type = "highpass";
        high.frequency.value = 700;
        const low = context.createBiquadFilter();
        low.type = "lowpass";
        low.frequency.value = 6500;
        const gain = context.createGain();
        gain.gain.value = 0;
        source.connect(high);
        high.connect(low);
        low.connect(gain);
        gain.connect(out);
        source.start();
        s.gain = gain;
        s.context = context;
      });
    }, 400);
    return () => {
      window.clearTimeout(early);
      window.clearInterval(timer);
      if (s.gain && s.context) s.gain.gain.setTargetAtTime(0, s.context.currentTime, 0.2);
    };
  }, []);
  return (level: number) => {
    const s = state.current;
    if (!s.gain || !s.context || Math.abs(level - s.level) < 0.01) return;
    s.level = level;
    s.gain.gain.setTargetAtTime(level, s.context.currentTime, 0.15);
  };
}

// A cube going up in dust: a dry crumble, a handful of ticks over a fifth of a second.
let lastCrumble = 0;
export function crumbleSound(level: number, pan: number) {
  const now = performance.now();
  if (now - lastCrumble < 60) return;
  lastCrumble = now;
  sound.custom((context, out, at) => {
    const p = context.createStereoPanner();
    p.pan.value = Math.max(-1, Math.min(1, pan));
    p.connect(out);
    for (let k = 0; k < 7; k++) {
      const t = at + Math.random() * 0.2;
      const src = context.createBufferSource();
      src.buffer = grain(context);
      const band = context.createBiquadFilter();
      band.type = "bandpass";
      band.frequency.value = 900 + Math.random() * 3500;
      band.Q.value = 1.4;
      const env = context.createGain();
      env.gain.setValueAtTime(0, t);
      env.gain.linearRampToValueAtTime(0.35 * level * (0.4 + Math.random() * 0.6), t + 0.002);
      env.gain.exponentialRampToValueAtTime(0.0001, t + 0.02 + Math.random() * 0.05);
      src.connect(band);
      band.connect(env);
      env.connect(p);
      src.start(t, Math.random() * 0.4);
      src.stop(t + 0.1);
    }
    window.setTimeout(() => p.disconnect(), 1200);
  });
}

// The message blown apart, half to cubes and half to dust: the cubes' thump and glassy shiver (tumble), and over it a soft
// breath of air falling away with a scatter of fine grains in it.
export function burstSound(pan: number) {
  tumble();
  sound.custom((context, out, at) => {
    const p = context.createStereoPanner();
    p.pan.value = Math.max(-1, Math.min(1, pan * 0.6));
    p.connect(out);
    const src = context.createBufferSource();
    src.buffer = grain(context);
    src.loop = true;
    const band = context.createBiquadFilter();
    band.type = "bandpass";
    band.Q.value = 0.8;
    band.frequency.setValueAtTime(2400, at + 0.05);
    band.frequency.exponentialRampToValueAtTime(500, at + 1.4);
    const env = context.createGain();
    env.gain.setValueAtTime(0, at);
    env.gain.linearRampToValueAtTime(0.2, at + 0.1);
    env.gain.exponentialRampToValueAtTime(0.0001, at + 1.5);
    src.connect(band);
    band.connect(env);
    env.connect(p);
    src.start(at);
    src.stop(at + 1.55);
    window.setTimeout(() => p.disconnect(), 2200);
  });
  lastCrumble = 0;
  crumbleSound(0.4, pan);
}
