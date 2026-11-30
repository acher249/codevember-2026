import type { DayDefinition } from "../../shared/engine/types";
import { BASE, CalendarLights, Space, useCalendar, useFocusOnCalendar } from "../calendar/stage";

// The calendar whole, nothing coming apart: the shared scene every version starts from.
function Scene() {
  const calendar = useCalendar("base");
  useFocusOnCalendar();
  return (
    <>
      <Space />
      <CalendarLights />
      <primitive object={calendar.group} />
    </>
  );
}

const day: DayDefinition = { ...BASE, Scene };
export default day;
