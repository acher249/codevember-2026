import type { FinaleVersion } from "../shared/hub/spaces/finale";

// Takes on Dissolve, each a way of taking the hub's own calendar apart from inside it (codevember-hub/spaces/finale.tsx),
// picked with ?v= in the address, or from the menu at the top right (codevember-hub/spaces/SpaceHud.tsx), which offers the
// three kept for people to play with. Ember when none is picked. Loaded by a pattern rather than by name, so a version still
// being built never stops the others compiling.
const VERSIONS = ["plain", "dust", "ember", "ink", "cubes", "petals", "cubedust"];
export const FIRST = "ember";
export const PICKS = [
  { id: "ember", name: "Ember" },
  { id: "cubes", name: "Cubes" },
  { id: "dust", name: "Dust" }
];

export async function loadFinale(version: string): Promise<FinaleVersion> {
  const picked = VERSIONS.includes(version) ? version : FIRST;
  return ((await import(`./${picked}/finale.tsx`)) as { default: FinaleVersion }).default;
}
