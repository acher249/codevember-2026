"use client";

import { useEffect, useRef, useSyncExternalStore, type PointerEvent as ReactPointerEvent, type ReactNode } from "react";

// Portal on a touch screen: a thumb stick low on the left to walk, drag anywhere else to look, tap to throw the portal in
// hand at the middle of the view, and round buttons low on the right for everything the keys do. Everything here is for a
// coarse pointer only; the scene (index.tsx) fills in `touchActions` and keeps `touchState` up to date.

export const TOUCH_QUERY = "(pointer: coarse)";
export const isTouch = () => typeof window !== "undefined" && window.matchMedia(TOUCH_QUERY).matches;

// How far the stick is pushed: x to the right, y forward, each -1 to 1, nothing inside the dead middle.
export const stick = { x: 0, y: 0 };
// What the buttons ask of the scene.
export const touchActions = {
  summon: () => {},
  fire: () => {},
  drop: () => {},
  peel: () => {},
  shut: () => {},
  resize: (_factor: number) => {},
  jump: (_down: boolean) => {}
};

// What the buttons offer: whether a portal is in hand, and whether one on a wall is looked at.
export const touchState = {
  value: { held: false, aimed: false },
  listeners: new Set<() => void>(),
  set(held: boolean, aimed: boolean) {
    if (held === this.value.held && aimed === this.value.aimed) return;
    this.value = { held, aimed };
    for (const l of this.listeners) l();
  }
};
const useTouchState = () =>
  useSyncExternalStore(
    (l) => {
      touchState.listeners.add(l);
      return () => touchState.listeners.delete(l);
    },
    () => touchState.value,
    () => touchState.value
  );

// The stick's travel (px from the middle to full push) and the dead middle (a share of it).
const TRAVEL = 42;
const DEAD = 0.18;

// The low edge for the controls: over the month's ruler and the music credit, and higher while the follow toast sits
// along the bottom. On a phone on its side there is little height, so the buttons go in one row of three over two.
const CSS = `
.cv-hud { --portal-low: calc(max(10px, env(safe-area-inset-bottom)) + 84px); }
.cv-hud:has(.cv-follow) { --portal-low: calc(max(10px, env(safe-area-inset-bottom)) + 148px); }
.portal-stick, .portal-pad { display: none; }
@media ${TOUCH_QUERY} {
  .cv-hud:has(.portal-stick) .cv-title { display: none; }
  .cv-canvas, .cv-canvas canvas { -webkit-touch-callout: none; -webkit-user-select: none; user-select: none; touch-action: none; }
  .portal-stick { display: block; position: fixed; left: max(18px, env(safe-area-inset-left)); bottom: var(--portal-low); z-index: 30; width: 124px; height: 124px; border-radius: 50%; pointer-events: auto; border: 1px solid rgba(255,255,255,0.18); background: radial-gradient(circle, rgba(14,14,18,0.18), rgba(14,14,18,0.42)); -webkit-backdrop-filter: blur(8px); backdrop-filter: blur(8px); touch-action: none; user-select: none; -webkit-user-select: none; transition: bottom 0.3s ease; }
  .portal-stick::before { content: ""; position: absolute; inset: -22px; border-radius: 50%; }
  .portal-stick::after { content: ""; position: absolute; inset: 10px; border-radius: 50%; border: 1px dashed rgba(255,255,255,0.12); pointer-events: none; }
  .portal-stick-knob { position: absolute; left: 50%; top: 50%; width: 54px; height: 54px; margin: -27px 0 0 -27px; border-radius: 50%; background: rgba(236,236,242,0.82); box-shadow: 0 4px 16px rgba(0,0,0,0.45); pointer-events: none; transition: transform 0.18s cubic-bezier(0.3, 1.4, 0.5, 1); }
  .portal-stick.on .portal-stick-knob { transition: none; background: #fff; }
  .portal-stick small, .portal-pad small { position: absolute; left: 0; right: 0; top: calc(100% + 6px); text-align: center; font-size: 11px; letter-spacing: 0.08em; text-transform: uppercase; color: rgba(236,236,242,0.7); text-shadow: 0 1px 6px rgba(0,0,0,0.8); pointer-events: none; transition: opacity 0.4s ease; }
  .portal-stick.used small { opacity: 0; }
  .portal-pad { position: fixed; right: max(16px, env(safe-area-inset-right)); bottom: var(--portal-low); z-index: 30; display: grid; grid-template-columns: repeat(2, 60px); gap: 10px; pointer-events: none; transition: bottom 0.3s ease; }
  .portal-pad button { position: relative; display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 2px; width: 60px; height: 60px; padding: 0; border-radius: 50%; border: 1px solid rgba(255,255,255,0.18); background: rgba(14,14,18,0.55); -webkit-backdrop-filter: blur(14px); backdrop-filter: blur(14px); color: #eeeef4; font: inherit; font-size: 11px; letter-spacing: 0.03em; pointer-events: auto; touch-action: none; user-select: none; -webkit-user-select: none; -webkit-tap-highlight-color: transparent; transition: opacity 0.2s ease; }
  .portal-pad button:active { transform: scale(0.93); background: rgba(50,50,62,0.75); }
  .portal-pad button.main { border-color: rgba(255,200,140,0.55); }
  .portal-pad button b { font-size: 22px; font-weight: 400; line-height: 1; }
  .portal-pad button[hidden] { display: flex; visibility: hidden; opacity: 0; pointer-events: none; }
}
@media ${TOUCH_QUERY} and (orientation: landscape) and (max-height: 520px) {
  .cv-hud { --portal-low: calc(max(10px, env(safe-area-inset-bottom)) + 62px); }
  .portal-stick { width: 110px; height: 110px; }
  .portal-pad { grid-template-columns: repeat(3, 56px); gap: 8px; }
  .portal-pad button { width: 56px; height: 56px; }
}
`;

// The thumb stick: press it and push the way to walk; let go and it springs back.
function Stick() {
  const root = useRef<HTMLDivElement>(null);
  const knob = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = root.current;
    if (!el) return;
    let id = -1;
    const set = (x: number, y: number) => {
      const r = el.getBoundingClientRect();
      let dx = x - (r.left + r.width / 2);
      let dy = y - (r.top + r.height / 2);
      const d = Math.hypot(dx, dy);
      if (d > TRAVEL) {
        dx *= TRAVEL / d;
        dy *= TRAVEL / d;
      }
      if (knob.current) knob.current.style.transform = `translate(${dx}px, ${dy}px)`;
      // Each axis with its own dead middle, so a push straight ahead walks straight, rescaled to reach 1 at full push.
      const axis = (v: number) => {
        const a = Math.abs(v) / TRAVEL;
        return a < DEAD ? 0 : Math.sign(v) * Math.min(1, (a - DEAD) / (1 - DEAD));
      };
      stick.x = axis(dx);
      stick.y = -axis(dy);
    };
    const release = () => {
      id = -1;
      stick.x = stick.y = 0;
      el.classList.remove("on");
      if (knob.current) knob.current.style.transform = "";
    };
    const down = (event: PointerEvent) => {
      event.preventDefault();
      event.stopPropagation();
      if (id !== -1) return;
      id = event.pointerId;
      el.setPointerCapture(id);
      el.classList.add("on", "used");
      set(event.clientX, event.clientY);
    };
    const move = (event: PointerEvent) => {
      if (event.pointerId === id) set(event.clientX, event.clientY);
    };
    const up = (event: PointerEvent) => {
      if (event.pointerId === id) release();
    };
    el.addEventListener("pointerdown", down);
    el.addEventListener("pointermove", move);
    el.addEventListener("pointerup", up);
    el.addEventListener("pointercancel", up);
    el.addEventListener("lostpointercapture", up);
    window.addEventListener("blur", release);
    return () => {
      release();
      el.removeEventListener("pointerdown", down);
      el.removeEventListener("pointermove", move);
      el.removeEventListener("pointerup", up);
      el.removeEventListener("pointercancel", up);
      el.removeEventListener("lostpointercapture", up);
      window.removeEventListener("blur", release);
    };
  }, []);
  return (
    <div ref={root} className="portal-stick" onContextMenu={(event) => event.preventDefault()}>
      <div ref={knob} className="portal-stick-knob" />
      <small>Walk</small>
    </div>
  );
}

// A round button that acts on press (not on release, which lags a beat on a phone). `repeat` keeps acting while held.
function Pad({
  label,
  onPress,
  onRelease,
  repeat,
  hidden,
  main,
  children
}: {
  label: string;
  onPress: () => void;
  onRelease?: () => void;
  repeat?: boolean;
  hidden?: boolean;
  main?: boolean;
  children?: ReactNode;
}) {
  const timer = useRef(0);
  const stop = () => {
    window.clearInterval(timer.current);
    timer.current = 0;
    onRelease?.();
  };
  useEffect(() => () => window.clearInterval(timer.current), []);
  const down = (event: ReactPointerEvent<HTMLButtonElement>) => {
    event.preventDefault();
    event.currentTarget.setPointerCapture(event.pointerId);
    onPress();
    if (repeat) timer.current = window.setInterval(onPress, 90);
  };
  return (
    <button
      type="button"
      className={main ? "main" : undefined}
      hidden={hidden}
      aria-label={label}
      onPointerDown={down}
      onPointerUp={stop}
      onPointerCancel={stop}
      onLostPointerCapture={stop}
      onContextMenu={(event) => event.preventDefault()}
    >
      {children}
      <span>{label}</span>
    </button>
  );
}

// The buttons: the portal button calls one up, or throws the one in hand; Let go and the sizes while one is in hand;
// Peel, Shut and the sizes while one on a wall is looked at; Jump always.
function Buttons() {
  const { held, aimed } = useTouchState();
  const sized = held || aimed;
  return (
    <div className="portal-pad">
      <Pad label="Smaller" hidden={!sized} repeat onPress={() => touchActions.resize(1 / 1.06)}>
        <b>−</b>
      </Pad>
      <Pad label="Bigger" hidden={!sized} repeat onPress={() => touchActions.resize(1.06)}>
        <b>+</b>
      </Pad>
      {held ? <Pad label="Let go" onPress={() => touchActions.drop()} /> : <Pad label="Peel" hidden={!aimed} onPress={() => touchActions.peel()} />}
      <Pad label="Shut" hidden={!aimed || held} onPress={() => touchActions.shut()} />
      <Pad label={held ? "Throw" : "Portal"} main onPress={() => (held ? touchActions.fire() : touchActions.summon())} />
      <Pad label="Jump" onPress={() => touchActions.jump(true)} onRelease={() => touchActions.jump(false)} />
    </div>
  );
}

export function TouchControls() {
  return (
    <>
      <style>{CSS}</style>
      <Stick />
      <Buttons />
    </>
  );
}
