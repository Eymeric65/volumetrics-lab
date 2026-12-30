# Ground fog (scene 3, web)

The Godot `ground-fog` game ported to raw WebGPU: no engine, no dependencies, no build. A night
clearing in a forest, a third-person hero with a stick, and ground fog that is not a volume: 16
flat sheets stacked over the wavy floor, displaced by a tiny 2D fluid sim (`fluid.wgsl`, compute)
that follows the hero.

```
python3 -m http.server                  # at the repo root, then open http://localhost:8000/fog/
node tests/run.mjs fog out.png          # checks, headless (SwiftShader: the sim runs for real)
```

- **Sim** (`sim.js`, `fluid.wgsl`): 128² cells of 12.5 cm (16 × 16 m; G: 256², 32 × 32 m), scrolled by whole cells to
  stay on the hero. Per frame: curl, advect (semi-Lagrangian) and stir, divergence, 20 Jacobi
  iterations, project (Stam 2003, Harris GPU Gems ch. 38). The fog density refills toward 1, the
  velocity is damped. One entry point per stage; each reads sampled textures and writes another.
- **Obstacles**: the trunks and stones near the hero (up to 64, nearest first) are solid cells in
  the sim (GPU Gems ch. 38, "Arbitrary Boundaries"). A first pass writes each cell's distance to
  the nearest one; inside, the air is still and the fog full; the divergence sees them as still
  walls, the pressure doesn't push through them, and the velocity beside them loses its part going
  in (free slip). So a dash or a slash past a stone sends the fog around it. O turns them off.
- **What stirs it** (`Hero.splats`): the body's path (its radius grows with speed) and five points
  along the stick, swept since the last frame and weighted by how deep they are in the fog. The
  wave attack adds an outward ring after the projection, so it pushes the air away instead of
  swirling.
- **What clears it**: nothing touches the fog directly; the body and the stick only move the air,
  and the fog thins wherever the air is faster than 3.5 m/s (`windCalm`; rate `windThin` × the
  excess², per second), so a run, a dash or a swing tears holes that follow the air and spread
  where it goes. The fog refills toward 1 at `refill` per second.
- **Sheets** (`fog.wgsl`): one 48 m plane, 193² vertices, drawn 16 times (instances), snapped to
  the hero. Each vertex is lifted to its sheet's height times the fog density over the ground. The
  alpha is one noise pattern the sim carries along its flow, the same for every sheet, softened
  where a sheet meets the ground or a prop (the opaque pass's depth, read in the fog pass). Past
  the sim's 16 m it blends into still fog. Where the pattern is low the fog is only a thin patch
  the ground shows through (`PATCH_LOW`), as in the forest of the Ocarina of Time remake, and all
  the sheets together are 0.42 opaque (`thickness`). 16, 4 or 1 sheets: the opacity per sheet
  keeps the same total thickness.
- **Wireframe**: WebGPU has no line polygon mode, so every mesh also has a line-list index buffer
  (its triangles' edges) and a line-list pipeline.

| Key | |
|---|---|
| WASD / Shift / Space | move, run, jump |
| Q or Ctrl | dash |
| LMB / RMB | slash (a low sweep) / wave attack (slam: an outward ring) |
| 1 2 3 | tiny (0.6 m), medium (1.3 m), long (2.4 m) stick |
| T / L / K | the sim texture on the ground (obstacles in black), sheets 16 → 4 → 1, wireframe |
| O | obstacles in the sim on / off |
| G | sim area 16 × 16 m or 32 × 32 m (`?sim=32` starts with it) |
| H / Esc | hide the HUD, free the mouse |

The first click captures the mouse (as in Godot); dragging with a button held also turns the camera.

## Shots for the video

`?shot=<name>` plays one of `shots.js`'s scripted takes: no HUD, no header, the hero driven by the
take's inputs (heading, speed, dash, slash, wave attack, stick, camera) instead of the keyboard, in
steps of one 23.976 fps frame (1001/24000 s) whatever the display does, so a take is the same frame
for frame on every run. The page waits for `window.__shot.step()` (one frame, drawn offscreen at
`?w` × `?h`, 3840 × 2160 by default; resolves when the GPU is done) and `read()` gives its pixels;
`&play` plays it live on the canvas instead.

```
CHROME=/path/to/chrome node tests/record.mjs final ~/Movies/final.mov   # ProRes 422 HQ, 4K, 23.976 fps, on the real GPU
node tests/record.mjs final --frames 48 --hash                          # a hash per frame: two runs give the same
node tests/record.mjs v1 look.mov --size 960x540 --query "refill=0.05"  # a quick look, with a switch changed
```

The takes are 20 s and calm: the hero carries the long stick, walks at 2 to 3 m/s, stops, swings
once and stands a few seconds while the fog answers; `shots.js` writes such a walk as `legs`
(until, heading, m/s). Three cameras: one that doesn't move, high over the clearing, three
quarters down (`nothing`, `v1`, `fails`, `final`, `simview`, in the 32 m sim so that its border
stays out of the picture, except `simview`); one that follows the hero slowly, behind and above
(`still`, `final-side`); and one that turns slowly and comes down from well over the fog to a
man's height over it, the whole clearing in the picture (`sheets-2` `-4` `-8` `-16`: one move, four
sheet counts, in a fog 1.2 m deep so that the sheets are far enough apart to be told: few sheets
are flat panes with clear air between them, many are a mist). No take uses the wave attack. `still` and
`nothing` give the fog a drift of 0.3 m/s: the demo's own fog stands still until it is stirred. `fails` has a cut at 10 s: the fog starts again for its
second half.

What a take turns off also works by hand, with or without a shot:

| Query | |
|---|---|
| `sheets=2` (4, 8, 16) | that many sheets, the same total thickness |
| `stir=0` | the sim gets no splats: the hero moves, the fog doesn't react |
| `refill=0` | the density (and the pattern) isn't pushed back toward still fog (`sim.js`: 0.2 per second) |
| `damping=1` | the air isn't slowed (0.8 of the velocity kept per second) |
| `vorticity=0` | no confinement: the swirls the advection smears out aren't kept up (6) |
| `simview=1`, `stick=long`, `sim=32` | T, the stick, and the 32 m sim (G), from the start |
| `drift=0.3` | the sheets slide their pattern along at that many m/s, the top ones now ahead, now behind (0: the pattern only moves where the sim carries it) |
| `depth=1.2` | the fog's depth in metres (0.45: ankle high) |
| `thickness=0.7` | the opacity of all the sheets together (0.42) |

The first version of the sim in the video is `refill=0&damping=1&vorticity=0`.

