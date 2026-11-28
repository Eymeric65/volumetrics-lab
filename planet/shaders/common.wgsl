// Shared by every planet shader. Units: metres, the planet's centre at the origin.
// Atmosphere after Hillaire 2020 (A Scalable and Production Ready Sky and Atmosphere Rendering
// Technique), clouds after Schneider 2015 (The real-time volumetric cloudscapes of Horizon Zero
// Dawn). volumes.js packs Params: keep the two in step.

struct Params {
	rayleigh: vec4f,    // rgb scattering /m, w scale height
	mie: vec4f,         // x scattering /m, y absorption /m, z scale height, w phase g
	ozone: vec4f,       // rgb absorption /m, w centre height
	planet: vec4f,      // x ground radius, y top radius, z ozone half width, w sun intensity
	sun: vec4f,         // xyz toward the sun, w air on (0 / 1)
	cam_pos: vec4f,     // xyz, w tan(half fov x)
	cam_right: vec4f,   // xyz, w tan(half fov y)
	cam_up: vec4f,      // xyz, w froxel range start (distance along the ray)
	cam_fwd: vec4f,     // xyz, w froxel range end
	cloud: vec4f,       // x bottom radius, y top radius, z coverage, w extinction /m (0: off)
	cloud2: vec4f,      // x wind angle, y sun step, z detail erosion, w froxel depth exponent
	ambient: vec4f,     // rgb sky light on clouds, w multiple-scattering octaves on
	ground: vec4f,      // rgb ground albedo (for the multiple-scattering table), w time
	prev_pos: vec4f,    // last frame's grid, same layout as cam_pos .. cam_fwd
	prev_right: vec4f,
	prev_up: vec4f,
	prev_fwd: vec4f,
	temporal: vec4f,    // x last frame's depth exponent, y frame index, z history weight, w air slices
}

@group(0) @binding(0) var<uniform> P: Params;

const PI = 3.14159265;

// ---- geometry ----

// Distances to the two hits of a ray with a sphere at the origin (x > y: missed).
fn ray_sphere(o: vec3f, d: vec3f, r: f32) -> vec2f {
	let b = dot(o, d);
	let h = b * b - dot(o, o) + r * r;
	if (h < 0.0) { return vec2f(1.0, -1.0); }
	let s = sqrt(h);
	return vec2f(-b - s, -b + s);
}

// ---- the camera's froxel grids (both grids: only the resolution differs) ----

// Ray direction through a grid column, uv in [0, 1]² with v = 0 at the top of the screen.
fn froxel_dir(uv: vec2f) -> vec3f {
	let ndc = vec2f(uv.x * 2.0 - 1.0, 1.0 - uv.y * 2.0);
	return normalize(P.cam_fwd.xyz + P.cam_right.xyz * ndc.x * P.cam_pos.w + P.cam_up.xyz * ndc.y * P.cam_right.w);
}

// Distance along the ray at depth w in [0, 1]: the range is fitted to the atmosphere's sphere
// every frame, and bent (exponent > 1) to give the slices near the camera more resolution.
fn slice_t(w: f32) -> f32 {
	return P.cam_up.w + (P.cam_fwd.w - P.cam_up.w) * pow(w, P.cloud2.w);
}

// The inverse: depth w in [0, 1] of a distance t.
fn slice_w(t: f32) -> f32 {
	return pow(clamp((t - P.cam_up.w) / (P.cam_fwd.w - P.cam_up.w), 0.0, 1.0), 1.0 / P.cloud2.w);
}

// Where a world point sat in last frame's grid, as texture coordinates (outside [0, 1]: it wasn't).
fn previous_grid_uvw(p: vec3f) -> vec3f {
	let rel = p - P.prev_pos.xyz;
	let z = dot(rel, P.prev_fwd.xyz);
	if (z <= 1e-4) { return vec3f(-1.0); }
	let ndc = vec2f(dot(rel, P.prev_right.xyz) / (z * P.prev_pos.w), dot(rel, P.prev_up.xyz) / (z * P.prev_right.w));
	let w = pow(clamp((length(rel) - P.prev_up.w) / (P.prev_fwd.w - P.prev_up.w), 0.0, 1.0), 1.0 / P.temporal.x);
	return vec3f(ndc.x * 0.5 + 0.5, 0.5 - ndc.y * 0.5, w);
}

// ---- atmosphere media ----

struct Medium {
	scattering: vec3f,  // Rayleigh + Mie
	extinction: vec3f,
	rayleigh: vec3f,
	mie: f32,
}

fn medium_at(p: vec3f) -> Medium {
	var m: Medium;
	var h = length(p) - P.planet.x;
	// crater floors dip below the ground radius: ground density there; deep inside, none
	if (h < -8.0 || h > P.planet.y - P.planet.x) { return m; }
	h = max(h, 0.0);
	let dr = exp(-h / P.rayleigh.w);
	let dm = exp(-h / P.mie.z);
	let dozone = max(0.0, 1.0 - abs(h - P.ozone.w) / P.planet.z);
	m.rayleigh = P.rayleigh.rgb * dr;
	m.mie = P.mie.x * dm;
	m.scattering = m.rayleigh + m.mie;
	m.extinction = m.scattering + P.mie.y * dm + P.ozone.rgb * dozone;
	return m;
}

fn phase_rayleigh(c: f32) -> f32 {
	return 3.0 / (16.0 * PI) * (1.0 + c * c);
}

// Henyey-Greenstein, normalised over the sphere.
fn phase_hg(c: f32, g: f32) -> f32 {
	let g2 = g * g;
	return (1.0 - g2) / (4.0 * PI * pow(max(1.0 + g2 - 2.0 * g * c, 1e-4), 1.5));
}

// ---- transmittance table (Bruneton's mapping, as in Hillaire's code) ----

fn transmittance_uv(r_in: f32, mu: f32) -> vec2f {
	let rg = P.planet.x;
	let rt = P.planet.y;
	let r = clamp(r_in, rg, rt);
	let H = sqrt(rt * rt - rg * rg);
	let rho = sqrt(max(r * r - rg * rg, 0.0));
	let d = max(0.0, -r * mu + sqrt(max(r * r * (mu * mu - 1.0) + rt * rt, 0.0)));
	let d_min = rt - r;
	let d_max = rho + H;
	return vec2f((d - d_min) / max(d_max - d_min, 1e-5), rho / H);
}

// The inverse: the table texel's radius and cosine to the zenith.
fn transmittance_r_mu(uv: vec2f) -> vec2f {
	let rg = P.planet.x;
	let rt = P.planet.y;
	let H = sqrt(rt * rt - rg * rg);
	let rho = H * uv.y;
	let r = sqrt(rho * rho + rg * rg);
	let d_min = rt - r;
	let d_max = rho + H;
	let d = d_min + uv.x * (d_max - d_min);
	var mu = 1.0;
	if (d > 0.0) { mu = (H * H - rho * rho - d * d) / (2.0 * r * d); }
	return vec2f(r, clamp(mu, -1.0, 1.0));
}

// Sunlight reaching p through the air, 0 in the planet's shadow (soft over a few degrees: the
// froxels are too coarse for a hard terminator).
fn sun_transmittance_to(lut: texture_2d<f32>, smp: sampler, p: vec3f, sun: vec3f) -> vec3f {
	let r = length(p);
	let mu = dot(p / r, sun);
	let horizon = -sqrt(max(1.0 - P.planet.x * P.planet.x / (r * r), 0.0));
	let lit = smoothstep(horizon - 0.04, horizon + 0.04, mu);
	return textureSampleLevel(lut, smp, transmittance_uv(r, mu), 0.0).rgb * lit;
}

// Multiple scattering (Hillaire's Psi_ms) by sun zenith cosine and height.
fn multiple_scattering(ms: texture_2d<f32>, smp: sampler, p: vec3f) -> vec3f {
	let r = length(p);
	let mu = dot(p / r, P.sun.xyz);
	let uv = vec2f(mu * 0.5 + 0.5, clamp((r - P.planet.x) / (P.planet.y - P.planet.x), 0.0, 1.0));
	return textureSampleLevel(ms, smp, uv, 0.0).rgb;
}

// ---- clouds (noise: the shared volume, r Perlin, g Worley, b finer Worley) ----

// The cloud field turns with the wind, around the planet's axis.
fn wind(p: vec3f) -> vec3f {
	let s = sin(P.cloud2.x);
	let c = cos(P.cloud2.x);
	return vec3f(c * p.x + s * p.z, p.y, -s * p.x + c * p.z);
}

fn remap(v: f32, lo: f32, hi: f32, a: f32, b: f32) -> f32 {
	return a + (v - lo) / (hi - lo) * (b - a);
}

// Density 0..1 (times P.cloud.w for the extinction). hfrac: 0 at the layer's bottom, 1 at the top.
fn cloud_density(noise: texture_3d<f32>, smp: sampler, p: vec3f, hfrac: f32, cheap: bool) -> f32 {
	let q = wind(p);
	// coverage: where on the planet clouds may be, from a large Perlin
	let cov = smoothstep(1.0 - P.cloud.z, 1.0 - P.cloud.z + 0.3, textureSampleLevel(noise, smp, q / 70.0, 0.0).r);
	if (cov <= 0.0) { return 0.0; }
	// Perlin-Worley: Worley billows, their edges broken by Perlin
	let pw = remap(textureSampleLevel(noise, smp, q / 11.0, 0.0).r, 0.0, 1.0, textureSampleLevel(noise, smp, q / 19.0, 0.0).g, 1.0);
	// cumulus profile: flat-ish bottom, round top
	let profile = smoothstep(0.0, 0.12, hfrac) * smoothstep(1.0, 0.35, hfrac);
	let shape = clamp(remap(pw * profile, 1.0 - cov, 1.0, 0.0, 1.0), 0.0, 1.0) * cov;
	if (shape <= 0.0 || cheap) { return shape; }
	// erode the edges with small Worley: wispy at the bottom, billowy at the top
	let d = textureSampleLevel(noise, smp, q / 9.0, 0.0).b;
	let erode = mix(1.0 - d, d, smoothstep(0.1, 0.6, hfrac)) * P.cloud2.z;
	return clamp(remap(shape, erode, 1.0, 0.0, 1.0), 0.0, 1.0);
}

// Clouds' shadow on a point under or in the layer: the cheap density where the sun ray crosses the
// layer's middle (the ground and the air use it; the clouds march their own).
fn cloud_shadow(noise: texture_3d<f32>, smp: sampler, p: vec3f) -> f32 {
	if (P.cloud.w <= 0.0) { return 1.0; }
	let hit = ray_sphere(p, P.sun.xyz, 0.5 * (P.cloud.x + P.cloud.y));
	if (hit.y < 0.0 || hit.x > hit.y) { return 1.0; }
	let q = p + P.sun.xyz * max(select(hit.y, hit.x, hit.x > 0.0), 0.0);
	let dens = cloud_density(noise, smp, q, 0.5, true);
	return exp(-dens * P.cloud.w * (P.cloud.y - P.cloud.x) * 0.5);
}
