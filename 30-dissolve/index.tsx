import type { DayDefinition } from "../shared/engine/types";

// Takes on Dissolve, each its own way of taking the calendar apart, picked with ?v= in the address (development only).
// Loaded by a pattern rather than by name, so a version still being built never stops the others compiling.
const VERSIONS = ["dust", "ember", "ink", "cubes", "petals", "base"];

export async function loadVersion(): Promise<{ default: DayDefinition }> {
  const asked = typeof window === "undefined" ? null : new URLSearchParams(window.location.search).get("v");
  const version = asked && VERSIONS.includes(asked) ? asked : "base";
  return (await import(`./${version}/index.tsx`)) as { default: DayDefinition };
}

// What is under the last day, for its page and the open-source README. The day itself is the hub's calendar taken apart from
// inside (codevember-hub/spaces/finale.tsx loads the version picked, ./finale.ts).
export const about = {
  notes: "The last day is the Codevember calendar itself, the one every day was opened from, and it comes apart from inside. Burn it to embers (the default), bring it down day by day in glossy cubes, or turn it to dust; each ends in a thank-you.",
  hint: "Pick Ember, Cubes or Dust at the top right. Ember: click anywhere on the month to set it alight, and move over the embers. Cubes: click any day and the rest follow it down; sweep the pointer through the cubes. Dust: hover a day, drag to turn the month, click a day to turn it all to dust. Each comes back on its own after the thank-you.",
  overview: [
    {
      title: "The calendar itself",
      points: [
        "Day 30 opens the hub's own 3D calendar, the one every day is reached from, and takes it apart from inside: each version hooks the calendar's tiles and frame rather than drawing a copy.",
        "A menu at the top right picks Ember, Cubes or Dust. All three are loaded, built and warmed behind the loader and kept, so switching hands the calendar from one to the next with nothing left to compile; only the one picked draws or listens."
      ]
    },
    {
      title: "Cubes",
      points: [
        "Every tile is carved into glossy rounded cubes that keep its poster's colours, each a small rigid body of its own with gravity, spin and a corner-first bounce on the floor.",
        "Resting cubes raise a height field the next ones land on, so they heap; click one day and the breaking spreads from it tile by tile, and the heap then lifts into a thank-you."
      ]
    },
    {
      title: "Dust and Ember",
      points: [
        "Dust: over 160,000 grains in one compute pass a frame, freed as a noise front eats each surface, carried on curl-noise wind and stirred by the pointer.",
        "Ember: fires grow from where the calendar is lit, their fronts made ragged by fixed fractal noise; every surface toasts, chars, glows white hot at the line and is cut away, shedding sparks, ash and smoke."
      ]
    }
  ]
};
