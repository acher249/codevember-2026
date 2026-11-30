// The Codevember prompt list, and which days have been built. Safe to import from server components.
// To add a day: build it in its own NN-word/ directory, add it to registry.ts, add its blurb to LIVE here, and a poster at public/posters/NN-word.jpg.

export type CodevemberDay = {
  day: number;
  word: string;
  live: boolean;
  blurb?: string;
};

const WORDS = [
  "Fold",
  "Shatter",
  "Melt",
  "Tangle",
  "Moss",
  "Orrery",
  "Hollow",
  "Tesseract",
  "Membrane",
  "Caustic",
  "Rust",
  "Feather",
  "Labyrinth",
  "Tension",
  "Mirage",
  "Spore",
  "Kelp",
  "Pendulum",
  "Erosion",
  "Cocoon",
  "Bolt",
  "Echo",
  "Magma",
  "Nest",
  "Veil",
  "Anamorph",
  "Burrow",
  "Hive",
  "Portal",
  "Dissolve"
];

const LIVE: Record<number, string> = {
  1: "A strip of countryside printed on a paper map, with a river running through it and a flock on the loose. Fold it by its creases, or watch it become a dome, a dart or a box.",
  2: "The sky is a pane of glass. Throw a stone at it and it comes down in pieces, cloud by cloud, onto a frozen lake where deer scatter. There is a night behind it, and gravity runs both ways.",
  3: "Liquid metal swelling and dripping off a ring into a mirror, ray-traced to the pixel. Pull a drop away, throw it, and splash the surface.",
  4: "A snarl of lacquered cord hanging in a shaft of light. Pull a loose end and the whole knot answers.",
  5: "A ledge high on a cliff, over a forest full of birds, deep in old moss. Get close to it, carry a stone, or send one over the edge.",
  6: "A clockwork solar system in brass, with every tooth of every gear doing its job. Turn the crank, pull it apart, drag the Sun and let the pieces chase it, or turn the whole machine into a constellation.",
  7: "A giant peach afloat at sunrise, with sharks circling below. Slice it open, then grab the stone and pull it out by its dripping strands.",
  8: "A cube from the fourth dimension, turning itself inside out.",
  9: "A smooth clay skin over simple shapes, with another skin under it, for ever. Swipe and it peels away in curls that float off.",
  10: "Coloured glass in low sun, its light bent into bright colours on the table.",
  11: "A rusted fence post, scanned from the real thing.",
  12: "A pair of bird's wings built from the bone out, every feather on the bone it grows from.",
  13: "A labyrinth without end that never stops rebuilding itself.",
  14: "An orb web beaded with dew, in four weathers. Pluck a thread and the spider comes running.",
  15: "A little desert whose sand turns to water under your hand, and grows into an oasis.",
  16: "A forest floor at night where spores you let go grow into a glowing, spreading bloom.",
  17: "A kelp forest under a moving surface, with sardines that come by to look at you. Stir the water, pull the kelp about, and move the sun.",
  18: "A can of paint swinging on a rope over a canvas in a daylit studio. Toss it and it draws; spin the bucket or the canvas, and keep the painting.",
  19: "A clay sculpture hanging in a shaft of light. Drag across it to erode it cell by cell, the finest parts first, and wave away the dust; or grow it back out.",
  20: "A chrysalis hanging under a branch in a dewy garden. Tap it and watch a butterfly split the case, climb out, fill and dry its wings, walk the branch and fly away; the next one's chrysalis grows.",
  21: "A plasma globe floating in a dark room it lights itself. Touch the glass and the lightning finds your fingertip; turn on IRL Hands and touch it with your real fingers through the camera.",
  22: "The AI bubble, floating in a hall of mirrors. Throw a GPU at it and watch it pop, the burst echoing out through every reflection in a storm of graphics cards and memory.",
  23: "A microwave pocket, fresh out of the microwave, with magma for a filling. Bite the end and it pours out over the paper plate, scorching it and setting the crumbs alight; then add some pizza rolls and bite those too.",
  24: "Three chicks shivering in a snowy nest, and a smart thermostat screwed to the tree. Turn it up and the snow melts, the leaves come out and the chicks thaw, cheer and put on sunglasses. Leave it alone and it goes Away.",
  25: "Three veiled statues, close, in glass or marble before a world gone to soft light. Change their stone and the light behind them; switch on Glitch and they mosh between stones.",
  26: "A chalk drawing of a swimming pool on a Brooklyn sidewalk. Walk round it, then tap it: the view sweeps to the one spot it was drawn for and it becomes real. Or pick a lava crack, a reef, a crystal cave, a pit or a subway.",
  27: "A granite cliff at the edge of a forest. Walk up and dig in with a pick, light the dark with torches, lean ladders on ledges and tunnel on into caverns that never end: a glowworm grotto, a dinosaur's tomb, crystal pools, an abandoned camp. Keep what you find, and photograph it.",
  28: "A frame of capped honey in the late afternoon sun, bees crawling all over it. Drag the hot knife across the comb to cut the wax caps off, and the honey runs down the face, beads on the bar and drips into the tray.",
  29: "Rooms of old stone, brick and ivy to throw portals round. Call up a living blob of jelly, throw it at a wall, its twin at another, and walk through: out the other side, keeping your speed.",
  30: "The month's own calendar, on the last day. Set it alight and all of November burns away, leaving a thank-you in the embers; or bring it down in cubes, or turn it to dust."
};

const CODEVEMBER_YEAR = 2026;

export const days: CodevemberDay[] = WORDS.map((word, index) => ({
  day: index + 1,
  word,
  live: index + 1 in LIVE,
  blurb: LIVE[index + 1]
}));

export const daySlug = (day: Pick<CodevemberDay, "day" | "word">) =>
  `${String(day.day).padStart(2, "0")}-${day.word.toLowerCase()}`;

export const dayHref = (day: Pick<CodevemberDay, "day" | "word">) => `/${daySlug(day)}/`;

export const dayFromSlug = (slug: string) => days.find((day) => daySlug(day) === slug);

export const dayFromPath = (pathname: string) => {
  const slug = pathname.replace(/^\//, "").replace(/\/$/, "");
  return slug ? dayFromSlug(slug) : undefined;
};

// The prompt for the viewer's local date, or undefined outside November of the challenge year.
export const promptDayFor = (date: Date) =>
  date.getFullYear() === CODEVEMBER_YEAR && date.getMonth() === 10 ? date.getDate() : undefined;
