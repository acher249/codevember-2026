# Day 29: Portal

<img src="../videos/29-portal.gif" alt="Portal" width="384">

[Try it live](https://adamwebsite.com/codevember/29-portal/)

Rooms to throw portals round. Call one up, a living blob of jelly that hangs in front of you as you look round, throw it at a wall, its twin at another, and walk through.

## How to play



Run it locally with `npm run dev` from the repo root, then open <http://localhost:3000/29-portal/>.

## Technical overview

### Jelly

- Six metaballs on loose springs merge into its outline, so moving a portal pulls lobes out of it that slosh back.
- Over that, a rim of 128 masses tied by tension carries a knock round as a wave; it never quite stops moving.
- Carried, it hangs on a loose spring; thrown, it flies to the surface and splats flat, squeezed to fit the space there.

### Through

- Each linked portal in view shows its twin's side, drawn from a camera carried through, near plane bent onto the far face.
- Portals seen through the nearest one show a view of their own, two levels deep; past that, only the swirl.
- Going through turns your speed with the pair, so you can drop into a floor portal and fly out of a wall.

### Edges

- Five edges in one shader, picked by a uniform so switching compiles nothing: ember, plasma, pixels, mercury, singularity.
- Each is drawn along the metaball outline's distance field, with sparks on landing and the portals lighting the room.

### Rooms

- Four rooms of scanned stone, brick and wood, each merged into a handful of draws, with plants, pipes and grime built at load.
- Puddles trace the reflected ray to the room's walls in the floor shader, so walls, sky and lamps show in them at no extra render.

Everyone whose work Codevember builds on is listed in [CREDITS.md](../CREDITS.md).
