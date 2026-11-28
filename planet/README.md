# Tiny planet

A 40 m moon with a 16 m atmosphere and a cloud layer 6 to 10 m up, seen from orbit down to the
grass. The air and the clouds are not ray-marched per pixel: both live in froxel grids, 3D
textures shaped like the camera's frustum, filled by compute shaders every frame. One full-screen
pass reads them at each pixel's depth.

```
python3 -m http.server          # at the repo root, then open http://localhost:8000/planet/
node tests/run.mjs planet shot.png "shot=sunset"   # checks + a screenshot (headless Chrome)
```

- **Tables** (`shaders/luts.wgsl`, Hillaire 2020), built once: transmittance 256×64 and multiple
  scattering 32×32. Earth's Rayleigh, Mie and ozone, rescaled to the tiny planet.
- **Depth range**: every frame both grids span from where the camera's rays can enter the
  atmosphere's sphere to where they can leave it. In orbit that is 100 to 215 m, so the slices
  hug the planet; on the ground it is 0 to 97 m, bent to put more slices near the camera.
- **Air** (`shaders/air.wgsl`), coarse, 64×36×32: one thread per column marches its slices and
  stores the light scattered so far and the transmittance so far. The sunlight comes from the
  transmittance table (orange along the terminator) and is shadowed by the clouds.
- **Clouds** (`shaders/clouds.wgsl`), fine, 480×270×160 by default. Per froxel: density (Perlin
  coverage, height profile, Perlin-Worley eroded by Worley), 6 steps toward the sun, 3 octaves of
  multiple scattering, powder. Each froxel is sampled at a jittered point and blended with last
  frame's grid, reprojected (Hillaire 2015), so a cloud's edge spreads over the cells instead of
  snapping to them. Per column: integrate front to back, adding the air grid's light between
  slices behind the clouds already crossed.
- **Composite** (`shaders/composite.wgsl`): scene × transmittance + light, the stars and the
  sun's disc, then ACES. The ground (`shaders/ground.wgsl`) includes the same functions for its
  sunlight and cloud shadows.

| Key | |
|---|---|
| LMB drag / WASD | move around the planet |
| RMB drag / wheel | look around / altitude (orbit to 0.4 m); the view never turns by itself |
| Q E / P | sun / pause the sun and the wind |
| 1 2 3 | air only, clouds only, both |
| G | outline the cells: air grid, cloud grid |
| R / T | cloud grid 192×108×128 → 640×360×192 / air grid 64×36×32 → 256×144×64, while running |
| [ ] / O | coverage / cloud octaves on or off |
| H / V | hide the HUD / record the canvas to a .webm |
