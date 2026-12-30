How do games draw smoke, clouds and fog without melting your GPU ? This lab is my playground for a video on exactly that question. Three scenes, three ways to fake a volume, all running **live in your browser**: no engine, no build step, just raw WebGPU and WGSL that I wrote myself.

The first version was in Godot. It went well until I needed compute shaders on the web: Godot's web export doesn't have them. So I moved everything to raw WebGPU, and honestly it was the best mistake of the project, because now every pixel of fog is code I can show you.

You can play with each scene from the cards at the bottom of this page. You need a browser with WebGPU (Chrome, Edge, Safari 26+ or a recent Firefox). If yours doesn't have it, the lab tells you instead of showing a black screen.

## The idea: three spaces for a volume

Real volumetric rendering is expensive: for every pixel you march along the ray and sample density again and again. The trick used by games is to choose **where** the volume lives, so you compute it once and reuse it. Each scene picks a different answer:

1. **CS2 smoke**: the volume lives in the **world**. A voxel grid fixed to the map.
2. **Tiny planet**: the volume lives in the **camera**. Grids shaped like the view frustum (froxels).
3. **Ground fog**: there is **no volume at all**. Flat sheets stacked on the ground, pushed by a 2D fluid sim.

## Scene 1: CS2 smoke

![The smoke scene](../assets/smoke.webp)

The smoke now has its own article, with every step and a comparison against the real one: [Recoding the smoke grenade of Counter-Strike 2](https://eymeric.me/en/chauquest/cs2-smoke/).

Counter-Strike 2 smoke is the reason I started this. A grenade fills the room, flows through doors, and you can shoot holes in it. How ?

The map is a voxel grid of **0.1 m cells** baked once at load. When you throw, a Web Worker floods a **volume budget** from the landing point, nearest cells first. My first try was a simple graph search over neighbours... and it grows a diamond, not a cloud. The fix is a fast march (an eikonal solve): the front becomes round.

Then a shader ray-marches that field over the whole screen, eroded by noise, with 5 steps toward the sun and a Henyey-Greenstein phase so the smoke glows when you look toward the light. Bullets and HE grenades are capsules the shader carves away, and the smoke grows back.

No TAA here: each frame is blended with the last one, reprojected, so the jittered rays turn into smooth smoke.

## Scene 2: a tiny planet with its own sky

![The tiny planet at sunset](../assets/planet-sunset.webp)

A 40 m moon with a 16 m atmosphere and clouds 6 to 10 m up. You can fly from orbit down to the grass.

Here the air and the clouds are **not** ray-marched per pixel. They live in two **froxel grids**: 3D textures shaped like the camera's frustum, filled by compute shaders every frame. One full-screen pass then reads them at each pixel's depth. The sky colours come from the tables of Sébastien Hillaire's 2020 paper (transmittance and multiple scattering), with Earth's real Rayleigh, Mie and ozone values rescaled to my tiny planet. That's why the terminator turns orange for free.

For the clouds, each froxel is sampled at a jittered point and blended with the last frame, so the edge of a cloud spreads over the cells instead of snapping to them. Press **G** in the scene to see the grids, it's pretty satisfying.

## Scene 3: ground fog that isn't a volume

![The ground fog scene](../assets/fog.webp)

The cheapest trick of the three, and maybe my favourite. A night clearing, a hero with a stick, and fog at your feet. There is no volume: **16 flat sheets** stacked over the floor, lifted by the fog density of a tiny **2D fluid simulation** (Stam's stable fluids, on 128² cells) that follows the hero. The fog is thin and patchy, with the ground showing through in places: it is the forest fog of the Ocarina of Time remake that I set out to redo.

Run, dash or slash with the stick and the fog swirls away. Trunks and stones are walls in the sim, so a dash past a stone sends the fog around it. Press **T** to see the simulation texture on the ground and **L** to go from 16 sheets to 1.

## What I learned

- Choosing **where** the volume lives matters more than any shader trick.
- Temporal blending (reusing last frame) is the magic sauce in all three scenes.
- WebGPU in 2026 is really nice to work with. The hard part was the tests: every scene has a headless test mode (`node tests/run.mjs`) that runs on a CPU WebGPU, so I can check a change without opening a browser.

The code is on GitHub, every scene has its own README with the details. The video is coming, stay tuned !
