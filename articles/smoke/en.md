How does the smoke grenade of Counter-Strike 2 know where the walls are? You throw it in a corridor and it fills the corridor, you throw it next to a door and it goes through the door, and when somebody shoots in it there is a hole. It looks like fluid physics running in the middle of a competitive shooter, on the toaster PC of your friend.

Valve never published how it works, so I recoded it from zero to find out. It took me about ten versions before getting something close to the real one, and the last version runs **live in your browser**: the card at the bottom of this page opens it. This article goes with [my video on the subject](#) (in French), and it keeps the details the video had to skip.

**Disclaimer:** this is my reconstruction, made by looking at the game. I don't guarantee that Valve does it this way, I only know that it gives nearly the same picture.

*The image at the top of this page: on the left half, Counter-Strike 2, captured on Dust 2. On the right half, my smoke, drawn over the same street.*

## Step 1: the shape

### Why a sphere is not enough

In the old Counter-Strike, a smoke was simply a sphere. It is cheap, but a sphere doesn't care about the map: it goes through the walls, and you can see it from the other side.

![A sphere of smoke going through the walls of a corridor](../../assets/smoke-article/sphere-through-walls.webp)

*A sphere in the B tunnel of Dust 2: the orange cells are inside a wall. (The labels are in French, they come from the video.)*

### A grid and a flood fill

So we cut the map in small cells, **one every 10 cm**, and for each cell we store if it is air or wall. This is done once, when the map loads.

When the grenade lands, the smoke spreads from cell to cell, starting from the landing point. The smoke has a **capacity**: a number of cells it is allowed to fill. Each new cell costs one. When the capacity reaches zero, the smoke stops.

The capacity is the whole trick. The same smoke takes more length in a corridor than in the open, it goes around a corner if there is room behind, and it stops by itself. Nothing in the code knows what a corridor is.

![The same capacity in a corridor and in the open](../../assets/smoke-article/corridor-vs-open.webp)

*Same capacity on both sides: 7.7 m long in the tunnel, a disc in the open.*

### My first mistake: the diamond

My first version was a breadth-first search: fill all your neighbours, then the neighbours of your neighbours. It is the textbook answer, and it gives this:

![A diamond of cubes next to a sphere of cubes](../../assets/smoke-article/diamond-vs-sphere.webp)

*Left: breadth-first search. Right: what we want.*

A diamond. If you only walk from neighbour to neighbour, going in diagonal costs two steps, so the diagonals are always late.

The fix is to give each cell a **cost** and to always fill the cheapest cell first. With the distance to the landing point as the cost, the front becomes round.

*For the curious:* in the video I say "we store the distance to the start", which is the idea. In the code it is a fast marching method (it solves the eikonal equation on the grid), because a shortest path over neighbours, even with the 26 of them, still grows a polyhedron with facets. Fast marching gives the real distance **around the walls**, so the front is round even after a corner.

And the funny part: change the rule, change the shape.

![A cone, a heart and a cube of smoke](../../assets/smoke-article/shapes.webp)

*Same code, three other rules. Useless in a match, but it shows that the shape is only a cost function.*

## Step 2: drawing it

At this point the smoke is a heap of cubes. The classic way to draw smoke in a game is to float a lot of flat smoke textures facing the camera. If I do that for each of my cells, the PC of my friend explodes.

Instead, I stick **one** texture on the camera and I draw the smoke on it. For each pixel, a ray leaves the camera and walks through the grid, 5 cm at a time, asking at each step "is there smoke here?".

![Rays leaving the camera and crossing the smoke](../../assets/smoke-article/rays.webp)

*24 rays, 18 of them cross the smoke.*

This is what a volumetric effect is: **we don't draw a surface, we cross a volume**. Remember this sentence, it pays twice later.

## Step 3: the light

After step 2 we have a flat grey stain. For the light I had to read a few articles, and two phenomena are enough:

1. **Absorption.** The more smoke a ray crosses, the less light is left. It is the Beer-Lambert law of your chemistry lessons. Alone, it gives a black ball.
2. **Scattering.** The smoke also sends light back to the player, because the sunlight bounces on the particles. At each step of the ray, a second small ray (5 steps) goes toward the sun to know how much sunlight arrives there.

![Flat, absorption only, lit, and with noise](../../assets/smoke-article/four-steps.webp)

*Top: the flat stain, then absorption only. Bottom: with the light, then with the noise of step 4.*

## Step 4: the noise

The lit version looks like a marshmallow. A real fluid simulation is too expensive, so the smoke is faked with a **3D noise that moves with time**.

The noise is used in two places. It eats the edge of the smoke (up to 45 cm), and it shifts the place where the ray reads the density (up to 20 cm). The second one is like a mirage in the desert: you think you are looking at an oasis and you are looking at the sky. Here the ray thinks it reads this cell and it reads the one next to it, and that hides the grid.

## Step 5: shooting in it

Now the first payback of "we cross a volume". The ray reads a density along its path, so just before reading it we can change it. This is a boolean operation (add, subtract, intersect two volumes), and with a volume it is nearly free.

For a bullet, I subtract a thin capsule along its path (0.3 m, it closes again in 2 s). For the HE grenade, a big one (4.5 m, 4 s).

![Bullet holes in my smoke](../../assets/smoke-article/holes.webp)

*A burst through my smoke. The video says "the last 10 shots", my code keeps the last 16.*

## Step 6: making it run

For a competitive game we want at least 60 images per second, so about **16 ms per image**, for the whole game. My version without any compromise (a ray on every pixel, through the whole grid) took **23 ms** for the smoke alone, full screen.

Two changes fixed it:

- **One ray for 4 pixels.** The smoke is drawn at half resolution on each axis and scaled up. For something as soft as smoke you nearly can't see it. The only care is at the edge of a wall, where each pixel takes the ray that stopped at its own depth, so the smoke doesn't bleed over the wall.
- **A box around the smoke.** The fill gives the bounds of the cells it filled. A ray that misses this box is not computed at all, and the others only walk inside it. For a 27 m³ smoke the box is 58 m³, in a grid of 2152 m³.

![The yellow box around the smoke](../../assets/smoke-article/march-box.webp)

*The rays only walk inside the yellow box.*

On the same machine, full screen goes from **23 ms to 5 ms**, and when the smoke is further away it is about 8 times cheaper. These numbers are from my laptop, yours will be different: the lab shows the GPU time, and the keys `K` and `O` switch each optimisation off.

One last thing the video skips: each ray starts at a slightly random place, and each image is blended with the previous one. It is what turns grainy rays into smooth smoke.

## How close is it?

I recorded the real smoke on Dust 2 and I tuned mine against it, image by image. What I measured after the tuning:

| | Counter-Strike 2 | Mine |
|---|---|---|
| Growth, from 10 % to 90 % of the size | 0.42 s | 0.38 s |
| Upward drift (image heights per second) | 0.0031 | 0.0038 |
| Speed of the puffs (image heights per second) | 0.0070 | 0.0070 |

**What matches:** the size, the lumpy outline, the growth, the upward drift, the shadow on the ground.

**What doesn't:** the top of mine is a bit darker and less blue, the real one has small puffs creeping along the ground that I don't have, and my bullet holes are too clean (the real ones are torn). The smoke of this comparison also uses its own light settings: the default look of the lab is brighter.

## Try it

The lab needs a browser with WebGPU (Chrome, Edge, Safari 26+ or a recent Firefox). The controls are on screen, with the keys of your own keyboard (the table below is for QWERTY). The ones worth trying first:

| Key | |
|---|---|
| Right click or `E` | throw a smoke where you look |
| Left click, `Q` | a bullet, an HE grenade |
| `1` to `5` | sealed room, yard, corridor, doorway, bunker |
| `T` | the shapes: free, cube, cone, heart |
| `B`, `X` | show the cells, hide the walls |
| `K`, `O` | the two optimisations, on and off |

Try the bunker (`5`): the only way out is a tunnel 10 cm wide, and the smoke finds it.

## Conclusion

That's it for the smoke! In the end there is no fluid physics at all: a grid, a flood fill with a budget, rays, two laws for the light and a noise. The code is on GitHub, in raw WebGPU, without any engine, and the README of the scene gives the details I skipped here.

The next video is about another kind of smoke, the one at your feet in the remake of Ocarina of Time. Stay tuned!
