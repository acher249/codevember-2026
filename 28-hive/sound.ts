import { useEffect, useRef } from "react";
import { sound } from "../shared/engine/sound";

// The hive's sounds, made on the engine's context. The swarm's hum: many wingbeats a little apart in pitch, each
// wavering, mixed into a seamless loop once, then played under everything, louder the more bees are in the air. The
// knife going through the cappings: a soft waxy crackle while it cuts. A drop of honey landing: a low, thick plop.

// Made once, off the moment of the first press (a few tens of milliseconds of maths), while the page loads.
const RATE = 44100;
let made: Float32Array[] | null = null;
function swarm() {
  if (made) return made;
  const seconds = 4;
  const length = seconds * RATE;
  const mono = new Float32Array(length);
  for (let v = 0; v < 10; v++) {
    // Whole cycles of every wobble in the loop's length, so it repeats without a seam.
    const base = Math.round((190 + Math.random() * 80) * seconds) / seconds;
    const vib = Math.round((0.5 + Math.random() * 2) * seconds) / seconds;
    const swell = Math.round((0.25 + Math.random() * 0.75) * seconds) / seconds;
    const p0 = Math.random() * 6;
    const level = 0.025 + Math.random() * 0.025;
    let phase = Math.random();
    for (let i = 0; i < length; i++) {
      const t = i / RATE;
      phase += (base + Math.sin(t * vib * Math.PI * 2 + p0) * 3) / RATE;
      // A buzzy wave: a few harmonics falling off, the second strong, as wings sound.
      const x = phase * Math.PI * 2;
      const s1 = Math.sin(x);
      const c1 = Math.cos(x);
      const s2 = 2 * s1 * c1;
      const c2 = c1 * c1 - s1 * s1;
      const s3 = s2 * c1 + c2 * s1;
      const wave = s1 + 0.7 * s2 + 0.35 * s3;
      mono[i] += wave * (0.6 + 0.4 * Math.sin(t * swell * Math.PI * 2 + p0 * 2)) * level;
    }
  }
  // The right a few milliseconds behind the left, for width.
  const right = new Float32Array(length);
  const lag = Math.floor(RATE * 0.011);
  for (let i = 0; i < length; i++) right[i] = mono[(i + length - lag) % length];
  made = [mono, right];
  return made;
}

// The hum, its level set each frame (0 to 1).
export function useSwarm() {
  const state = useRef({ gain: null as GainNode | null, context: null as AudioContext | null, asked: false, level: 0 });
  useEffect(() => {
    const s = state.current;
    const early = window.setTimeout(() => swarm(), 1200);
    const timer = window.setInterval(() => {
      if (s.gain || s.asked || !made) return;
      sound.custom((context, out) => {
        if (s.gain) return;
        s.asked = true;
        const [left, right] = swarm();
        const buffer = context.createBuffer(2, left.length, RATE);
        buffer.copyToChannel(left as Float32Array<ArrayBuffer>, 0);
        buffer.copyToChannel(right as Float32Array<ArrayBuffer>, 1);
        const source = context.createBufferSource();
        source.buffer = buffer;
        source.loop = true;
        // A gentle low-pass: wings, not a synthesiser.
        const filter = context.createBiquadFilter();
        filter.type = "lowpass";
        filter.frequency.value = 1600;
        filter.Q.value = 0.4;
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
    s.gain.gain.setTargetAtTime(level, s.context.currentTime, 0.3);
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

// A short crackle of wax giving under the blade: a few tiny ticks of filtered noise.
export function crackle(level: number, pan: number) {
  sound.custom((context, out, at) => {
    const p = context.createStereoPanner();
    p.pan.value = Math.max(-1, Math.min(1, pan));
    p.connect(out);
    for (let k = 0; k < 3; k++) {
      const t = at + k * (0.012 + Math.random() * 0.03);
      const src = context.createBufferSource();
      src.buffer = grain(context);
      const band = context.createBiquadFilter();
      band.type = "bandpass";
      band.frequency.value = 1800 + Math.random() * 3000;
      band.Q.value = 1.2;
      const env = context.createGain();
      env.gain.setValueAtTime(0, t);
      env.gain.linearRampToValueAtTime(0.25 * level, t + 0.002);
      env.gain.exponentialRampToValueAtTime(0.0001, t + 0.03 + Math.random() * 0.03);
      src.connect(band);
      band.connect(env);
      env.connect(p);
      src.start(t, Math.random());
      src.stop(t + 0.08);
    }
    window.setTimeout(() => p.disconnect(), 1000);
  });
}

// A drop landing in the pool: a soft, low plop.
export function plop(level: number, pan: number) {
  sound.custom((context, out, at) => {
    const p = context.createStereoPanner();
    p.pan.value = Math.max(-1, Math.min(1, pan));
    p.connect(out);
    const osc = context.createOscillator();
    osc.type = "sine";
    osc.frequency.setValueAtTime(260 + Math.random() * 60, at);
    osc.frequency.exponentialRampToValueAtTime(90, at + 0.12);
    const env = context.createGain();
    env.gain.setValueAtTime(0, at);
    env.gain.linearRampToValueAtTime(0.22 * level, at + 0.006);
    env.gain.exponentialRampToValueAtTime(0.0001, at + 0.16);
    osc.connect(env);
    env.connect(p);
    osc.start(at);
    osc.stop(at + 0.2);
    window.setTimeout(() => p.disconnect(), 1000);
  });
}
