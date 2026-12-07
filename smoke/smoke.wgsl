// The smoke (port of smoke/smoke.gdshader): a full-screen pass ray-marching the grid's 3D texture
// up to the opaque scene (the level's depth buffer), at 1/scale of the screen's resolution and only
// through the smoke's bounds; then a resolve pass at full resolution that upsamples it, blends it
// with last frame's result (Godot had TAA for that) and composites it over the level.
#include "raymarch.wgsl"

const MAX_HOLES = 16;

struct U {
	inv_view_proj: mat4x4f,
	prev_view_proj: mat4x4f,  // last frame's, to find this pixel in the history
	camera: vec4f,  // w: now, seconds, the clock the holes and the wind run on
	grid_min: vec4f,  // w: edge_range, metres, R = 1
	grid_size: vec4f,  // w: max_arrival, metres, G = 1
	sun_dir: vec4f,  // toward the sun; w: grow_radius, metres reached so far
	sun_color: vec4f,  // w: fade
	misc: vec4f,  // hole count, jitter on, frame, history valid
	// Bullets and HE: capsules carved out of the smoke that grow back. Sphere = a capsule with a == b.
	hole_a: array<vec4f, MAX_HOLES>,  // xyz start, w radius
	hole_b: array<vec4f, MAX_HOLES>,  // xyz end, w seconds to grow back
	hole_made: array<vec4f, 4>,  // `now` when made, four per row
	// The box the rays march through: the smoke's cells plus what the warp can move (volume.js), or
	// the whole grid. box_min.w: the march's scale, screen pixels per march texel per axis.
	box_min: vec4f,
	box_max: vec4f,
	// x: the stage, what the march computes of the smoke. 0: all of it. The others are the steps the
	// video builds it in (capture.js): 1 flat, one grey wherever a ray enters the smoke; 2 absorption
	// only, no light; 3 lit, without the noise. 4: the smoke's shadow on the ground instead.
	// y: the world's scale when a shot shrinks the scene (capture.js), 0 = 1: the smoke's lengths
	// (noise, softness, erosion, warp, extinction) follow it, so it looks the same from its camera.
	// z: the noise's frequency, w: how hard the smoke's edge is, both 0 = 1: the look of
	// a shot that copies another game's smoke (capture.js's MATCH).
	stage: vec4f,
	// A shot's own light (capture.js's MATCH), instead of AMBIENT: the sky's from above, the ground's
	// bounce up to amb_sky.w metres (0 = off), and amb_ground.w from everywhere.
	amb_sky: vec4f,
	amb_ground: vec4f,
	// The same shot's billows, each 0 = 1: x how deep the noise eats, y how far it moves the lookup,
	// z the weight of its fine octave.
	puff: vec4f,
	// A shot's street shade: the ground is in a building's shadow where x > street.x (edge street.y metres
	// soft), its bounce is street.z of the sunlit one there, and smoke whose sun ray lands in it gets no sun.
	// street.w = 1 turns it on.
	street: vec4f,
	// A shot's own noise motion: xyz tiles per second (the pattern moves against it), w = 1 turns it on.
	// The warp field then runs at a third of it and the fine octave at twice, so the billows churn
	// instead of sliding as one block.
	wind: vec4f,
}

@group(0) @binding(0) var<uniform> u: U;
// R: distance to the smoke's open edge / edge_range (0 outside the smoke). G: arrival / max_arrival.
// Both are smooth fields, so the trilinear lookup gives a smooth surface, not voxel steps.
@group(0) @binding(1) var grid_tex: texture_3d<f32>;
@group(0) @binding(2) var noise_tex: texture_3d<f32>;  // common/noise.wgsl; g: inverted Worley
@group(0) @binding(3) var clamped: sampler;
@group(0) @binding(4) var repeated: sampler;
@group(0) @binding(5) var depth_tex: texture_depth_2d;
// The resolve's inputs.
@group(0) @binding(6) var march_tex: texture_2d<f32>;
@group(0) @binding(7) var dist_tex: texture_2d<f32>;
@group(0) @binding(8) var history_tex: texture_2d<f32>;

const DENSITY = 8.0;  // extinction per metre inside the smoke
const SOFTNESS = 0.35;  // metres over which the smoke thickens from its edge
const EROSION = 0.45;  // metres of edge the noise can eat
const WARP = 0.2;  // metres the noise moves the lookup: hides the grid
const NOISE_SCALE = 0.35;  // noise tiles per metre
const NOISE_WIND = vec3f(0.01, 0.04, 0.0);  // tiles per second
const ALBEDO = vec3f(0.6);  // Godot's 0.8 sRGB source colour, in linear
const AMBIENT = vec3f(0.13, 0.17, 0.21);  // (0.4, 0.45, 0.5) sRGB, in linear
const STEP = 0.05;
const MAX_STEPS = 512;
const BLEND = 0.15;  // weight of this frame against the history
const FLAT = vec3f(0.14);  // stage 1's grey (a mid grey once tonemapped)

fn world() -> f32 {
	return select(1.0, u.stage.y, u.stage.y > 0.0);
}

fn look(v: f32) -> f32 {
	return select(1.0, v, v > 0.0);
}

fn noise(q: vec3f) -> f32 {
	return textureSampleLevel(noise_tex, repeated, q, 0.0).g;
}

// How much of the smoke at `p` the holes remove, 0..1. A hole punches open in 0.12 s, holds,
// then closes over the second half of its time.
fn carved(p: vec3f) -> f32 {
	var c = 0.0;
	for (var i = 0; i < i32(u.misc.x); i++) {
		let age = u.camera.w - u.hole_made[i / 4][i % 4];
		let regrow = u.hole_b[i].w;
		let r = u.hole_a[i].w * smoothstep(0.0, 0.12, age) * (1.0 - smoothstep(0.5 * regrow, regrow, age));
		if (r <= 0.0) {
			continue;
		}
		let a = u.hole_a[i].xyz;
		let ab = u.hole_b[i].xyz - a;
		let h = clamp(dot(p - a, ab) / max(dot(ab, ab), 1e-6), 0.0, 1.0);
		c = max(c, 1.0 - smoothstep(r * 0.75, r, length(p - a - ab * h)));
	}
	return c;
}

// Smoke density at `p`, 0..1; `detail` adds the noise (skipped on the light march).
fn smoke(p_in: vec3f, detail: bool) -> f32 {
	var p = p_in;
	let own = u.wind.w > 0.0;
	let base = p * NOISE_SCALE * look(u.stage.z) / world();
	let drift = select(NOISE_WIND, u.wind.xyz, own) * u.camera.w;
	let q = base + drift;
	let qw = select(q, base + drift * 0.33, own);
	let qf = select(q, base + drift * 2.0, own);
	var n = 0.5;
	if (detail) {
		let w = vec3f(noise(qw * 0.5 + vec3f(0.13, 0.0, 0.0)), noise(qw * 0.5 + vec3f(0.47, 0.21, 0.0)),
			noise(qw * 0.5 + vec3f(0.0, 0.71, 0.37)));
		p += (w - 0.5) * 2.0 * WARP * world() * look(u.puff.y);
	}
	let g = textureSampleLevel(grid_tex, clamped, (p - u.grid_min.xyz) / u.grid_size.xyz, 0.0);
	if (g.r <= 0.0) {
		return 0.0;
	}
	// Metres inside the smoke: from its open edge, or from the front while it still grows.
	let inside = min(g.r * u.grid_min.w, u.sun_dir.w - g.g * u.grid_size.w);
	if (detail) {
		let fine = 0.35 * look(u.puff.z);
		n = (1.0 - fine) * noise(q) + fine * noise(qf * 3.1);
	}
	var d = smoothstep(0.0, SOFTNESS * world() / look(u.stage.w), inside - EROSION * world() * look(u.puff.x) * (1.0 - n));
	if (d > 0.0 && u.misc.x > 0.0) {
		d *= 1.0 - carved(p);
	}
	return d;
}

fn sun_transmittance(p: vec3f) -> f32 {
	var od = 0.0;
	for (var k = 1; k <= 5; k++) {
		od += smoke(p + u.sun_dir.xyz * (0.2 * world() * f32(k)), false);
	}
	return exp(-od * 0.2 * DENSITY * u.sun_color.w);
}

// What gets through the smoke from `p` toward `dir`, the noise included: the small shadows between
// the billows (a shot's own light only: six more noise lookups per step).
fn billow_transmittance(p: vec3f, dir: vec3f, reach: f32, growth: f32) -> f32 {
	// Six steps, each `growth` times the last: the near ones find the billows, the far ones the bulk.
	var od = 0.0;
	var at = 0.0;
	var step = reach * world();
	for (var k = 0; k < 6; k++) {
		at += step;
		od += smoke(p + dir * at, true) * step;
		step *= growth;
	}
	return exp(-od * DENSITY / world() * u.sun_color.w);
}

@vertex
fn vs_fullscreen(@builtin(vertex_index) i: u32) -> @builtin(position) vec4f {
	return vec4f(f32(i & 1u) * 4.0 - 1.0, f32(i >> 1u) * 4.0 - 1.0, 0.0, 1.0);
}

struct March {
	@location(0) color: vec4f,  // premultiplied light, alpha
	// x: where the smoke is along the ray (its mean depth), for the reprojection. y: the scene's
	// distance this ray marched up to, for the upsample.
	@location(1) dist: vec2f,
}

// The screen position (pixels, full resolution) a march texel stands for: the centre of the
// scale × scale pixels it covers.
fn march_centre(texel: vec2f, full: vec2f) -> vec2f {
	let s = u.box_min.w;
	return min(texel * s + 0.5 * s, full - 0.5);
}

@fragment
fn fs_march(@builtin(position) frag: vec4f) -> March {
	let full = vec2f(textureDimensions(depth_tex));
	let centre = march_centre(floor(frag.xy), full);
	let uv = centre / full;
	let origin = u.camera.xyz;
	let dir = normalize(unproject(uv, 1.0, u.inv_view_proj) - origin);
	let scene = length(unproject(uv, textureLoad(depth_tex, vec2i(centre), 0), u.inv_view_proj) - origin);
	if (i32(u.stage.x) == 4) {
		// Stage 4, a shot's shadow pass: no smoke, only how much of the sun reaches the ground (y = 0)
		// through it, as a grey. The video lays it on a filmed ground.
		var shade = March(vec4f(0.0), vec2f(scene));
		if (dir.y < -1e-4) {
			let reach = -origin.y / dir.y;
			let ground = origin + dir * reach;
			let step = 0.036 * world();
			var od = 0.0;
			for (var k = 0; k < 110; k++) {
				od += smoke(ground + u.sun_dir.xyz * (step * (f32(k) + 0.5)), true);
			}
			shade.color = vec4f(vec3f(exp(-4.0 * od * step * DENSITY / world() * u.sun_color.w)), 1.0);  // the game's shadow is nearly solid
			shade.dist.x = reach;
		}
		return shade;
	}
	let box = ray_box(origin, dir, u.box_min.xyz, u.box_max.xyz);
	let t_end = min(box.y, scene);
	var t = max(box.x, 0.0);
	var out = March(vec4f(0.0), vec2f(scene));
	if (t_end <= t) {
		return out;
	}
	t += STEP * select(0.5, ray_jitter(frag.xy, u.misc.z), u.misc.y > 0.0);

	let phase = phase_hg(dot(dir, u.sun_dir.xyz), 0.3);
	let fade = u.sun_color.w;
	var transmittance = 1.0;
	var light = vec3f(0.0);
	var dist_sum = 0.0;
	let stage = i32(u.stage.x);
	for (var i = 0; i < MAX_STEPS && t < t_end; i++) {
		let p = origin + dir * t;
		let d = smoke(p, stage == 0);
		if (stage == 1) {
			if (d > 0.001) {
				out.color = vec4f(FLAT, 1.0);
				out.dist.x = t;
				return out;
			}
			t += STEP;
			continue;
		}
		if (d > 0.001) {
			let step_t = exp(-d * DENSITY / world() * fade * STEP);
			var lit = vec3f(0.0);
			if (stage != 2) {
				if (u.amb_sky.w > 0.0) {
					// The sky's light where the sky is seen from, the ground's bounce near the ground.
					let high = smoothstep(0.0, u.amb_sky.w, p.y);
					let sky = u.amb_sky.rgb * billow_transmittance(p, vec3f(0.0, 1.0, 0.0), 0.08, 1.25) * mix(0.4, 1.0, high);
					var ground = u.amb_ground.rgb * (1.0 - high);
					var sun = u.sun_color.rgb;
					if (u.street.w > 0.0) {
						let foot = p - u.sun_dir.xyz * (p.y / max(u.sun_dir.y, 0.05));
						sun *= 1.0 - smoothstep(u.street.x - u.street.y, u.street.x + u.street.y, foot.x);
						let shade = smoothstep(u.street.x - 3.0 * u.street.y, u.street.x + 3.0 * u.street.y, p.x);
						ground *= mix(vec3f(1.0), vec3f(0.72, 0.95, 1.3) * u.street.z, shade);
					}
					lit = ALBEDO * (sun * billow_transmittance(p, u.sun_dir.xyz, 0.12, 1.6) * phase + sky + ground + u.amb_ground.w);
				} else {
					lit = ALBEDO * (u.sun_color.rgb * sun_transmittance(p) * phase + AMBIENT);
				}
			}
			let w = transmittance * (1.0 - step_t);
			light += w * lit;
			dist_sum += w * t;
			transmittance *= step_t;
			if (transmittance < 0.01) {
				break;
			}
			t += STEP;
		} else {
			t += STEP * 2.0;  // empty: stride over it
		}
	}
	out.color = vec4f(light, 1.0 - transmittance);
	if (out.color.a > 0.001) {
		out.dist.x = dist_sum / out.color.a;
	}
	return out;
}

struct Upsampled {
	color: vec4f,
	dist: f32,
}

// The march's result at this screen pixel (nearest-depth upsampling). The 2×2 march texels around
// it are blended bilinearly when each marched up to about this pixel's own depth. At a wall's edge
// they don't: there the texel whose depth is nearest to this pixel's is taken alone, so a wall
// doesn't get the smoke seen past its edge, nor the floor behind it lose the smoke in front.
fn upsample(frag: vec2f, scene: f32) -> Upsampled {
	let s = u.box_min.w;
	let low = vec2i(textureDimensions(march_tex));
	let lc = frag / s - 0.5;  // in march texels, 0 at the first texel's centre
	let base = vec2i(floor(lc));
	let f = lc - floor(lc);
	var blend = Upsampled(vec4f(0.0), 0.0);
	var nearest = blend;
	var best = 1e30;
	var edge = false;
	let tolerance = 0.05 * scene + 0.05;
	for (var k = 0; k < 4; k++) {
		let o = vec2i(k & 1, k >> 1);
		let texel = clamp(base + o, vec2i(0), low - 1);
		let c = textureLoad(march_tex, texel, 0);
		let d = textureLoad(dist_tex, texel, 0).xy;
		let w = select(1.0 - f.x, f.x, o.x == 1) * select(1.0 - f.y, f.y, o.y == 1);
		blend.color += w * c;
		blend.dist += w * d.x;
		let miss = abs(d.y - scene);
		edge = edge || miss > tolerance;
		if (miss < best) {
			best = miss;
			nearest = Upsampled(c, d.x);
		}
	}
	if (edge) {
		return nearest;
	}
	return blend;
}

struct Resolve {
	@location(0) screen: vec4f,  // tonemapped, premultiplied, blended over the level
	@location(1) history: vec4f,  // linear, next frame's history
}

// The temporal blend that stands in for Godot's TAA: last frame's result, found by reprojecting
// the smoke's mean depth, clamped to this frame's 3×3 neighbourhood (so a moving smoke doesn't
// ghost), mixed with this frame at BLEND.
@fragment
fn fs_resolve(@builtin(position) frag: vec4f) -> Resolve {
	let full = vec2f(textureDimensions(depth_tex));
	let low = vec2i(textureDimensions(march_tex));
	let uv = frag.xy / full;
	let origin = u.camera.xyz;
	let dir = normalize(unproject(uv, 1.0, u.inv_view_proj) - origin);
	let scene = length(unproject(uv, textureLoad(depth_tex, vec2i(frag.xy), 0), u.inv_view_proj) - origin);
	let up = upsample(frag.xy, scene);
	let cur = up.color;
	// The clamp's neighbourhood: the 3×3 march texels around this pixel's.
	let px = clamp(vec2i(floor(frag.xy / u.box_min.w)), vec2i(0), low - 1);
	var lo = cur;
	var hi = cur;
	for (var k = 0; k < 9; k++) {
		let s = textureLoad(march_tex, clamp(px + vec2i(k % 3 - 1, k / 3 - 1), vec2i(0), low - 1), 0);
		lo = min(lo, s);
		hi = max(hi, s);
	}
	var c = cur;
	if (u.misc.w > 0.0) {
		let p = origin + dir * up.dist;
		let prev = u.prev_view_proj * vec4f(p, 1.0);
		let puv = vec2f(prev.x, -prev.y) / prev.w * 0.5 + 0.5;
		if (prev.w > 0.0 && all(puv >= vec2f(0.0)) && all(puv <= vec2f(1.0))) {
			let h = textureSampleLevel(history_tex, clamped, puv, 0.0);
			c = mix(clamp(h, lo, hi), cur, BLEND);
		}
	}
	var out: Resolve;
	out.history = c;
	out.screen = vec4f(tonemap(c.rgb / max(c.a, 1e-4)) * c.a, c.a);
	return out;
}
