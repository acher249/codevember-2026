import { useFrame } from "@react-three/fiber";
import { useEffect, useRef } from "react";
import type { CalendarBuilt } from "../../shared/hub/spaces/calendar";
import { finaleHook } from "../../shared/hub/spaces/calendar";
import { finaleActions } from "../../shared/hub/hub/state";

// The plainest take, to try the finale's hooks with: Dissolve shrinks the tiles away one after another from the first day,
// then the title and the slab; Bring it back grows them again.
export default function Plain({ built }: { built: CalendarBuilt }) {
  const state = useRef({ going: false, t: 0 });
  useEffect(() => {
    const s = state.current;
    finaleActions.dissolve = () => {
      s.going = true;
    };
    finaleActions.again = () => {
      s.going = false;
    };
    finaleActions.dissolveLabel = "Dissolve";
    finaleActions.hint = "Hover a day · drag to turn the month · press Dissolve";
    const gone = (i: number) => Math.min(1, Math.max(0, s.t * 1.6 - i * 0.05));
    finaleHook.tile = (tile, i) => {
      const k = 1 - gone(i);
      tile.pivot.scale.multiplyScalar(Math.max(k, 1e-3));
      tile.face.visible = tile.face.visible && k > 0.01;
    };
    finaleHook.frame = (b) => {
      const k = 1 - Math.min(1, Math.max(0, s.t * 1.6 - b.tiles.length * 0.05));
      b.title.scale.multiplyScalar(Math.max(k, 1e-3));
      // The slab and its frame fade as the calendar's own arrival fades them in (set afresh each frame).
      b.place.fade.value *= k;
      for (const badge of b.badges) badge.pivot.scale.multiplyScalar(Math.max(k, 1e-3));
    };
    return () => {
      delete finaleHook.tile;
      delete finaleHook.frame;
      delete finaleActions.dissolve;
      delete finaleActions.again;
      delete finaleActions.dissolveLabel;
      delete finaleActions.hint;
    };
  }, []);
  useFrame((_, dt) => {
    const s = state.current;
    s.t = Math.max(0, s.t + (s.going ? dt : -dt * 2));
  });
  void built;
  return null;
}
