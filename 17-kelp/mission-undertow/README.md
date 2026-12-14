# Mission: Undertow

Swim through a moonlit kelp forest, watch two surface contacts cross your sonar and descend along a living cliff toward the lights of Echo 02.

## Run the dive

Use Node.js and npm from the [Codevember repository root](../../README.md).

```sh
npm ci
npm run dev
```

Open [Mission: Undertow](http://localhost:3000/17-kelp/mission-undertow/) in a WebGPU-capable browser. You can also enter from the title on the [original Kelp page](http://localhost:3000/17-kelp/). The visor powers up five seconds after loading. Click or press a movement key if the browser blocks audio.

| Control | Action |
| --- | --- |
| W A S D | Swim forward, left, backward or right |
| E / Q | Ascend / descend |
| Drag or arrow keys | Look around |
| Touch | Hold the left half to swim and drag to look |
| N or sun and moon icons | Toggle day and night |

Follow the amber diamond. Coral icons on sonar mark the boats overhead. Reach the Echo 02 airlock and stay within 1.55 metres for 1.8 seconds to restore power. The station lights come back on, the wheel turns and the airlock swings open. The ending includes a button to share the live dive. Reload to replay.

## How it works

- [Dive](Dive.tsx) loads the scene and [Mission](Mission.tsx) controls the camera, input, mask and radio cues. The mission mounts its own [Stage](../../shared/engine/Stage.tsx) with the original [Kelp habitat](../index.tsx).
- [StreamedReef](StreamedReef.tsx) streams deterministic patches around the diver. [CliffReef](CliffReef.tsx) places plants on rock surfaces, budgets nearby geometry and switches in fine hairs. [Lab](Lab.tsx) batches station parts and animates the patrols. [Lab lighting](labLighting.ts) bakes the colour of nearby fixtures into a 3D texture shared across the hull and cabins.
- [Instruments](instruments.ts) samples the same [shelf](../shelf.ts) the diver swims over. [BoatPass](BoatPass.tsx) drives the wakes and sonar contacts with the same course data.
- The image assets live in [17-kelp](../../public/assets/17-kelp/) and [mission-undertow](../../public/assets/mission-undertow/). See [credits](../../CREDITS.md#kelp).

## Sound

The public version runs without recordings. [soundtrack.ts](soundtrack.ts) synthesizes breathing, swimming, underwater ambience and passing engines. Radio tones replace the recorded voice lines.

To add your own optional music, place a quietly mixed track in `public/assets/mission-undertow/music.mp3` and set `UNDERTOW_MUSIC_URL=/assets/mission-undertow/music.mp3` in `.env.local` before starting or building the site. It loops from the start of the dive and dips during radio cues. You can use music with the synthesized effects.

To use your own recordings locally, place these MP3s in `public/assets/mission-undertow/` and append `?audio=local` to the URL. The repository ignores those files. The rescue works with or without audio.

- Ambience and movement — `water.mp3`, `breath-swim.mp3`, `bubbles.mp3`, `distant-drone.mp3`, `fin-1.mp3`, `fin-2.mp3`, `fin-3.mp3`
- Opening and boats — `opening-signal.mp3`, `opening-briefing.mp3`, `boat-pass.mp3`, `boat-callout.mp3`, `boat-followup.mp3`
- Descent — `cliff-callout.mp3`, `cliff-descent.mp3`, `final-transmission.mp3`
