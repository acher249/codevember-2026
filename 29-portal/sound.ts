import { sound } from "../shared/engine/sound";

// Every sound a portal makes, all but two synthesised: a deep whoomp as it is called up, a whoosh as it is thrown, a sub
// drop and splat as it lands, a chord when the two link, the recorded cinematic whoosh as you walk through, its collapse,
// and the recorded hum while it is open; and footsteps on stone. Everything goes through a big concrete hall's reverb.
// (The other sets and the pickers that chose between them are shelved in notes/codevember/shelved/29-portal/.)

type Ctx = { c: AudioContext; out: AudioNode; wet: AudioNode; at: number };

// ---- The hall's reverb, made once ----------------------------------------------------------------------------------

const halls = new WeakMap<BaseAudioContext, { send: GainNode }>();
function hall(c: AudioContext, master: AudioNode) {
  let h = halls.get(c);
  if (!h) {
    const seconds = 3.2;
    const buffer = c.createBuffer(2, c.sampleRate * seconds, c.sampleRate);
    for (let ch = 0; ch < 2; ch++) {
      const data = buffer.getChannelData(ch);
      for (let i = 0; i < data.length; i++) {
        const t = i / c.sampleRate;
        data[i] = (Math.random() * 2 - 1) * Math.exp(-t * 2.1) * (t < 0.012 ? t / 0.012 : 1);
      }
    }
    const convolver = c.createConvolver();
    convolver.buffer = buffer;
    const send = c.createGain();
    send.gain.value = 0.5;
    const tone = c.createBiquadFilter();
    tone.type = "lowpass";
    tone.frequency.value = 5200;
    send.connect(convolver).connect(tone).connect(master);
    h = { send };
    halls.set(c, h);
  }
  return h;
}

const noises = new WeakMap<BaseAudioContext, AudioBuffer>();
function noise(c: BaseAudioContext) {
  let b = noises.get(c);
  if (!b) {
    b = c.createBuffer(1, c.sampleRate * 2, c.sampleRate);
    const d = b.getChannelData(0);
    for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
    noises.set(c, b);
  }
  return b;
}

// ---- Two recordings (ElevenLabs, made by the owner; licensed to this site only) ------------------------------------
// Fetched and decoded once, in warmSound(), never on a click. The open-source copy has no audio, and until they are
// decoded the synthesised Whoomp versions play in their place.

const RECORDED = { whoosh: "/assets/29-portal/sfx/cinematic-whoosh.mp3", hum: "/assets/29-portal/sfx/portal-hum.mp3" };
const recorded: { whoosh: AudioBuffer | null; hum: AudioBuffer | null } = { whoosh: null, hum: null };
let recordingsAsked = false;

// The hum made into a seamless loop: its last 0.6 s faded (equal power) into its first, and that tail cut off, so the
// end runs on into the start with no click and no dip.
function seamless(b: AudioBuffer) {
  const fade = Math.floor(b.sampleRate * 0.6);
  const length = b.length - fade;
  const out = new AudioBuffer({ numberOfChannels: b.numberOfChannels, length, sampleRate: b.sampleRate });
  for (let ch = 0; ch < b.numberOfChannels; ch++) {
    const from = b.getChannelData(ch);
    const to = out.getChannelData(ch);
    to.set(from.subarray(0, length));
    for (let i = 0; i < fade; i++) {
      const k = (i / fade) * (Math.PI / 2);
      to[i] = from[i] * Math.sin(k) + from[length + i] * Math.cos(k);
    }
  }
  return out;
}

function loadRecordings() {
  if (recordingsAsked) return;
  recordingsAsked = true;
  const Offline = window.OfflineAudioContext;
  if (!Offline) return;
  const load = (url: string) =>
    fetch(url)
      .then((answer) => (answer.ok ? answer.arrayBuffer() : null))
      .then((data) => (data ? new Offline(1, 1, 48000).decodeAudioData(data) : null))
      .catch(() => null);
  void load(RECORDED.whoosh).then((b) => (recorded.whoosh = b));
  void load(RECORDED.hum).then((b) => (recorded.hum = b ? seamless(b) : null));
}

// ---- Building blocks -----------------------------------------------------------------------------------------------

function play(make: (x: Ctx) => void, pan = 0, wet = 0.35) {
  sound.custom((c, master, at) => {
    const panner = c.createStereoPanner();
    panner.pan.value = Math.max(-1, Math.min(1, pan));
    panner.connect(master);
    const send = c.createGain();
    send.gain.value = wet;
    panner.connect(send).connect(hall(c, master).send);
    make({ c, out: panner, wet: send, at });
  });
}

function env(c: AudioContext, at: number, attack: number, hold: number, release: number, peak: number) {
  const g = c.createGain();
  g.gain.setValueAtTime(0.0001, at);
  g.gain.exponentialRampToValueAtTime(Math.max(peak, 0.0002), at + attack);
  g.gain.setValueAtTime(Math.max(peak, 0.0002), at + attack + hold);
  g.gain.exponentialRampToValueAtTime(0.0001, at + attack + hold + release);
  return g;
}

// A tone gliding from one pitch to another (exponentially) over `glide` seconds.
function tone(x: Ctx, o: { type?: OscillatorType; from: number; to?: number; glide?: number; attack?: number; hold?: number; release: number; gain: number; delay?: number; lp?: number }) {
  const { c } = x;
  const at = x.at + (o.delay ?? 0);
  const osc = c.createOscillator();
  osc.type = o.type ?? "sine";
  osc.frequency.setValueAtTime(o.from, at);
  if (o.to) osc.frequency.exponentialRampToValueAtTime(o.to, at + (o.glide ?? (o.attack ?? 0.005) + (o.hold ?? 0) + o.release));
  const g = env(c, at, o.attack ?? 0.005, o.hold ?? 0, o.release, o.gain);
  let node: AudioNode = osc;
  if (o.lp) {
    const f = c.createBiquadFilter();
    f.type = "lowpass";
    f.frequency.value = o.lp;
    node = node.connect(f);
  }
  node.connect(g).connect(x.out);
  osc.start(at);
  osc.stop(at + (o.attack ?? 0.005) + (o.hold ?? 0) + o.release + 0.05);
  return osc;
}

// Filtered noise, its filter swept from one frequency to another.
function hiss(x: Ctx, o: { type?: BiquadFilterType; from: number; to?: number; q?: number; attack?: number; hold?: number; release: number; gain: number; delay?: number }) {
  const { c } = x;
  const at = x.at + (o.delay ?? 0);
  const src = c.createBufferSource();
  src.buffer = noise(c);
  src.loop = true;
  const f = c.createBiquadFilter();
  f.type = o.type ?? "bandpass";
  f.Q.value = o.q ?? 0.8;
  const length = (o.attack ?? 0.005) + (o.hold ?? 0) + o.release;
  f.frequency.setValueAtTime(o.from, at);
  if (o.to) f.frequency.exponentialRampToValueAtTime(o.to, at + length);
  const g = env(c, at, o.attack ?? 0.005, o.hold ?? 0, o.release, o.gain);
  src.connect(f).connect(g).connect(x.out);
  src.start(at, Math.random());
  src.stop(at + length + 0.05);
}

// ---- Whoomp: deep sub drops and air -------------------------------------------------------------------------------

type Hum = { type: OscillatorType; f: number; detune: number; lp: number; wobble: number; gain: number; rush: number };

type Voice = {
  summon: (x: Ctx) => void;
  land: (x: Ctx, hard: number) => void;
  link: (x: Ctx) => void;
  through: (x: Ctx) => void;
  close: (x: Ctx) => void;
  fizzle: (x: Ctx) => void;
  hum: Hum;
};
const WHOOMP: Voice = {
  summon: (x) => {
    tone(x, { from: 48, to: 110, glide: 0.45, attack: 0.25, release: 0.4, gain: 0.55 });
    hiss(x, { type: "bandpass", from: 300, to: 2400, q: 0.7, attack: 0.3, release: 0.35, gain: 0.25 });
    tone(x, { type: "triangle", from: 220, to: 440, attack: 0.3, release: 0.3, gain: 0.06 });
  },
  land: (x, hard) => {
    tone(x, { from: 150, to: 34, glide: 0.35, attack: 0.004, release: 0.6, gain: 0.95 * hard });
    tone(x, { type: "triangle", from: 90, to: 45, attack: 0.004, release: 0.25, gain: 0.35 * hard });
    hiss(x, { type: "lowpass", from: 2600, to: 140, q: 0.6, attack: 0.003, release: 0.5, gain: 0.5 * hard });
    hiss(x, { type: "bandpass", from: 900, to: 300, q: 0.6, attack: 0.05, release: 0.9, gain: 0.12, delay: 0.05 });
  },
  link: (x) => {
    [110, 165, 220, 330].forEach((f, i) => tone(x, { type: "sine", from: f, attack: 0.4, hold: 0.3, release: 1.6, gain: 0.12 / (1 + i * 0.3), delay: i * 0.06 }));
    tone(x, { from: 40, to: 80, attack: 0.3, release: 0.8, gain: 0.4 });
  },
  through: (x) => {
    hiss(x, { type: "bandpass", from: 220, to: 3200, q: 0.9, attack: 0.18, release: 0.5, gain: 0.5 });
    tone(x, { from: 140, to: 40, attack: 0.01, release: 0.7, gain: 0.7 });
  },
  close: (x) => {
    tone(x, { from: 40, to: 160, glide: 0.3, attack: 0.25, release: 0.12, gain: 0.6 });
    hiss(x, { type: "bandpass", from: 2400, to: 200, q: 0.8, attack: 0.28, release: 0.1, gain: 0.3 });
  },
  fizzle: (x) => {
    tone(x, { from: 90, to: 60, attack: 0.004, release: 0.18, gain: 0.5 });
    tone(x, { from: 80, to: 50, attack: 0.004, release: 0.2, gain: 0.4, delay: 0.14 });
  },
  hum: { type: "sine", f: 55, detune: 1.5, lp: 380, wobble: 0.3, gain: 0.22, rush: 1 }
};

// The recorded hum's level; the oscillators are silent while it plays. Without it, Whoomp's hum.
const RECORDED_HUM = 0.5;
const HUSH: Hum = { ...WHOOMP.hum, gain: 0, rush: 0.8 };
function humNow() {
  return recorded.hum ? { h: HUSH, level: RECORDED_HUM } : { h: WHOOMP.hum, level: 0 };
}

// Walking through: the cinematic whoosh (mastered far hotter than the synth, hence its low level), a little higher or
// lower each time, cut where its tail goes silent and faded over its last fifth. Without it, Whoomp's rush.
function through(x: Ctx) {
  const b = recorded.whoosh;
  if (!b) return WHOOMP.through(x);
  const seconds = 3.45;
  const level = 0.35;
  const src = x.c.createBufferSource();
  src.buffer = b;
  src.playbackRate.value = 0.96 + Math.random() * 0.08;
  const g = x.c.createGain();
  g.gain.setValueAtTime(level, x.at);
  g.gain.setValueAtTime(level, x.at + seconds * 0.8);
  g.gain.linearRampToValueAtTime(0, x.at + seconds);
  src.connect(g).connect(x.out);
  src.start(x.at);
  src.stop(x.at + seconds + 0.02);
}

export const portalSound = {
  summon: (pan = 0) => play((x) => WHOOMP.summon(x), pan, 0.3),
  land: (pan = 0, hard = 1) => play((x) => WHOOMP.land(x, hard), pan, 0.45),
  link: () => play((x) => WHOOMP.link(x), 0, 0.5),
  through: () => play((x) => through(x), 0, 0.4),
  close: (pan = 0) => play((x) => WHOOMP.close(x), pan, 0.35),
  fizzle: () => play((x) => WHOOMP.fizzle(x), 0, 0.2),
  // Thrown: a whoosh that falls in pitch as it flies off, longer the further it goes.
  throw: (pan = 0, far = 4) =>
    play(
      (x) => {
        const time = 0.15 + Math.min(far, 14) * 0.02;
        hiss(x, { type: "bandpass", from: 2600, to: 380, q: 1.4, attack: 0.02, release: time, gain: 0.35 });
        tone(x, { type: "triangle", from: 110 * 6, to: 110 * 2, attack: 0.01, release: time, gain: 0.05 });
      },
      pan,
      0.3
    ),
  // Peeled off a wall: a sucking pop, then it comes away.
  peel: (pan = 0) =>
    play(
      (x) => {
        hiss(x, { type: "bandpass", from: 300, to: 1800, q: 2.5, attack: 0.08, release: 0.05, gain: 0.3 });
        tone(x, { from: 180, to: 520, glide: 0.08, attack: 0.002, release: 0.09, gain: 0.45, delay: 0.12 });
        WHOOMP.summon({ ...x, at: x.at + 0.12 });
      },
      pan,
      0.3
    ),
  // Stretched bigger or squeezed smaller: a rubbery wub, pitched by the size it is going to.
  resize: (size: number, pan = 0) =>
    play(
      (x) => {
        const f = 220 / Math.sqrt(size);
        tone(x, { type: "triangle", from: f * 0.85, to: f, glide: 0.12, attack: 0.01, release: 0.14, gain: 0.12 });
        hiss(x, { type: "bandpass", from: f * 4, to: f * 6, q: 4, attack: 0.01, release: 0.1, gain: 0.08 });
      },
      pan,
      0.2
    )
};

// ---- A portal's own sound while it is open: a hum, louder close, and a rush of air as it moves -----------------------

type Loop = { update: (near: number, speed: number, pan: number, carried: boolean) => void; retune: () => void };
const loops: Loop[] = [];

export function makeLoop(): Loop {
  let nodes: null | {
    c: AudioContext;
    a: OscillatorNode;
    b: OscillatorNode;
    lfo: OscillatorNode;
    lfoDepth: GainNode;
    lp: BiquadFilterNode;
    humGain: GainNode;
    rush: BiquadFilterNode;
    rushGain: GainNode;
    pan: StereoPannerNode;
    sample: AudioBufferSourceNode | null;
    sampleLp: BiquadFilterNode;
    sampleGain: GainNode;
  } = null;
  const build = () =>
    sound.custom((c, master) => {
      if (nodes) return;
      const pan = c.createStereoPanner();
      pan.connect(master);
      const send = c.createGain();
      send.gain.value = 0.25;
      pan.connect(send).connect(hall(c, master).send);
      const a = c.createOscillator();
      const b = c.createOscillator();
      const lp = c.createBiquadFilter();
      lp.type = "lowpass";
      const humGain = c.createGain();
      humGain.gain.value = 0;
      a.connect(lp);
      b.connect(lp);
      lp.connect(humGain).connect(pan);
      const lfo = c.createOscillator();
      const lfoDepth = c.createGain();
      lfo.connect(lfoDepth);
      lfoDepth.connect(a.frequency);
      lfoDepth.connect(b.frequency);
      const src = c.createBufferSource();
      src.buffer = noise(c);
      src.loop = true;
      const rush = c.createBiquadFilter();
      rush.type = "bandpass";
      rush.Q.value = 0.7;
      const rushGain = c.createGain();
      rushGain.gain.value = 0;
      src.connect(rush).connect(rushGain).connect(pan);
      const sampleLp = c.createBiquadFilter();
      sampleLp.type = "lowpass";
      sampleLp.frequency.value = 2500;
      const sampleGain = c.createGain();
      sampleGain.gain.value = 0;
      sampleLp.connect(sampleGain).connect(pan);
      a.start();
      b.start();
      lfo.start();
      src.start();
      nodes = { c, a, b, lfo, lfoDepth, lp, humGain, rush, rushGain, pan, sample: null, sampleLp, sampleGain };
      loop.retune();
    });
  const loop: Loop = {
    retune: () => {
      if (!nodes) return;
      const { h } = humNow();
      const t = nodes.c.currentTime;
      nodes.a.type = h.type;
      nodes.b.type = h.type;
      nodes.a.frequency.setTargetAtTime(h.f, t, 0.05);
      nodes.b.frequency.setTargetAtTime(h.f + h.detune, t, 0.05);
      nodes.lp.frequency.setTargetAtTime(h.lp, t, 0.05);
      nodes.lfo.frequency.setTargetAtTime(2 + h.wobble * 3, t, 0.05);
      nodes.lfoDepth.gain.setTargetAtTime(h.f * 0.02 * h.wobble, t, 0.05);
    },
    update: (near, speed, pan, carried) => {
      if (!nodes) {
        if (near > 0.001) build();
        return;
      }
      const { h, level } = humNow();
      const t = nodes.c.currentTime;
      // The recording starts once, when first wanted, somewhere random in it, so a pair never hums in phase.
      if (level && !nodes.sample && recorded.hum) {
        const src = nodes.c.createBufferSource();
        src.buffer = recorded.hum;
        src.loop = true;
        src.connect(nodes.sampleLp);
        src.start(0, Math.random() * recorded.hum.duration);
        nodes.sample = src;
      }
      const loud = near * (carried ? 1 : 0.6) * (1 + Math.min(speed, 3) * 0.25);
      nodes.sampleGain.gain.setTargetAtTime(loud * level, t, 0.08);
      nodes.sample?.playbackRate.setTargetAtTime(1 + Math.min(speed, 6) * 0.025, t, 0.08);
      nodes.sampleLp.frequency.setTargetAtTime(2500 * (1 + Math.min(speed, 6) * 0.5), t, 0.08);
      nodes.humGain.gain.setTargetAtTime(loud * h.gain, t, 0.08);
      nodes.rushGain.gain.setTargetAtTime(near * h.rush * Math.min(speed * speed * 0.03, 0.4), t, 0.05);
      nodes.rush.frequency.setTargetAtTime(300 + Math.min(speed, 8) * 380, t, 0.05);
      nodes.lp.frequency.setTargetAtTime(h.lp * (1 + Math.min(speed, 6) * 0.4), t, 0.08);
      nodes.pan.pan.setTargetAtTime(Math.max(-0.9, Math.min(0.9, pan)), t, 0.05);
    }
  };
  loops.push(loop);
  return loop;
}

// The reverb, the noise and every portal's hum built (silent) as soon as audio wakes, between frames, so the first summon
// or throw doesn't build them on the spot. True once done.
let warmed = false;
export function warmSound() {
  loadRecordings();
  if (warmed) return true;
  sound.custom((c, master) => {
    hall(c, master);
    noise(c);
    warmed = true;
  });
  if (warmed) for (const loop of loops) loop.update(0.0011, 0, 0, false);
  return warmed;
}

// ---- Footsteps on stone: a soft shoe's heel, then the ball of the foot a beat later ----------------------------------

const vary = (amount: number) => 1 + (Math.random() * 2 - 1) * amount;
const ball = () => 0.065 + Math.random() * 0.03;
const WET = 0.16;
// `side` is -1 for the left foot and 1 for the right: the left a touch lower. Every step varies a little.
function footfall(x: Ctx, g: number, side: number) {
  const v = vary(0.12) * (1 + side * 0.03);
  hiss(x, { type: "lowpass", from: 1300 * v, to: 220, q: 0.9, attack: 0.002, release: 0.06, gain: 0.75 * g });
  tone(x, { from: 120 * v, to: 70, attack: 0.002, release: 0.05, gain: 0.3 * g });
  hiss(x, { type: "bandpass", from: 1700 * vary(0.15), q: 1.2, attack: 0.003, release: 0.045, gain: 0.25 * g, delay: ball() });
}

// Footsteps, left and right in turn, a little to each side.
let foot = 1;
export function step(gain = 1) {
  foot = -foot;
  play((x) => footfall(x, gain * vary(0.1), foot), foot * 0.06 + (Math.random() - 0.5) * 0.04, WET);
}

// Landing from a fall: both feet a beat apart on the same surface, and the body's weight under them.
export function land(gain = 1) {
  play(
    (x) => {
      footfall(x, gain * 1.1, -1);
      footfall({ ...x, at: x.at + 0.018 + Math.random() * 0.012 }, gain, 1);
      hiss(x, { type: "lowpass", from: 500, to: 90, q: 0.7, attack: 0.003, release: 0.18, gain: 0.6 * gain });
      tone(x, { from: 90, to: 45, attack: 0.002, release: 0.14, gain: 0.35 * gain });
    },
    0,
    WET + 0.08
  );
}
