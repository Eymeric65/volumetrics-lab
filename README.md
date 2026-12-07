# Volumetrics Lab

Live: https://eymeric65.github.io/volumetrics-lab/

Test scenes for a video on volumetric effects, in raw WebGPU (no engine, no build). Plan:
`PLAN.md`.

Each scene gets its own video and its own article on my site. The site reads one manifest per piece at the
root of this repo: `chauquest.json` (the lab as a whole, `dossier/`) and `chauquest.smoke.json` (the smoke's
article, `articles/smoke/`, its images in `assets/smoke-article/`). The planet and the fog will follow the same
pattern.

- [CS2 smoke](smoke/): a voxel grid fixed to the map, flood-filled with a volume budget, ray-marched.
- [Tiny planet](planet/): air and clouds in two froxel grids shaped like the camera's frustum.
- [Ground fog](fog/): no volume at all, stacked sheets pushed around by a tiny 2D fluid sim.

```
python3 -m http.server                       # then http://localhost:8000/
node tests/run.mjs planet shot.png           # a scene's checks in headless Chrome, plus a screenshot
node tests/run.mjs tests/common              # the shared code's checks
node tests/run.mjs tests/nogpu               # the site in a Chrome without WebGPU: warned, no way in, a way back
```

Needs a browser with WebGPU (Chrome, Edge, Safari 26+, a recent Firefox). In every scene H hides
the HUD (`?clean` starts
without it). The site speaks French (default), English and Japanese: `common/i18n.js`, `?lang=fr|en|ja`,
and help texts name the keys your keyboard really has there (ZQSD on AZERTY). The look and the lab's
header (`<cq-bar>`: back to the lab, the article, the languages) come from my site's kit,
`https://eymeric.me/kit/v1/`; `common/theme.css` maps them onto the lab's names. My brand isn't kept in this
repo, and without the kit the pages fall back to a plain dark look. `.github/workflows/pages.yml` publishes the repo to
GitHub Pages on every push to `main`.
