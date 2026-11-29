import * as THREE from "three/webgpu";

// The rooms to throw portals round. Everything solid is an axis-aligned box; every portal goes on a face of one. Each
// room brings its own light (the sun or moon through its openings), its own air, and where you start. The plants that
// have grown over them (plants.ts) are dressing only: nothing you walk into or throw a portal at.

// floor, wall and block are the room's main stone; accent its dressing (pilasters, beams, columns' bases and caps, a
// cornice); trim the thin dark or painted parts; soil the earth in a planter; water the still pool; glow a lamp's shade;
// hidden something solid that is drawn otherwise (a tree's trunk).
export type Kind = "floor" | "wall" | "block" | "accent" | "trim" | "soil" | "water" | "glow" | "hidden";
export type Box = { min: THREE.Vector3; max: THREE.Vector3; kind: Kind };
// An opening the sun or moon comes in through: a rectangle in the plane `axis = at`, spanning `u` and `v` on the other two
// axes (in x, y, z order).
export type Opening = { axis: 0 | 1 | 2; at: number; u: [number, number]; v: [number, number] };
// A bed of earth for things to grow in (its top, in x and z), and where a tree stands.
export type Bed = { x: [number, number]; z: [number, number]; y: number };

export type RoomName = "hall" | "gallery" | "night" | "court";
export type Room = {
  name: RoomName;
  label: string;
  boxes: Box[];
  // The open space inside, for a portal to stay within.
  inside: { min: THREE.Vector3; max: THREE.Vector3 };
  openings: Opening[];
  sun: { dir: THREE.Vector3; colour: string; intensity: number; soft: number };
  fill: { sky: string; ground: string; intensity: number };
  bounce: { pos: [number, number, number]; colour: string; intensity: number };
  lamps: { pos: [number, number, number]; colour: string; intensity: number }[];
  // Wall lanterns (iron and glass, drawn by room.tsx), each lighting a warm pool round it: where it hangs and which way
  // its face looks.
  sconces: { at: [number, number, number]; out: [number, number, number] }[];
  sky: { low: string; high: string; glow: number };
  shafts: { colour: string; strength: number };
  air: { tint: string; amount: number };
  // How much the air stirs the plants (a draught indoors, a breeze outside).
  wind: number;
  beds: Bed[];
  trees: { x: number; z: number; y: number; size: number; seed: number }[];
  exposure: number;
  start: { feet: [number, number, number]; yaw: number };
};

const box = (x0: number, y0: number, z0: number, x1: number, y1: number, z1: number, kind: Kind = "block"): Box => ({
  min: new THREE.Vector3(Math.min(x0, x1), Math.min(y0, y1), Math.min(z0, z1)),
  max: new THREE.Vector3(Math.max(x0, x1), Math.max(y0, y1), Math.max(z0, z1)),
  kind
});
const T = 0.6;

// A closed shell: floor, ceiling (unless open to the sky), and four walls; `east` cut by the given openings (along z,
// with their bottom and top).
function shell(x: number, z: number, h: number, east: { z: number; w: number; y0: number; y1: number }[], roof = true) {
  const list: Box[] = [box(-x - T, -T, -z - T, x + T, 0, z + T, "floor")];
  if (roof) list.push(box(-x - T, h, -z - T, x + T, h + T, z + T, "wall"));
  list.push(box(-x - T, 0, -z - T, -x, h, z + T, "wall"), box(-x, 0, -z - T, x, h, -z, "wall"), box(-x, 0, z, x, h, z + T, "wall"));
  if (!east.length) list.push(box(x, 0, -z, x + T, h, z, "wall"));
  else {
    const y0 = Math.min(...east.map((o) => o.y0));
    const y1 = Math.max(...east.map((o) => o.y1));
    list.push(box(x, 0, -z, x + T, y0, z, "wall"), box(x, y1, -z, x + T, h, z, "wall"));
    let from = -z;
    for (const o of east) {
      if (o.y0 > y0) list.push(box(x, y0, o.z - o.w / 2, x + T, o.y0, o.z + o.w / 2, "wall"));
      if (o.y1 < y1) list.push(box(x, o.y1, o.z - o.w / 2, x + T, y1, o.z + o.w / 2, "wall"));
      list.push(box(x, y0, from, x + T, y1, o.z - o.w / 2, "wall"));
      from = o.z + o.w / 2;
    }
    list.push(box(x, y0, from, x + T, y1, z, "wall"));
  }
  return list;
}
const eastOpenings = (x: number, east: { z: number; w: number; y0: number; y1: number }[]): Opening[] => east.map((o) => ({ axis: 0, at: x, u: [o.y0, o.y1], v: [o.z - o.w / 2, o.z + o.w / 2] }));

// A planter: four low kerbs round a bed of earth a little below their tops.
function planter(x0: number, z0: number, x1: number, z1: number, h: number, kind: Kind = "accent", kerb = 0.14) {
  const list = [
    box(x0, 0, z0, x1, h, z0 + kerb, kind),
    box(x0, 0, z1 - kerb, x1, h, z1, kind),
    box(x0, 0, z0 + kerb, x0 + kerb, h, z1 - kerb, kind),
    box(x1 - kerb, 0, z0 + kerb, x1, h, z1 - kerb, kind),
    box(x0 + kerb, 0, z0 + kerb, x1 - kerb, h - 0.08, z1 - kerb, "soil")
  ];
  const bed: Bed = { x: [x0 + kerb, x1 - kerb], z: [z0 + kerb, z1 - kerb], y: h - 0.08 };
  return { list, bed };
}

// A tall concrete hall in the low evening sun, four slits in its east wall, a mezzanine along the back, pilasters down
// its sides and a coffered ceiling; ivy has got in and climbs the piers between the slits, the west wall and over the
// mezzanine's edge, and ferns and grass come up through the joints in the paving.
const hall = (): Room => {
  const x = 9;
  const z = 8;
  const h = 8;
  const east = [-5.4, -1.8, 1.8, 5.4].map((s) => ({ z: s, w: 1.1, y0: 1.2, y1: 6.6 }));
  const boxes = shell(x, z, h, east);
  boxes.push(
    box(-x, 3.7, -z, x, 4.0, -4.4),
    box(-x, 4.0, -4.62, x, 5.05, -4.4),
    box(-4.35, 0, -5.1, -3.65, 3.7, -4.4),
    box(3.65, 0, -5.1, 4.35, 3.7, -4.4),
    box(2.2, 0, 0.6, 4.6, 0.9, 3.0),
    box(2.8, 0.9, 1.1, 4.0, 1.7, 2.5),
    box(-6.2, 0, 1.4, -3.6, 0.45, 4.2),
    box(-7.4, 0, -2.6, -5.6, 2.4, -0.8),
    // A strip of skirting along the walls.
    box(-x, 0, -z, -x + 0.06, 0.12, z, "trim"),
    box(-x, 0, z - 0.06, x, 0.12, z, "trim")
  );
  // Pilasters down the west wall and either side of the door behind you, standing proud of the wall by a hand.
  for (const c of [-1.6, 2.6]) boxes.push(box(-x, 0, c - 0.38, -x + 0.34, h, c + 0.38, "accent"));
  for (const c of [-4.8, 4.8]) boxes.push(box(c - 0.38, 0, z - 0.34, c + 0.38, h, z, "accent"));
  // The coffers: deep beams across the ceiling both ways, and a lip along the mezzanine's front.
  for (const c of [-0.2, 4]) boxes.push(box(-x, h - 0.7, c - 0.24, x, h, c + 0.24, "accent"));
  for (const c of [-4.5, 0, 4.5]) boxes.push(box(c - 0.24, h - 0.7, -4.4, c + 0.24, h, z, "accent"));
  boxes.push(box(-x, 3.55, -4.48, x, 3.7, -4.3, "accent"));
  // A planter along the west wall by the door, another in front of the middle pier of the slits.
  const a = planter(-x + 0.34, 4.1, -7.1, 7.6, 0.62);
  const b = planter(7.6, -1.0, x, 1.0, 0.5);
  boxes.push(...a.list, ...b.list);
  return {
    name: "hall",
    label: "Hall",
    boxes,
    inside: { min: new THREE.Vector3(-x, 0, -z), max: new THREE.Vector3(x, h, z) },
    openings: eastOpenings(x, east),
    sun: { dir: new THREE.Vector3(1, 0.5, 0.22).normalize(), colour: "#ffb46e", intensity: 7.5, soft: 3 },
    fill: { sky: "#b49c84", ground: "#8a6a50", intensity: 0.5 },
    bounce: { pos: [0, 2.8, -0.5], colour: "#ffa860", intensity: 45 },
    lamps: [],
    sconces: [],
    sky: { low: "#ffb46a", high: "#7f9cd8", glow: 3 },
    shafts: { colour: "#ffb26b", strength: 0.95 },
    air: { tint: "#b49a7c", amount: 0.07 },
    wind: 0.35,
    beds: [a.bed, b.bed],
    trees: [],
    exposure: 1.25,
    start: { feet: [0, 0, 6.5], yaw: 0 }
  };
};

// A white gallery loft in soft daylight: three tall mullioned windows, a pale oak floor and oak beams, a free-standing
// wall to hang portals on, an olive tree in a planter by the windows and plants on the plinths and hanging from the beams.
const gallery = (): Room => {
  const x = 10;
  const z = 8;
  const h = 7;
  const centres = [-4.6, 0, 4.6];
  const east = centres.map((s) => ({ z: s, w: 2.4, y0: 0.7, y1: 6.0 }));
  const boxes = shell(x, z, h, east);
  boxes.push(
    box(-2.5, 0, -1.6, 3.5, 3.4, -1.3),
    box(-2.6, 3.4, -1.66, 3.6, 3.52, -1.24, "accent"),
    box(-7.5, 0, 2.5, -6.3, 1.1, 3.7),
    box(-7.5, 0, -5.5, -6.3, 0.9, -4.3),
    box(5.8, 0, 4.0, 6.8, 1.0, 5.0),
    box(-x, 0, -z, x, 0.1, -z + 0.05, "trim"),
    box(-x, 0, -z, -x + 0.05, 0.1, z, "trim"),
    box(-x, 0, z - 0.05, x, 0.1, z, "trim")
  );
  // Each window split by a mullion and a transom, with a deep sill.
  const panes: Opening[] = [];
  for (const c of centres) {
    boxes.push(box(x, 0.7, c - 0.07, x + T, 6.0, c + 0.07, "trim"), box(x, 4.3, c - 1.2, x + T, 4.44, c + 1.2, "trim"), box(x - 0.22, 0.6, c - 1.32, x, 0.7, c + 1.32, "trim"));
    for (const [z0, z1] of [
      [c - 1.2, c - 0.07],
      [c + 0.07, c + 1.2]
    ])
      for (const [y0, y1] of [
        [0.7, 4.3],
        [4.44, 6.0]
      ])
        panes.push({ axis: 0, at: x, u: [y0, y1], v: [z0, z1] });
  }
  // Oak beams across the ceiling.
  for (let c = -7.5; c <= 7.5; c += 2.5) boxes.push(box(c - 0.13, h - 0.42, -z, c + 0.13, h, z, "accent"));
  // A long bed under the north wall, and the olive's planter by the windows.
  const a = planter(-x, -z, -3.2, -z + 0.9, 0.45, "accent");
  const b = planter(5.4, -6.2, 7.8, -3.8, 0.62, "accent");
  boxes.push(...a.list, ...b.list);
  return {
    name: "gallery",
    label: "Gallery",
    boxes,
    inside: { min: new THREE.Vector3(-x, 0, -z), max: new THREE.Vector3(x, h, z) },
    openings: panes,
    sun: { dir: new THREE.Vector3(1, 0.5, 0.6).normalize(), colour: "#fff0da", intensity: 3.8, soft: 2.5 },
    fill: { sky: "#e8ecf2", ground: "#c9b8a2", intensity: 1.15 },
    bounce: { pos: [2, 2.6, 0.5], colour: "#ffe2c0", intensity: 32 },
    lamps: [],
    sconces: [],
    sky: { low: "#fff4e4", high: "#b8d0f2", glow: 2.6 },
    shafts: { colour: "#fff0dc", strength: 0.55 },
    air: { tint: "#e4e6ea", amount: 0.06 },
    wind: 0.3,
    beds: [a.bed, b.bed],
    trees: [{ x: 6.6, z: -5.0, y: 0.54, size: 0.8, seed: 11 }],
    exposure: 1.05,
    start: { feet: [0, 0, 6], yaw: 0.15 }
  };
};

// A brick atrium at night: moonlight down through a slot in the roof, between its beams, onto polished granite; two
// arcades of brick columns on stone bases under stone lintels, a still pool in the middle, two warm lamps low on the
// walls. Ivy hangs in long tails from the slot and climbs the columns.
const night = (): Room => {
  const x = 11;
  const z = 7;
  const h = 10;
  const boxes: Box[] = [
    box(-x - T, -T, -z - T, x + T, 0, z + T, "floor"),
    box(-x - T, h, -z - T, x + T, h + T, -1.1, "wall"),
    box(-x - T, h, 1.1, x + T, h + T, z + T, "wall"),
    box(-x - T, h, -1.1, -7, h + T, 1.1, "wall"),
    box(7, h, -1.1, x + T, h + T, 1.1, "wall"),
    box(-x - T, 0, -z - T, -x, h, z + T, "wall"),
    box(x, 0, -z - T, x + T, h, z + T, "wall"),
    box(-x, 0, -z - T, x, h, -z, "wall"),
    box(-x, 0, z, x, h, z + T, "wall")
  ];
  const columns = [-6, -2, 2, 6];
  for (const cx of columns)
    for (const cz of [-3.8, 3.8]) {
      boxes.push(box(cx - 0.45, 0, cz - 0.45, cx + 0.45, h, cz + 0.45));
      // A stone base and a cap where the lintel meets it.
      boxes.push(box(cx - 0.6, 0, cz - 0.6, cx + 0.6, 0.55, cz + 0.6, "accent"), box(cx - 0.6, 6.7, cz - 0.6, cx + 0.6, 7.05, cz + 0.6, "accent"));
    }
  // The lintels along each arcade, and a stone band round the walls at the same height.
  for (const cz of [-3.8, 3.8]) boxes.push(box(-6.45, 7.05, cz - 0.42, 6.45, 7.75, cz + 0.42, "accent"));
  boxes.push(
    box(-x, 7.05, -z, -x + 0.18, 7.4, z, "accent"),
    box(x - 0.18, 7.05, -z, x, 7.4, z, "accent"),
    box(-x, 7.05, -z, x, 7.4, -z + 0.18, "accent"),
    box(-x, 7.05, z - 0.18, x, 7.4, z, "accent")
  );
  // Beams across the slot in the roof: the moonlight comes down between them.
  const beams = [-3.5, 0, 3.5];
  for (const bx of beams) boxes.push(box(bx - 0.17, h - 0.45, -1.1, bx + 0.17, h, 1.1, "accent"));
  // The pool: a stone kerb round still black water.
  boxes.push(
    box(-1.6, 0, -0.9, 1.6, 0.55, -0.72, "accent"),
    box(-1.6, 0, 0.72, 1.6, 0.55, 0.9, "accent"),
    box(-1.6, 0, -0.72, -1.42, 0.55, 0.72, "accent"),
    box(1.42, 0, -0.72, 1.6, 0.55, 0.72, "accent"),
    box(-1.42, 0, -0.72, 1.42, 0.4, 0.72, "water")
  );
  // The lamps' shades, glowing, on stone brackets.
  boxes.push(box(-x, 2.6, -4.3, -x + 0.25, 3.1, -3.7, "glow"), box(x - 0.25, 2.6, 3.7, x, 3.1, 4.3, "glow"));
  boxes.push(box(-x, 2.45, -4.4, -x + 0.32, 2.6, -3.6, "accent"), box(x - 0.32, 2.45, 3.6, x, 2.6, 4.4, "accent"));
  // Beds along the foot of the long walls, between the arcades and the walls.
  const a = planter(-9.4, -z, -4.4, -z + 0.8, 0.42);
  const b = planter(4.4, z - 0.8, 9.4, z, 0.42);
  boxes.push(...a.list, ...b.list);
  const slot: [number, number][] = [
    [-7, -3.67],
    [-3.33, -0.17],
    [0.17, 3.33],
    [3.67, 7]
  ];
  return {
    name: "night",
    label: "Night",
    boxes,
    inside: { min: new THREE.Vector3(-x, 0, -z), max: new THREE.Vector3(x, h, z) },
    openings: slot.map((u) => ({ axis: 1, at: h, u, v: [-1.1, 1.1] })),
    sun: { dir: new THREE.Vector3(0.28, 1, 0.12).normalize(), colour: "#8fb0ff", intensity: 3.6, soft: 2 },
    fill: { sky: "#26366a", ground: "#1e1712", intensity: 0.5 },
    bounce: { pos: [0, 2.6, 0], colour: "#7f9cff", intensity: 14 },
    lamps: [
      { pos: [-x + 0.6, 2.85, -4], colour: "#ffa04a", intensity: 30 },
      { pos: [x - 0.6, 2.85, 4], colour: "#ffa04a", intensity: 30 }
    ],
    // Lanterns on the aisle faces of the columns the ivy has left bare, and one at each end of the aisle.
    sconces: [
      ...(
        [
          [-2, -3.8],
          [6, -3.8],
          [-6, 3.8],
          [2, 3.8],
          [6, 3.8]
        ] as [number, number][]
      ).map(([cx, cz]) => ({ at: [cx, 2.45, cz - Math.sign(cz) * 0.456] as [number, number, number], out: [0, 0, -Math.sign(cz)] as [number, number, number] })),
      { at: [-x + 0.004, 2.6, 0], out: [1, 0, 0] },
      { at: [x - 0.004, 2.6, 0], out: [-1, 0, 0] }
    ],
    sky: { low: "#1a2448", high: "#0a1024", glow: 0.6 },
    shafts: { colour: "#9cb8ff", strength: 1.2 },
    air: { tint: "#2e3a5c", amount: 0.12 },
    wind: 0.25,
    beds: [a.bed, b.bed],
    trees: [],
    exposure: 1.35,
    start: { feet: [-8.5, 0, 4.6], yaw: -0.95 }
  };
};

// A sandstone courtyard open to a hot blue sky: a terrace along one side you can only reach by portal, under a pergola
// grown over with vine; a tree in a raised bed throwing dappled shade; a cornice round the top of the walls.
const court = (): Room => {
  const x = 12;
  const z = 9;
  const h = 7.5;
  const boxes = shell(x, z, h, [], false);
  boxes.push(box(-x, 0, -z, x, 3.6, -5.6), box(-3, 0, 1, -1, 4.2, 3), box(4, 0, -1.5, 7.5, 1.2, 1.5), box(5, 1.2, -0.8, 6.6, 2.0, 0.8), box(-9, 0, 3, -6, 0.6, 6), box(8.5, 0, 5, 10.5, 5.5, 7));
  // The terrace's coping, and the pergola over it: piers on the terrace, a beam along them, rafters back to the wall.
  boxes.push(box(-x, 3.6, -5.8, x, 3.78, -5.5, "accent"));
  for (const c of [-9, -3.5, 2, 7.5]) {
    boxes.push(box(c - 0.28, 3.6, -6.4, c + 0.28, 6.9, -5.84, "accent"));
    boxes.push(box(c - 0.1, 6.9, -z, c + 0.1, 7.15, -5.6));
  }
  boxes.push(box(-x, 6.9, -6.35, x, 7.2, -5.9, "accent"));
  // The cornice round the top of the walls.
  boxes.push(
    box(-x - T, h, -z - T, x + T, h + 0.35, -z + 0.25, "accent"),
    box(-x - T, h, z - 0.25, x + T, h + 0.35, z + T, "accent"),
    box(-x - T, h, -z, -x + 0.25, h + 0.35, z, "accent"),
    box(x - 0.25, h, -z, x + T, h + 0.35, z, "accent")
  );
  // The tree's raised bed, and its trunk (a box, so you can't walk through it).
  const bed = planter(-8.2, -4.2, -4.8, -0.8, 0.6, "accent", 0.22);
  boxes.push(...bed.list, box(-6.72, 0.52, -2.72, -6.28, 3.0, -2.28, "hidden"));
  // A low bed along the foot of the west wall, a young tree in it.
  const west = planter(-x, -5.6, -x + 1.0, 2.6, 0.4, "accent");
  boxes.push(...west.list, box(-11.68, 0.32, -1.68, -11.32, 2.6, -1.32, "hidden"));
  // A second raised bed and tree in the sun on the east side.
  const east = planter(4.6, 3.9, 7.4, 6.7, 0.55, "accent", 0.2);
  boxes.push(...east.list, box(5.78, 0.47, 5.08, 6.22, 3.0, 5.52, "hidden"));
  return {
    name: "court",
    label: "Courtyard",
    boxes,
    inside: { min: new THREE.Vector3(-x, 0, -z), max: new THREE.Vector3(x, h + 20, z) },
    openings: [],
    sun: { dir: new THREE.Vector3(-0.7, 0.85, 0.3).normalize(), colour: "#ffefd6", intensity: 7.5, soft: 1.5 },
    fill: { sky: "#b0c8ec", ground: "#d8a878", intensity: 1.25 },
    bounce: { pos: [0, 2.6, 1], colour: "#ffe4c8", intensity: 18 },
    lamps: [],
    sconces: [],
    sky: { low: "#d8ecff", high: "#3d7fe0", glow: 1.5 },
    shafts: { colour: "#ffffff", strength: 0 },
    air: { tint: "#d6e4f2", amount: 0.05 },
    wind: 1,
    beds: [bed.bed, west.bed, east.bed],
    trees: [
      { x: -6.5, z: -2.5, y: 0.52, size: 1.5, seed: 3 },
      { x: 6, z: 5.3, y: 0.47, size: 1.35, seed: 8 },
      { x: -11.5, z: -1.5, y: 0.32, size: 1.0, seed: 5 }
    ],
    exposure: 0.95,
    start: { feet: [0, 0, 7.5], yaw: 0 }
  };
};

// The court's flagstones (drawn in room.tsx's floor, grass grown in their joints by plants.ts): rows 72 cm deep along z,
// each row cut into flags of its own length, staggered by its own shift. The same hash on the GPU (sin to 43758.5453)
// keeps the two in step.
export const FLAG_ROW = 0.72;
const flagHash = (n: number, k: number) => {
  const s = Math.sin(n * k) * 43758.5453;
  return s - Math.floor(s);
};
export const flagRow = (row: number) => {
  const length = 0.65 + 0.55 * flagHash(row, 12.9898);
  return { length, shift: flagHash(row, 78.233) * length };
};
// The nearest joint to a point: across the rows (`alongX`, a joint running along x) or between two flags in its row.
export function flagJoint(x: number, z: number, alongX: boolean): [number, number] {
  if (alongX) return [x, Math.round(z / FLAG_ROW) * FLAG_ROW];
  const { length, shift } = flagRow(Math.floor(z / FLAG_ROW));
  return [Math.round((x + shift) / length) * length - shift, z];
}

export const ROOMS: Room[] = [hall(), gallery(), night(), court()];
export const room = { current: ROOMS[0] };
export const setRoom = (name: string) => {
  room.current = ROOMS.find((r) => r.name === name) ?? ROOMS[0];
};

export type Hit = { point: THREE.Vector3; normal: THREE.Vector3; distance: number; box: number };

// The first box face along a ray, by slabs.
export function raycast(origin: THREE.Vector3, direction: THREE.Vector3, far = 80): Hit | null {
  let best: Hit | null = null;
  const boxes = room.current.boxes;
  for (let i = 0; i < boxes.length; i++) {
    const b = boxes[i];
    let near = -Infinity;
    let farT = Infinity;
    let axisHit = -1;
    let sign = 0;
    for (let a = 0; a < 3; a++) {
      const o = origin.getComponent(a);
      const d = direction.getComponent(a);
      const lo = b.min.getComponent(a);
      const hi = b.max.getComponent(a);
      if (Math.abs(d) < 1e-9) {
        if (o < lo || o > hi) {
          near = Infinity;
          break;
        }
        continue;
      }
      let t0 = (lo - o) / d;
      let t1 = (hi - o) / d;
      let s = -1;
      if (t0 > t1) {
        [t0, t1] = [t1, t0];
        s = 1;
      }
      if (t0 > near) {
        near = t0;
        axisHit = a;
        sign = s;
      }
      farT = Math.min(farT, t1);
    }
    if (near > farT || near < 0 || near > far || axisHit < 0) continue;
    if (!best || near < best.distance) {
      const normal = new THREE.Vector3();
      normal.setComponent(axisHit, sign);
      best = { point: origin.clone().addScaledVector(direction, near), normal, distance: near, box: i };
    }
  }
  return best;
}

// The rectangle of a box's face that lies open to the room, for a portal to stay within.
export function faceBounds(hit: Hit) {
  const b = room.current.boxes[hit.box];
  const lo = b.min.clone().max(room.current.inside.min);
  const hi = b.max.clone().min(room.current.inside.max);
  return { lo, hi };
}
