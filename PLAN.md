# Volumetrics Lab: plan

Test scenes for a YouTube video on volumetric effects. Godot 4.6, Forward+, **Godot's volumetric
fog is off everywhere**: every volume is our own code. Minimal code, one PR per step.

Three ways to fake a volume, each in its own space:

1. **CS2 smoke**: a voxel grid fixed in world space (the map data), a flood fill with a volume
   budget, ray-marched.
2. **Sky**: grids around the player and the camera (the 360° sky-view table, the aerial
   perspective) plus per-pixel ray-marched clouds made of 3D noise.
3. **Ground fog**: no volume at all. Stacked meshes deformed by a tiny 2D fluid sim around the
   player.

## Repo

- Each scene opens on its own (`godot --path . scenes/01_smoke.tscn`).
- Footage comes from Movie Maker: `--write-movie clip.avi --fixed-fps 60`.

```
common/
  player.gd           capsule CharacterBody3D + fly-cam toggle (F)
  test_level.gd       room 3×3×3, corridor, doorway, open yard (box StaticBodies, built from data)
  hud.gd              on-screen stats and controls
  noise_3d.gd         NoiseTexture3D helpers (Perlin, inverted cellular)
  raymarch.gdshaderinc   shared volume math
scenes/01_smoke.tscn   smoke/ smoke_grid.gd, smoke.gdshader, smoke_debug.gd
scenes/02_sky.tscn     sky/   atmosphere_luts.glsl, sky.gdshader, clouds.gdshader
scenes/03_fog.tscn     fog/   fluid.glsl, ground_fog.gd, fog_layer.gdshader
```

## Shared pieces

**`raymarch.gdshaderinc`** (included by the smoke and the clouds):
- world position rebuilt from the depth texture, so the march stops at walls
- ray / box and ray / slab intersection
- Beer-Lambert transmittance
- two-lobe Henyey-Greenstein phase (clouds glow toward the sun)
- the "powder" darkening term (Horizon Zero Dawn)
- a short march toward the sun for shadowing
- a per-pixel jitter on the ray start, smoothed by Godot's TAA (a project setting)

**3D noise**: Godot's `NoiseTexture3D` (FastNoiseLite, `seamless = true`): a 128³ Perlin
texture and a 32³ inverted cellular (Worley) texture, combined into Perlin-Worley in the shader.
No noise code (the 3D-noise video already covers it).

**Reveal**: hotkeys for every "here's the trick" moment: the voxel grid, X-ray (hide the
level's meshes), march-step heatmap, wireframe, the sim texture in a corner, stats.

## Scene 1: CS2 smoke

**Map data.** The level is turned into a grid fixed in world space: 0.25 m cells over
16×8×16 m (64×32×64). Only cells overlapping a collider's bounds are tested, one
`intersect_shape` box query each, so the grid is rebaked on every throw (doors).

**Fill** (CPU, GDScript):
- the budget is a volume in m³ / one cell's volume = a cell count
- Dijkstra over 26 neighbours, step costs 1, √2, √3 (a plain BFS grows a diamond)
- stops when the budget is used, or when the space is sealed
- each cell stores its arrival distance; growth is animated in the shader against
  `grow_radius(t)`, nothing re-uploaded

**Rendering**: a box mesh the size of the grid, back faces, transparent unshaded fragment shader:
- the ray is clipped to the box and to the scene depth
- density = cell mask (trilinear) × growth × 3D noise eroding the edges
- a few steps toward the sun for self-shadowing, plus ambient

**Interactions**: bullet = carve the cells along the shot, they refill in ~2 s;
HE = a carved sphere that refills.

**Video beats**: 27 m³ fills the sealed 3×3×3 room exactly (X-ray: a perfect cube); the same
budget is a hemisphere in the yard, a strip in the corridor, and leaks through the doorway.

## Scene 2: atmosphere and ray-marched clouds

**Atmosphere** (port of Hillaire 2020, *A Scalable and Production Ready Sky and Atmosphere
Rendering Technique*):
- transmittance + multiple-scattering tables, one compute pass at startup
- sky-view table (~200×100, 360° around the player), recomputed when the sun moves
- haze over the scene: v1 per pixel (16 steps to scene depth); v2 optional, the 32³
  camera-shaped froxel grid of the paper

**Clouds** (Schneider, Horizon Zero Dawn / Nubis), a full-screen quad so you can fly through:
- density: 2D coverage map × height profile × Perlin-Worley eroded by Worley, wind offset
- layer 1.5–4 km, 64 steps + 6 toward the sun
- sun light tinted by the transmittance table (orange sunsets for free), ambient from the
  sky-view table, multiple scattering by octaves (Wrenninge)
- beats: time-of-day slider, climb through the layer, step heatmap

## Scene 3: ground fog as a mesh

**Sim** (`fluid.glsl`, compute on the main RenderingDevice, `Texture2DRD` to the material):
128² cells at 12.5 cm = 16×16 m around the player. Per frame (Stam 2003, Harris GPU Gems ch. 38):
scroll by whole cells (incoming cells at density 1), splat the player's velocity and remove
density, advect, divergence, 20 Jacobi iterations, project, density back toward 1, damping.

**Mesh**: 8 stacked `PlaneMesh` (16×16 m, 128² subdivisions) snapped to the sim grid. Vertex:
lowered where density is low. Fragment: alpha = density × scrolling noise × layer falloff, soft
depth fade against ground and props. The sim border blends into static fog.

**Reveal**: wireframe, layers 8 → 1, the sim texture in a corner: "eight flat sheets".

## Build order

1. Scaffold: player, sun, test level, HUD.
2. Smoke fill, voxel debug view. Done when 27 m³ exactly fills the sealed room.
3. Smoke rendering, bullet and HE.
4. Ground fog: sim alone in a corner window, then the mesh.
5. Atmosphere tables and the sky shader.
6. Clouds.
7. Optional: froxel haze (v2), smoke fill as a compute shader.

## Check before claiming in the video

- What the remake's ground fog footage actually shows.
- What Valve / analysts published on CS2 smoke (voxel size, bullet holes).
- Port references, don't invent: Hillaire 2020 (+ a public port), Schneider GPU Pro 7 and
  SIGGRAPH 2015, Harris GPU Gems ch. 38.

## Risks

- TAA ghosting on moving smoke: fallback = no jitter, more steps.
- Cloud cost at full resolution: fallback = `CompositorEffect` at quarter res, same shader code.
- Windowed Godot runs have crashed the laptop: every visual check is asked first.
