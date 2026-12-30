# Scene 1: CS2 smoke (WebGPU)

The Godot scene (`scenes/01_smoke.tscn`, branch `feature/smoke`) ported to raw WebGPU and WGSL:
no engine, no dependencies, no build step.

```
python3 -m http.server          # at the repo root, then open http://localhost:8000/smoke/
node tests/run.mjs smoke out.png    # the checks, headless (SwiftShader)
```

The map is a 0.1 m voxel grid fixed in world space (`grid.js`), baked once at load. The level is
boxes, so the bake is analytic: a cell is solid when a box overlaps it (the door rebakes only its
own cells). A throw floods the volume budget from the landing point on a Web Worker
(`fill_worker.js`), nearest cells first. The distance is a fast march (eikonal), not a graph
search over neighbours, which grows a faceted polyhedron (a "diamond"): the front is round.
A second march gives each cell its depth from the smoke's open edge (walls are not edges).
T gives the smoke a shape instead (cube, cone, heart). The shape is the flood's cost, not a wall:
a cell costs the size the shape must grow to, from where it stands, to hold it, and the smoke
always takes the cheapest reachable cell until the budget is spent. In the open that is the shape,
at the size the budget gives it (27 m³: a 3 m cube). The cost follows the smoke's path, as the
round smoke's distance does: a cell the standing point can't see is measured from the cell the
smoke came through. So in the bunker the shape fills the chamber, squeezes through the tunnel and
forms again at its mouth.

- `smoke.wgsl` ray-marches that smooth field up to the level's depth buffer, only through the
  smoke's bounding box (its cells plus the 0.3 m the warp and the blend can reach: about 58 m³
  of the grid's 2152 for 27 m³ of smoke) and at half resolution per axis, a quarter of the rays.
  The resolve upsamples it to the screen by nearest depth: at a wall's edge each pixel takes the
  march texel that stopped at its own depth, so the smoke doesn't bleed over walls. Noise-eroded and warped (the shared noise volume's inverted Worley), 5 steps toward
  the sun, ambient, a Henyey-Greenstein phase. Growth is animated against `grow_radius(t)`,
  nothing re-uploaded. Bullets and HE are capsules the shader carves.
- No TAA here: a resolve pass blends each frame with the last one (reprojected through the
  smoke's mean depth, clamped to the 3×3 neighbourhood so nothing ghosts). That is what turns
  the per-pixel ray jitter into smooth smoke.
- The level and the player have no physics engine: box meshes lit by the sun (shadows are
  ray-box tests in the shader), a capsule that collides as its bounding box.

Controls are on screen:

| Key | |
|---|---|
| click | capture the mouse (Esc releases it) |
| RMB / E | throw where you look: the grenade flies, the smoke starts where it lands |
| 1 2 3 4 5 | sealed room (27 m³ = the cube), yard, corridor, doorway, bunker |
| R | rethrow |
| - / = | budget ∓1 m³ (shift: 10), rethrows |
| T | shape: free, cube, cone, heart, rethrows |
| LMB / Q | bullet (0.3 m, 2 s) / HE (4.5 m, 4 s): carved, grows back |
| G / B / X | door, voxel view (Godot: V), x-ray (hide the walls) |
| J | ray jitter on/off |
| K | march resolution: 1/2, 1/4, full (per axis) |
| O | march box: the smoke's / the whole grid (the cost before) |
| WASD Space Shift | walk, jump, run |
| F | fly (Space / C up and down) |
| [ ] / H | turn the sun, hide the HUD |

## The bunker (preset 5)

A 1 m³ concrete chamber whose only way out is a tunnel one cell wide and tall (0.1 m), 1.4 m
south along the ground, a 90° turn, then 2 m east out of the block. The grenade drops in through a
hatch in the roof, which shuts behind it (the fill always sees it shut). The chamber fills, the
smoke squeezes through the tunnel and blooms on the far side, 3.8 m of path from where it landed.
X (x-ray) shows the tunnel, B its cells. A smoke grows at 2.5 m of path per second, 1.5 s at
least, so a long way round takes longer (the bunker: 2.6 s).
