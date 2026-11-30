"use client";

import { useEffect, useState, type ComponentType } from "react";
import { FIRST, loadFinale, PICKS } from "@/30-dissolve/finale";
import { finaleReady, setFinaleWarm } from "../hub/state";
import type { CalendarBuilt } from "./calendar";

// Day 30, Dissolve, inside the calendar: the versions on the menu (their own code under days/30-dissolve), given the
// calendar as built to take apart. All of them are loaded, built and warmed behind the loader, the one picked first and
// then the others one at a time, and kept: switching only hands the calendar from one to the next, with nothing left to
// load or compile. Only the `active` one touches the calendar, listens to the pointer, sounds or draws; the others wait,
// built, drawing nothing. Each says `onWarm` once its pipelines are all made; the loader stays up until every one has.
// A version picked with ?v= that is not on the menu loads alone, as before.
export type FinaleVersion = ComponentType<{ built: CalendarBuilt; active: boolean; onWarm: () => void }>;

// However long warming takes, the loader goes after this.
const GIVE_UP = 25000;

export function FinaleSlot({ built, version }: { built: CalendarBuilt; version: string }) {
  const picked = version || FIRST;
  const [order] = useState(() => (PICKS.some((pick) => pick.id === picked) ? [picked, ...PICKS.map((pick) => pick.id).filter((id) => id !== picked)] : [picked]));
  const [loaded, setLoaded] = useState<Record<string, FinaleVersion>>({});
  const [warmed, setWarmed] = useState<string[]>([]);

  useEffect(() => {
    let cancelled = false;
    order.forEach((id) => void loadFinale(id).then((Component) => !cancelled && setLoaded((all) => ({ ...all, [id]: Component }))));
    const late = window.setTimeout(() => setFinaleWarm(true), GIVE_UP);
    return () => {
      cancelled = true;
      window.clearTimeout(late);
      setFinaleWarm(false);
    };
  }, [order]);

  // One more mounted each time the last has warmed (and whichever is picked, at once), so their warm-ups never pile up.
  const mounted = order.filter((id, i) => loaded[id] && (i <= warmed.length || id === picked));
  useEffect(() => {
    if (order.length === 1 || order.every((id) => warmed.includes(id))) setFinaleWarm(true);
  }, [order, warmed]);

  // After the active version's own setup (a child's effects run first), so the HUD shows its buttons and hint.
  const shown = mounted.includes(picked);
  useEffect(() => {
    if (shown) finaleReady();
  }, [picked, shown]);

  return (
    <>
      {mounted.map((id) => {
        const Version = loaded[id];
        return <Version key={id} built={built} active={id === picked} onWarm={() => setWarmed((all) => (all.includes(id) ? all : [...all, id]))} />;
      })}
    </>
  );
}
