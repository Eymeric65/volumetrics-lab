// The fine grid: the clouds in the camera's frustum, merged with the coarse air grid.
// `light`, one thread per froxel: cloud density, lit by a short march toward the sun.
// `integrate`, one thread per column: front to back, the air's light between two slices added
// behind the clouds already crossed; stores (light, transmittance) at each slice's far edge.
// The composite reads that at each pixel's depth.
#include "common.wgsl"

@group(0) @binding(1) var transmittance_lut: texture_2d<f32>;
@group(0) @binding(3) var noise: texture_3d<f32>;
@group(0) @binding(4) var linear_clamp: sampler;
@group(0) @binding(5) var linear_repeat: sampler;
@group(0) @binding(6) var froxels_out: texture_storage_3d<rgba16float, write>;  // lit scattering rgb, extinction a
@group(0) @binding(7) var history: texture_3d<f32>;  // last frame's froxels
@group(0) @binding(8) var air_scatter: texture_3d<f32>;
@group(0) @binding(9) var air_transmittance: texture_3d<f32>;
@group(0) @binding(10) var froxels_in: texture_3d<f32>;  // this frame's, for integrate
@group(0) @binding(11) var out_scatter: texture_storage_3d<rgba16float, write>;
@group(0) @binding(12) var out_transmittance: texture_storage_3d<rgba16float, write>;

const SUN_STEPS = 6;

fn light_point(p: vec3f, d: vec3f) -> vec4f {
	let r = length(p);
	if (P.cloud.w <= 0.0 || r < P.cloud.x || r > P.cloud.y) { return vec4f(0.0); }
	let thickness = P.cloud.y - P.cloud.x;
	let hfrac = (r - P.cloud.x) / thickness;
	let dens = cloud_density(noise, linear_repeat, p, hfrac, false);
	if (dens <= 0.0) { return vec4f(0.0); }
	// shadow: a few growing steps toward the sun, cheap density past the third
	var depth = 0.0;
	var step_len = P.cloud2.y;
	var q = p;
	for (var i = 0; i < SUN_STEPS; i++) {
		q += P.sun.xyz * step_len;
		let rq = length(q);
		if (rq > P.cloud.y) { break; }
		depth += cloud_density(noise, linear_repeat, q, (rq - P.cloud.x) / thickness, i > 2) * step_len;
		step_len *= 1.4;
	}
	let sigma = dens * P.cloud.w;
	let c = dot(d, P.sun.xyz);
	let sun = P.planet.w * sun_transmittance_to(transmittance_lut, linear_clamp, p, P.sun.xyz);
	// multiple scattering by octaves (Wrenninge 2013): each octave lighter, wider, less forward
	var lit = vec3f(0.0);
	var a = 1.0;
	var b = 1.0;
	var g = 1.0;
	let octaves = select(1, 3, P.ambient.w > 0.0);
	for (var i = 0; i < octaves; i++) {
		let phase = mix(phase_hg(c, -0.25 * g), phase_hg(c, 0.75 * g), 0.7);
		lit += sun * a * phase * exp(-depth * P.cloud.w * b);
		a *= 0.5;
		b *= 0.4;
		g *= 0.5;
	}
	let powder = 1.0 - exp(-2.0 * depth * P.cloud.w);  // Schneider's dark edges facing the sun
	lit *= mix(1.0, powder, 0.5) * 2.0;
	let day = smoothstep(-0.3, 0.4, dot(p / r, P.sun.xyz));
	let amb = P.ambient.rgb * P.planet.w * day * mix(0.4, 1.0, hfrac);
	return vec4f((lit + amb) * sigma, sigma);
}

// One froxel: a sample at a point jittered inside it, blended with what last frame's grid held
// at its centre (Hillaire 2015). Over a few frames each froxel converges to its average, so a
// cloud's edge is spread over the cells it crosses instead of snapping to them.
@compute @workgroup_size(8, 8, 1)
fn light(@builtin(global_invocation_id) id: vec3u) {
	let size = textureDimensions(froxels_out);
	if (any(id >= size)) { return; }
	let cell = vec3f(id) + 0.5;
	let jitter = fract(vec3f(0.7548777, 0.5698403, 0.6180340) * P.temporal.y) - 0.5;
	let s = (cell + jitter) / vec3f(size);
	let d = froxel_dir(s.xy);
	let now = light_point(P.cam_pos.xyz + d * slice_t(s.z), d);
	var result = now;
	if (P.temporal.z > 0.0) {
		let centre = cell / vec3f(size);
		let uvw = previous_grid_uvw(P.cam_pos.xyz + froxel_dir(centre.xy) * slice_t(centre.z));
		if (all(uvw >= vec3f(0.0)) && all(uvw <= vec3f(1.0))) {
			result = mix(now, textureSampleLevel(history, linear_clamp, uvw, 0.0), P.temporal.z);
		}
	}
	textureStore(froxels_out, id, result);
}

// The air grid at distance t: its slices store values at their far edges.
fn air_at(grid: texture_3d<f32>, uv: vec2f, t: f32, at_camera: vec4f) -> vec4f {
	let z = slice_w(t) * P.temporal.w;
	let v = textureSampleLevel(grid, linear_clamp, vec3f(uv, (z - 0.5) / P.temporal.w), 0.0);
	return select(v, mix(at_camera, v, z), z < 1.0);
}

@compute @workgroup_size(8, 8)
fn integrate(@builtin(global_invocation_id) id: vec3u) {
	let size = textureDimensions(froxels_in);
	if (any(id.xy >= size.xy)) { return; }
	let uv = (vec2f(id.xy) + 0.5) / vec2f(size.xy);
	var lum = vec3f(0.0);
	var clouds_t = 1.0;
	var air_prev = vec3f(0.0);
	var air_t_prev = vec3f(1.0);
	var t0 = slice_t(0.0);
	for (var z = 0u; z < size.z; z++) {
		let t1 = slice_t(f32(z + 1u) / f32(size.z));
		let air = air_at(air_scatter, uv, t1, vec4f(0.0)).rgb;
		let air_t = air_at(air_transmittance, uv, t1, vec4f(1.0)).rgb;
		let f = textureLoad(froxels_in, vec3u(id.xy, z), 0);
		let seg = exp(-f.a * (t1 - t0));
		var cloud_light = vec3f(0.0);
		if (f.a > 0.0) { cloud_light = (f.rgb - f.rgb * seg) / f.a; }
		lum += clouds_t * (max(air - air_prev, vec3f(0.0)) + sqrt(air_t * air_t_prev) * cloud_light);
		clouds_t *= seg;
		textureStore(out_scatter, vec3u(id.xy, z), vec4f(lum, 1.0));
		textureStore(out_transmittance, vec3u(id.xy, z), vec4f(air_t * clouds_t, 1.0));
		air_prev = air;
		air_t_prev = air_t;
		t0 = t1;
	}
}
