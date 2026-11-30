import { useEffect, useRef } from "react";
import { sound } from "../../shared/engine/sound";

// The sand's sounds, made on the engine's context. The hiss of it pouring off: a seamless loop of fine grains (a soft
// noise bed with thousands of tiny ticks in it), louder the more of the calendar is crumbling. A piece breaking: a short
// dry crumble. The message settling: a gentle chime, three soft bells a beat apart.

const RATE = 44100;
let made: Float32Array[] | null = null;
function sand() {
  if (made) return made;
  const length = 3 * RATE;
  const channels = [new Float32Array(length), new Float32Array(length)];
  for (const out of channels) {
    for (let i = 0; i < length; i++) out[i] = (Math.random() * 2 - 1) * 0.05;
    // The grains: tiny bursts of noise, most faint, a few louder, laid round the loop so it has no seam.
    for (let g = 0; g < 9000; g++) {
      const at = Math.floor(Math.random() * length);
      const span = Math.floor(RATE * (0.0008 + Math.random() * 0.004));
      const level = Math.random() ** 3 * 0.5;
      for (let k = 0; k < span; k++) out[(at + k) % length] += (Math.random() * 2 - 1) * level * Math.exp(-k / (span * 0.3));
    }
  }
  made = channels;
  return made;
}

// The hiss, its level set each frame (0 to 1).
export function useHiss() {
  const state = useRef({ gain: null as GainNode | null, context: null as AudioContext | null, asked: false, level: 0 });
  useEffect(() => {
    const s = state.current;
    const early = window.setTimeout(() => sand(), 1000);
    const timer = window.setInterval(() => {
      if (s.gain || s.asked || !made) return;
      sound.custom((context, out) => {
        if (s.gain) return;
        s.asked = true;
        // The crumbles' noise made now too, rather than on the first press.
        grain(context);
        const [left, right] = sand();
        const buffer = context.createBuffer(2, left.length, RATE);
        buffer.copyToChannel(left as Float32Array<ArrayBuffer>, 0);
        buffer.copyToChannel(right as Float32Array<ArrayBuffer>, 1);
        const source = context.createBufferSource();
        source.buffer = buffer;
        source.loop = true;
        // Sand, not static: the lows and the harsh top taken off.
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

let noise: AudioBuffer | null = null;
function grain(context: AudioContext) {
  if (noise && noise.sampleRate === context.sampleRate) return noise;
  noise = context.createBuffer(1, Math.floor(context.sampleRate * 1.5), context.sampleRate);
  const data = noise.getChannelData(0);
  for (let i = 0; i < data.length; i++) data[i] = Math.random() * 2 - 1;
  return noise;
}

// A piece giving way: a dry crumble, a handful of ticks low to high over a fifth of a second.
export function crumbleSound(level: number, pan: number) {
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
      env.gain.linearRampToValueAtTime(0.4 * level * (0.4 + Math.random() * 0.6), t + 0.002);
      env.gain.exponentialRampToValueAtTime(0.0001, t + 0.02 + Math.random() * 0.05);
      src.connect(band);
      band.connect(env);
      env.connect(p);
      src.start(t, Math.random());
      src.stop(t + 0.1);
    }
    window.setTimeout(() => p.disconnect(), 1200);
  });
}

// The message formed: three soft bells rising a beat apart, each a few slightly stretched partials dying away.
export function chime() {
  sound.custom((context, out, at) => {
    const bus = context.createGain();
    bus.gain.value = 0.16;
    bus.connect(out);
    [659.25, 987.77, 1318.5].forEach((f, n) => {
      const t = at + n * 0.22;
      [1, 2.01, 3.03, 4.2].forEach((ratio, k) => {
        const osc = context.createOscillator();
        osc.type = "sine";
        osc.frequency.value = f * ratio;
        const env = context.createGain();
        env.gain.setValueAtTime(0, t);
        env.gain.linearRampToValueAtTime(0.5 / (k + 1) ** 1.4, t + 0.008);
        env.gain.exponentialRampToValueAtTime(0.0001, t + 3.2 / (k + 1));
        osc.connect(env);
        env.connect(bus);
        osc.start(t);
        osc.stop(t + 3.4);
      });
    });
    window.setTimeout(() => bus.disconnect(), 5000);
  });
}

// The message blown apart: a soft breath of air falling away, with a scatter of fine grains in it.
export function burstSound(pan: number) {
  sound.custom((context, out, at) => {
    const p = context.createStereoPanner();
    p.pan.value = Math.max(-1, Math.min(1, pan * 0.6));
    p.connect(out);
    const src = context.createBufferSource();
    src.buffer = grain(context);
    const band = context.createBiquadFilter();
    band.type = "bandpass";
    band.Q.value = 0.8;
    band.frequency.setValueAtTime(2400, at);
    band.frequency.exponentialRampToValueAtTime(500, at + 1.3);
    const env = context.createGain();
    env.gain.setValueAtTime(0, at);
    env.gain.linearRampToValueAtTime(0.22, at + 0.06);
    env.gain.exponentialRampToValueAtTime(0.0001, at + 1.4);
    src.connect(band);
    band.connect(env);
    env.connect(p);
    src.start(at, Math.random() * 0.1);
    src.stop(at + 1.45);
    window.setTimeout(() => p.disconnect(), 2000);
  });
  crumbleSound(0.35, pan);
}
