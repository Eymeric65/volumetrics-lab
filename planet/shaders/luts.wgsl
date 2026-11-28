// The two atmosphere tables of Hillaire 2020, built once (and when a setting changes):
// `transmittance` 256 x 64 by (height, view zenith); `multiple_scattering` 32 x 32 by
// (sun zenith, height), from 64 directions around each texel.
#include "common.wgsl"

@group(0) @binding(1) var transmittance_out: texture_storage_2d<rgba16float, write>;
@group(0) @binding(2) var transmittance_lut: texture_2d<f32>;
@group(0) @binding(3) var ms_out: texture_storage_2d<rgba16float, write>;
@group(0) @binding(4) var linear_clamp: sampler;

const TRANSMITTANCE_STEPS = 40;
const MS_STEPS = 20;
const MS_DIRECTIONS = 8;  // 8 x 8 = 64

@compute @workgroup_size(8, 8)
fn transmittance(@builtin(global_invocation_id) id: vec3u) {
	let size = textureDimensions(transmittance_out);
	if (any(id.xy >= size)) { return; }
	let rmu = transmittance_r_mu((vec2f(id.xy) + 0.5) / vec2f(size));
	let o = vec3f(0.0, rmu.x, 0.0);
	let d = vec3f(sqrt(max(1.0 - rmu.y * rmu.y, 0.0)), rmu.y, 0.0);
	let len = ray_sphere(o, d, P.planet.y).y;
	let dt = len / f32(TRANSMITTANCE_STEPS);
	var depth = vec3f(0.0);
	for (var i = 0; i < TRANSMITTANCE_STEPS; i++) {
		depth += medium_at(o + d * (f32(i) + 0.5) * dt).extinction * dt;
	}
	textureStore(transmittance_out, id.xy, vec4f(exp(-depth), 1.0));
}

@compute @workgroup_size(8, 8)
fn multiple_scattering_table(@builtin(global_invocation_id) id: vec3u) {
	let size = textureDimensions(ms_out);
	if (any(id.xy >= size)) { return; }
	let uv = (vec2f(id.xy) + 0.5) / vec2f(size);
	let mu_s = uv.x * 2.0 - 1.0;
	let r = clamp(P.planet.x + uv.y * (P.planet.y - P.planet.x), P.planet.x + 0.01, P.planet.y - 0.01);
	let o = vec3f(0.0, r, 0.0);
	let sun = vec3f(sqrt(max(1.0 - mu_s * mu_s, 0.0)), mu_s, 0.0);
	var lum = vec3f(0.0);   // second order, isotropic phase
	var f_ms = vec3f(0.0);  // transfer: how much a unit of light scatters again
	for (var a = 0; a < MS_DIRECTIONS; a++) {
		for (var b = 0; b < MS_DIRECTIONS; b++) {
			let cos_t = 1.0 - 2.0 * (f32(a) + 0.5) / f32(MS_DIRECTIONS);
			let phi = 2.0 * PI * (f32(b) + 0.5) / f32(MS_DIRECTIONS);
			let sin_t = sqrt(1.0 - cos_t * cos_t);
			let d = vec3f(sin_t * cos(phi), cos_t, sin_t * sin(phi));
			let ground = ray_sphere(o, d, P.planet.x);
			let hits = ground.x < ground.y && ground.x > 0.0;
			let len = select(ray_sphere(o, d, P.planet.y).y, ground.x, hits);
			let dt = len / f32(MS_STEPS);
			var throughput = vec3f(1.0);
			for (var i = 0; i < MS_STEPS; i++) {
				let p = o + d * (f32(i) + 0.5) * dt;
				let m = medium_at(p);
				let seg = exp(-m.extinction * dt);
				let ext = max(m.extinction, vec3f(1e-6));
				let s = m.scattering * sun_transmittance_to(transmittance_lut, linear_clamp, p, sun) / (4.0 * PI);
				lum += throughput * (s - s * seg) / ext;
				f_ms += throughput * (m.scattering - m.scattering * seg) / ext;
				throughput *= seg;
			}
			if (hits) {
				let p = o + d * ground.x;
				lum += throughput * sun_transmittance_to(transmittance_lut, linear_clamp, p, sun) * max(dot(normalize(p), sun), 0.0) * P.ground.rgb / PI;
			}
		}
	}
	let count = f32(MS_DIRECTIONS * MS_DIRECTIONS);
	textureStore(ms_out, id.xy, vec4f(lum / count / max(1.0 - f_ms / count, vec3f(1e-3)), 1.0));
}
