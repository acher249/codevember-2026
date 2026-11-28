# Day 28: Hive

<img src="../videos/28-hive.gif" alt="Hive" width="384">

[Try it live](https://adamwebsite.com/codevember/28-hive/)

A frame of capped honey in the late sun, bees crawling all over it. Drag the hot knife across the comb and watch the honey pour.

## How to play

Drag across the comb to cut the wax caps off with the hot knife; the honey runs out and pours into the tray. Drag anywhere else to look around, scroll to come closer.

Run it locally with `npm run dev` from the repo root, then open <http://localhost:3000/28-hive/>.

## Technical overview

### The comb

- Thousands of cells in one instanced draw (walls, rim, wax cap, honey), each placed and coloured from per-cell data.
- Cutting only writes a small texture of each cell's state, cap on or cut, how full, that every cell's shader reads.
- The low sun sits behind the frame, so wax and honey glow through; every honey surface shares one hand-made shade.

### Honey

- A thin-film grid on the CPU, from the comb's top to the tray: thicker honey runs faster and leaves a glossy coat.
- Honey wells from each cut cell, creeps over the bottom bar and beads on its edge until a bead is heavy enough to fall.
- The same film carries on through the air, so it is one honey all the way down into a pool that spreads in the tray.

### Bees and sound

- Hundreds of bees in two draws, bodies and wings; their legs walk in the shader from each bee's gait.
- They crawl in starts and stops, keep apart, feed at opened cells, and scatter or take off when the knife comes near.
- The hum is many wavering wingbeats mixed once into a loop, louder as more fly; wax crackles and honey plops are made too.

Everyone whose work Codevember builds on is listed in [CREDITS.md](../CREDITS.md).
