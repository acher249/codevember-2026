import { useEffect, useRef } from "react";
import { sound } from "../../shared/engine/sound";

// The water's sounds, made on the engine's context. Under the water: a deep, muffled wash, a loop of soft noise heard as if
// through the ears' own water, slowly swelling. The flood coming in: a rush that rises and closes over. A tile letting go
// of its colour: a soft bloom of air, a few small bubbles loosed and a low breath of water moving.

const RATE = 44100;
let made: Float32Array[] | null = null;
function wash() {
  if (made) return made;
  const length = 6 * RATE;
  const channels = [0, 1].map(() => {
    const data = new Float32Array(length);
    // Brown noise, the last half second folded into the first so the loop has no seam.
    let last = 0;
    for (let i = 0; i < length; i++) {
      last = (last + (Math.random() * 2 - 1) * 0.02) * 0.997;
      data[i] = last * 3;
    }
    const fold = Math.floor(RATE * 0.5);
    for (let i = 0; i < fold; i++) {
      const k = i / fold;
      data[i] = data[i] * k + data[length - fold + i] * (1 - k);
    }
    return data.subarray(0, length - fold);
  });
  made = channels.map((c) => new Float32Array(c));
  return made;
}

// The wash, its level set each frame (0 to 1).
export function useWash() {
  const state = useRef({ gain: null as GainNode | null, context: null as AudioContext | null, asked: false, level: 0 });
  useEffect(() => {
    const s = state.current;
    const early = window.setTimeout(() => wash(), 1500);
    const timer = window.setInterval(() => {
      if (s.gain || s.asked || !made) return;
      sound.custom((context, out) => {
        if (s.gain) return;
        s.asked = true;
        const [left, right] = wash();
        const buffer = context.createBuffer(2, left.length, RATE);
        buffer.copyToChannel(left as Float32Array<ArrayBuffer>, 0);
        buffer.copyToChannel(right as Float32Array<ArrayBuffer>, 1);
        const source = context.createBufferSource();
        source.buffer = buffer;
        source.loop = true;
        const filter = context.createBiquadFilter();
        filter.type = "lowpass";
        filter.frequency.value = 360;
        filter.Q.value = 0.6;
        // A slow swell, as the water moves.
        const swell = context.createGain();
        swell.gain.value = 0.8;
        const lfo = context.createOscillator();
        lfo.frequency.value = 0.09;
        const depth = context.createGain();
        depth.gain.value = 0.2;
        lfo.connect(depth);
        depth.connect(swell.gain);
        const gain = context.createGain();
        gain.gain.value = 0;
        source.connect(filter);
        filter.connect(swell);
        swell.connect(gain);
        gain.connect(out);
        source.start();
        lfo.start();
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
  noise = context.createBuffer(1, Math.floor(context.sampleRate * 4), context.sampleRate);
  const data = noise.getChannelData(0);
  for (let i = 0; i < data.length; i++) data[i] = Math.random() * 2 - 1;
  return noise;
}

// Small bubbles, each a quick upward chirp, scattered over `spread` seconds.
function bubbles(context: AudioContext, out: AudioNode, at: number, count: number, spread: number, level: number) {
  for (let k = 0; k < count; k++) {
    const t = at + Math.random() ** 1.5 * spread;
    const osc = context.createOscillator();
    osc.type = "sine";
    const f = 380 + Math.random() * 900;
    const rise = 0.03 + Math.random() * 0.06;
    osc.frequency.setValueAtTime(f, t);
    osc.frequency.exponentialRampToValueAtTime(f * (1.5 + Math.random() * 0.6), t + rise);
    const env = context.createGain();
    env.gain.setValueAtTime(0, t);
    env.gain.linearRampToValueAtTime(level * (0.4 + Math.random() * 0.6), t + 0.004);
    env.gain.exponentialRampToValueAtTime(0.0001, t + rise + 0.04);
    osc.connect(env);
    env.connect(out);
    osc.start(t);
    osc.stop(t + rise + 0.08);
  }
}

// A tile letting go: a breath of moving water and a few bubbles, muffled.
export function bloom(level: number, pan: number) {
  sound.custom((context, out, at) => {
    const p = context.createStereoPanner();
    p.pan.value = Math.max(-1, Math.min(1, pan));
    const muffle = context.createBiquadFilter();
    muffle.type = "lowpass";
    muffle.frequency.value = 1900;
    muffle.connect(p);
    p.connect(out);
    const src = context.createBufferSource();
    src.buffer = grain(context);
    const band = context.createBiquadFilter();
    band.type = "bandpass";
    band.frequency.setValueAtTime(260, at);
    band.frequency.exponentialRampToValueAtTime(520, at + 0.5);
    band.Q.value = 0.9;
    const env = context.createGain();
    env.gain.setValueAtTime(0, at);
    env.gain.linearRampToValueAtTime(0.5 * level, at + 0.25);
    env.gain.exponentialRampToValueAtTime(0.0001, at + 1.4);
    src.connect(band);
    band.connect(env);
    env.connect(muffle);
    src.start(at, Math.random() * 2);
    src.stop(at + 1.5);
    bubbles(context, muffle, at + 0.05, 4 + Math.floor(Math.random() * 5), 0.7, 0.16 * level);
    window.setTimeout(() => p.disconnect(), 2500);
  });
}

// The flood: a rush rising and closing over, with a run of bubbles as it passes the eye.
export function flood() {
  sound.custom((context, out, at) => {
    const src = context.createBufferSource();
    src.buffer = grain(context);
    const low = context.createBiquadFilter();
    low.type = "lowpass";
    low.frequency.setValueAtTime(240, at);
    low.frequency.exponentialRampToValueAtTime(1400, at + 2.4);
    low.frequency.exponentialRampToValueAtTime(300, at + 3.6);
    low.Q.value = 0.7;
    const env = context.createGain();
    env.gain.setValueAtTime(0, at);
    env.gain.linearRampToValueAtTime(0.42, at + 2.2);
    env.gain.exponentialRampToValueAtTime(0.0001, at + 5);
    src.connect(low);
    low.connect(env);
    env.connect(out);
    src.start(at);
    src.stop(at + 5.1);
    const muffle = context.createBiquadFilter();
    muffle.type = "lowpass";
    muffle.frequency.value = 1500;
    muffle.connect(out);
    bubbles(context, muffle, at + 2.1, 16, 1.4, 0.14);
    window.setTimeout(() => muffle.disconnect(), 6000);
  });
}
