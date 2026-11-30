import { useEffect, useRef } from "react";
import { sound } from "../../shared/engine/sound";

// The fire's sounds, made on the engine's context. Under everything, the fire itself: a soft low roar and a faint hiss,
// noise through two filters, louder the more is burning. Over it the crackle, tiny pops of filtered noise thrown at a rate
// that rises with the fire, and now and then a sharper snap. A fire taking hold: a rush of air rising in pitch.

let noise: AudioBuffer | null = null;
function grain(context: AudioContext) {
  if (noise && noise.sampleRate === context.sampleRate) return noise;
  // Two channels apart, so the roar is wide; white, so its loop has no seam to hear.
  noise = context.createBuffer(2, Math.floor(context.sampleRate * 2), context.sampleRate);
  for (let c = 0; c < 2; c++) {
    const data = noise.getChannelData(c);
    for (let i = 0; i < data.length; i++) data[i] = Math.random() * 2 - 1;
  }
  return noise;
}

// The roar, its level set each frame (0 to 1); crackle with it.
export function useFire() {
  const state = useRef({ roar: null as GainNode | null, hiss: null as GainNode | null, context: null as AudioContext | null, asked: false, level: 0, pops: 0 });
  useEffect(() => {
    const s = state.current;
    const timer = window.setInterval(() => {
      if (s.roar || s.asked) return;
      sound.custom((context, out) => {
        if (s.roar) return;
        s.asked = true;
        const source = context.createBufferSource();
        source.buffer = grain(context);
        source.loop = true;
        const low = context.createBiquadFilter();
        low.type = "lowpass";
        low.frequency.value = 360;
        low.Q.value = 0.7;
        const roar = context.createGain();
        roar.gain.value = 0;
        const high = context.createBiquadFilter();
        high.type = "bandpass";
        high.frequency.value = 4200;
        high.Q.value = 0.5;
        const hiss = context.createGain();
        hiss.gain.value = 0;
        source.connect(low);
        low.connect(roar);
        roar.connect(out);
        source.connect(high);
        high.connect(hiss);
        hiss.connect(out);
        source.start();
        s.roar = roar;
        s.hiss = hiss;
        s.context = context;
      });
    }, 400);
    return () => {
      window.clearInterval(timer);
      if (s.roar && s.hiss && s.context) {
        s.roar.gain.setTargetAtTime(0, s.context.currentTime, 0.2);
        s.hiss.gain.setTargetAtTime(0, s.context.currentTime, 0.2);
      }
    };
  }, []);
  return (level: number, dt: number, pan: number) => {
    const s = state.current;
    // Pops at up to forty a second in a full blaze, a few even from embers.
    s.pops += dt * (2 + level * 38);
    while (s.pops > 1) {
      s.pops -= Math.random() * 2;
      if (Math.random() < 0.06 + level * 0.9) pop(0.25 + Math.random() * 0.75 * (0.3 + level), pan + (Math.random() - 0.5) * 0.8, Math.random() < 0.05);
    }
    if (!s.roar || !s.hiss || !s.context || Math.abs(level - s.level) < 0.01) return;
    s.level = level;
    s.roar.gain.setTargetAtTime(level * 0.9, s.context.currentTime, 0.4);
    s.hiss.gain.setTargetAtTime(level * 0.05, s.context.currentTime, 0.4);
  };
}

// One pop of the crackle, or with `snap` a louder crack with a little body under it.
function pop(level: number, pan: number, snap: boolean) {
  sound.custom((context, out, at) => {
    const p = context.createStereoPanner();
    p.pan.value = Math.max(-1, Math.min(1, pan));
    p.connect(out);
    const src = context.createBufferSource();
    src.buffer = grain(context);
    const band = context.createBiquadFilter();
    band.type = "bandpass";
    band.frequency.value = snap ? 900 + Math.random() * 600 : 1500 + Math.random() * 4500;
    band.Q.value = snap ? 0.8 : 1.5;
    const env = context.createGain();
    const length = snap ? 0.05 : 0.006 + Math.random() * 0.018;
    env.gain.setValueAtTime(0, at);
    env.gain.linearRampToValueAtTime((snap ? 0.7 : 0.35) * level, at + 0.0015);
    env.gain.exponentialRampToValueAtTime(0.0001, at + length);
    src.connect(band);
    band.connect(env);
    env.connect(p);
    src.start(at, Math.random() * 1.5);
    src.stop(at + length + 0.02);
    window.setTimeout(() => p.disconnect(), 600);
  });
}

// A fire taking hold: a rush of air rising through a band, with a soft thump at its root.
export function whoosh(pan: number) {
  sound.custom((context, out, at) => {
    const p = context.createStereoPanner();
    p.pan.value = Math.max(-1, Math.min(1, pan));
    p.connect(out);
    const src = context.createBufferSource();
    src.buffer = grain(context);
    const band = context.createBiquadFilter();
    band.type = "bandpass";
    band.Q.value = 1.1;
    band.frequency.setValueAtTime(220, at);
    band.frequency.exponentialRampToValueAtTime(1400, at + 0.45);
    band.frequency.exponentialRampToValueAtTime(600, at + 1.2);
    const env = context.createGain();
    env.gain.setValueAtTime(0, at);
    env.gain.linearRampToValueAtTime(0.75, at + 0.12);
    env.gain.exponentialRampToValueAtTime(0.0001, at + 1.3);
    src.connect(band);
    band.connect(env);
    env.connect(p);
    src.start(at, Math.random() * 0.5);
    src.stop(at + 1.4);
    const osc = context.createOscillator();
    osc.type = "sine";
    osc.frequency.setValueAtTime(90, at);
    osc.frequency.exponentialRampToValueAtTime(45, at + 0.35);
    const body = context.createGain();
    body.gain.setValueAtTime(0, at);
    body.gain.linearRampToValueAtTime(0.35, at + 0.02);
    body.gain.exponentialRampToValueAtTime(0.0001, at + 0.4);
    osc.connect(body);
    body.connect(p);
    osc.start(at);
    osc.stop(at + 0.45);
    window.setTimeout(() => p.disconnect(), 2000);
  });
}

// The thanks let go: a soft low swell under a long out-breath of air falling in pitch, a warm fifth fading, and a scatter of
// bright crackle running through it as the letters go up.
export function release(pan: number) {
  sound.custom((context, out, at) => {
    const p = context.createStereoPanner();
    p.pan.value = Math.max(-1, Math.min(1, pan));
    p.connect(out);
    const src = context.createBufferSource();
    src.buffer = grain(context);
    const band = context.createBiquadFilter();
    band.type = "bandpass";
    band.Q.value = 0.9;
    band.frequency.setValueAtTime(2600, at);
    band.frequency.exponentialRampToValueAtTime(380, at + 1.8);
    const air = context.createGain();
    air.gain.setValueAtTime(0, at);
    air.gain.linearRampToValueAtTime(0.5, at + 0.08);
    air.gain.exponentialRampToValueAtTime(0.0001, at + 2.2);
    src.connect(band);
    band.connect(air);
    air.connect(p);
    src.start(at, Math.random() * 0.5);
    src.stop(at + 2.3);
    for (const [hz, level] of [
      [98, 0.22],
      [147, 0.12],
      [196, 0.06]
    ]) {
      const osc = context.createOscillator();
      osc.type = "sine";
      osc.frequency.setValueAtTime(hz * 1.04, at);
      osc.frequency.exponentialRampToValueAtTime(hz, at + 0.3);
      const body = context.createGain();
      body.gain.setValueAtTime(0, at);
      body.gain.linearRampToValueAtTime(level, at + 0.12);
      body.gain.exponentialRampToValueAtTime(0.0001, at + 2.6);
      osc.connect(body);
      body.connect(p);
      osc.start(at);
      osc.stop(at + 2.7);
    }
    window.setTimeout(() => p.disconnect(), 3200);
  });
  for (let k = 0; k < 26; k++) {
    window.setTimeout(() => pop(0.4 + Math.random() * 0.6, pan + (Math.random() - 0.5), Math.random() < 0.12), 40 + Math.random() * Math.random() * 1600);
  }
}
