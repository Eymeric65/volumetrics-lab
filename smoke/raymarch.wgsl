// Volume ray-marching helpers (port of common/raymarch.gdshaderinc), plus the tonemap the level
// and the smoke share. Functions only, no bindings: any shader can include it.

// World position of the pixel at `uv` (0..1, y down) and raw depth `depth` (WebGPU: 0 at the near
// plane, 1 at the far one). The march stops at the opaque scene: length(this - camera).
fn unproject(uv: vec2f, depth: f32, inv_view_proj: mat4x4f) -> vec3f {
	let p = inv_view_proj * vec4f(uv.x * 2.0 - 1.0, 1.0 - uv.y * 2.0, depth, 1.0);
	return p.xyz / p.w;
}

// Entry and exit distances of a ray through an axis-aligned box (entry > exit: missed).
fn ray_box(origin: vec3f, dir: vec3f, lo: vec3f, hi: vec3f) -> vec2f {
	let inv = 1.0 / dir;
	let t0 = (lo - origin) * inv;
	let t1 = (hi - origin) * inv;
	let near = min(t0, t1);
	let far = max(t0, t1);
	return vec2f(max(max(near.x, near.y), near.z), min(min(far.x, far.y), far.z));
}

// Interleaved gradient noise (Jimenez 2014): a per-pixel offset in [0, 1) for the ray start,
// changing every frame so the temporal blend averages the banding away.
fn ray_jitter(frag_coord: vec2f, frame: f32) -> f32 {
	let p = frag_coord + 5.588238 * (frame % 64.0);
	return fract(52.9829189 * fract(dot(p, vec2f(0.06711056, 0.00583715))));
}

// Henyey-Greenstein phase, scaled so isotropic scattering (g = 0) is 1.
fn phase_hg(cos_angle: f32, g: f32) -> f32 {
	let g2 = g * g;
	return (1.0 - g2) / pow(1.0 + g2 - 2.0 * g * cos_angle, 1.5);
}

// Two lobes: a strong forward glow toward the sun and a weaker back scatter.
fn phase_two_lobes(cos_angle: f32, g_forward: f32, g_back: f32, forward_weight: f32) -> f32 {
	return mix(phase_hg(cos_angle, g_back), phase_hg(cos_angle, g_forward), forward_weight);
}

// "Powder" darkening (Schneider 2015): thin edges facing the light scatter less in-light.
fn powder(optical_depth: f32) -> f32 {
	return 1.0 - exp(-2.0 * optical_depth);
}

// Linear light to the canvas (not an sRGB format): ACES fit (Narkowicz), then gamma.
// Godot used AgX; this is the cheap stand-in.
fn tonemap(c: vec3f) -> vec3f {
	let x = max(c, vec3f(0.0));
	let y = clamp(x * (2.51 * x + 0.03) / (x * (2.43 * x + 0.59) + 0.14), vec3f(0.0), vec3f(1.0));
	return pow(y, vec3f(1.0 / 2.2));
}
