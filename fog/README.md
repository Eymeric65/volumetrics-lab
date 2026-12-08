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
- **What stirs it** (`Hero.splats`): the body's path (radius and clearing grow with speed, so a run
  or a dash cuts a trail) and five points along the stick, swept since the last frame and weighted
  by how deep they are in the fog. The wave attack adds an outward ring after the projection, so
  it pushes the fog away instead of swirling.
- **Erase or wind** (F): by default the body and the stick wipe the fog away where they pass
  (`carve`). In the wind mode they only move the air, and the fog thins wherever the air is faster
  than 3.5 m/s (`windCalm`; rate `windThin` × the excess², per second), so the holes follow the
  air and spread where it goes. `?fog=wind` starts in it.
- **Sheets** (`fog.wgsl`): one 48 m plane, 193² vertices, drawn 16 times (instances), snapped to
  the hero. Each vertex is lifted to its sheet's height times the fog density over the ground. The
  alpha is one noise pattern the sim carries along its flow, the same for every sheet, softened
  where a sheet meets the ground or a prop (the opaque pass's depth, read in the fog pass). Past
  the sim's 16 m it blends into still fog. 16, 4 or 1 sheets: the opacity per sheet keeps the
  same total thickness.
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
| F | fog erased by the stick and the body, or thinned by fast wind |
| G | sim area 16 × 16 m or 32 × 32 m (`?sim=32` starts with it) |
| H / Esc | hide the HUD, free the mouse |

The first click captures the mouse (as in Godot); dragging with a button held also turns the camera.
