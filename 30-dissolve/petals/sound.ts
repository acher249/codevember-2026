import { useEffect, useRef } from "react";
import { sound } from "../../shared/engine/sound";

// The butterflies' sounds, made on the engine's context. A tile taking flight: two dozen paper wings beating at once,
// many soft dry flaps close together that thin out as the flock goes, over a breath of air as the sheet lifts. Under
// everything a light, airy bed: slow swells of soft noise, a little more of it with more in the air.

const RATE = 44100;
let made: Float32Array[] | null = null;
function air() {
  if (made) return made;
  const seconds = 6;
  const length = seconds * RATE;
  const out = [new Float32Array(length), new Float32Array(length)];
  for (let ch = 0; ch < 2; ch++) {
    const data = out[ch];
    // Soft noise (white, gently low-passed twice), swelling in whole cycles of the loop so it repeats without a seam.
    let a = 0;
    let b = 0;
    const swell = [1 / seconds, 2 / seconds, 3 / seconds];
    const p = [Math.random() * 6, Math.random() * 6, Math.random() * 6];
    for (let i = 0; i < length; i++) {
      const t = i / RATE;
      a += (Math.random() * 2 - 1 - a) * 0.08;
      b += (a - b) * 0.08;
      const level = 0.55 + 0.25 * Math.sin(t * swell[0] * Math.PI * 2 + p[0]) + 0.12 * Math.sin(t * swell[1] * Math.PI * 2 + p[1]) + 0.08 * Math.sin(t * swell[2] * Math.PI * 2 + p[2]);
      data[i] = b * level * 2.2;
    }
    // Cross-fade the ends so the loop meets itself.
    const fade = Math.floor(RATE * 0.3);
    for (let i = 0; i < fade; i++) {
      const k = i / fade;
      data[i] = data[i] * k + data[length - fade + i] * (1 - k);
    }
    out[ch] = data.slice(0, length - fade);
  }
  made = out;
  return made;
}

// The bed, its level set each frame (0 to 1).
export function useAir() {
  const state = useRef({ gain: null as GainNode | null, context: null as AudioContext | null, asked: false, level: 0 });
  useEffect(() => {
    const s = state.current;
    const early = window.setTimeout(() => air(), 1200);
    const timer = window.setInterval(() => {
      if (s.gain || s.asked || !made) return;
      sound.custom((context, out) => {
        if (s.gain) return;
        s.asked = true;
        const [left, right] = air();
        const buffer = context.createBuffer(2, left.length, RATE);
        buffer.copyToChannel(left as Float32Array<ArrayBuffer>, 0);
        buffer.copyToChannel(right as Float32Array<ArrayBuffer>, 1);
        const source = context.createBufferSource();
        source.buffer = buffer;
        source.loop = true;
        const filter = context.createBiquadFilter();
        filter.type = "bandpass";
        filter.frequency.value = 700;
        filter.Q.value = 0.35;
        const gain = context.createGain();
        gain.gain.value = 0;
        source.connect(filter);
        filter.connect(gain);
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
    s.gain.gain.setTargetAtTime(level, s.context.currentTime, 0.4);
  };
}

let noise: AudioBuffer | null = null;
function grain(context: AudioContext) {
  if (noise && noise.sampleRate === context.sampleRate) return noise;
  noise = context.createBuffer(1, Math.floor(context.sampleRate * 1.5), context.sampleRate);
  const data = noise.getChannelData(0);
  for (let i = 0; i < data.length; i++) data[i] = Math.random() * 2 - 1;
  return noise;
}

// A flock of paper wings taking off: `level` 0 to 1, `pan` -1 to 1, over about `spread` seconds.
export function flutter(level: number, pan: number, spread = 1.4) {
  sound.custom((context, out, at) => {
    const p = context.createStereoPanner();
    p.pan.value = Math.max(-1, Math.min(1, pan));
    p.connect(out);
    // The sheet lifting: a soft breath of low noise.
    const breath = context.createBufferSource();
    breath.buffer = grain(context);
    const low = context.createBiquadFilter();
    low.type = "lowpass";
    low.frequency.value = 520;
    const swell = context.createGain();
    swell.gain.setValueAtTime(0, at);
    swell.gain.linearRampToValueAtTime(0.32 * level, at + 0.12);
    swell.gain.exponentialRampToValueAtTime(0.0001, at + 0.6);
    breath.connect(low);
    low.connect(swell);
    swell.connect(p);
    breath.start(at, Math.random());
    breath.stop(at + 0.7);
    // The wings: dry flaps of filtered noise, dense at first, thinning out.
    const flaps = 22;
    for (let k = 0; k < flaps; k++) {
      const t = at + 0.03 + spread * (k / flaps) ** 1.6 + Math.random() * 0.03;
      const src = context.createBufferSource();
      src.buffer = grain(context);
      const band = context.createBiquadFilter();
      band.type = "bandpass";
      band.frequency.value = 900 + Math.random() * 1900;
      band.Q.value = 0.9;
      const env = context.createGain();
      const loud = 0.42 * level * (1 - (k / flaps) * 0.75) * (0.6 + Math.random() * 0.4);
      env.gain.setValueAtTime(0, t);
      env.gain.linearRampToValueAtTime(loud, t + 0.006);
      env.gain.exponentialRampToValueAtTime(0.0001, t + 0.035 + Math.random() * 0.04);
      src.connect(band);
      band.connect(env);
      env.connect(p);
      src.start(t, Math.random());
      src.stop(t + 0.1);
    }
    window.setTimeout(() => p.disconnect(), (spread + 2) * 1000);
  });
}
