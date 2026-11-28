// The coarse grid: the atmosphere in the camera's frustum. One thread per column marches its
// slices front to back and stores, at each slice's far edge, the light scattered toward the
// camera so far and the transmittance so far (Hillaire 2020's aerial-perspective volume).
#include "common.wgsl"

@group(0) @binding(1) var transmittance_lut: texture_2d<f32>;
@group(0) @binding(2) var ms_lut: texture_2d<f32>;
@group(0) @binding(3) var noise: texture_3d<f32>;
@group(0) @binding(4) var linear_clamp: sampler;
@group(0) @binding(5) var linear_repeat: sampler;
@group(0) @binding(6) var air_scatter: texture_storage_3d<rgba16float, write>;
@group(0) @binding(7) var air_transmittance: texture_storage_3d<rgba16float, write>;

const SUBSTEPS = 4;

@compute @workgroup_size(8, 8)
fn main(@builtin(global_invocation_id) id: vec3u) {
	let size = textureDimensions(air_scatter);
	if (any(id.xy >= size.xy)) { return; }
	let o = P.cam_pos.xyz;
	let d = froxel_dir((vec2f(id.xy) + 0.5) / vec2f(size.xy));
	let c = dot(d, P.sun.xyz);
	let phase_r = phase_rayleigh(c);
	let phase_m = phase_hg(c, P.mie.w);
	var lum = vec3f(0.0);
	var trans = vec3f(1.0);
	var t0 = slice_t(0.0);
	for (var z = 0u; z < size.z; z++) {
		let t1 = slice_t(f32(z + 1u) / f32(size.z));
		if (P.sun.w > 0.0) {  // air off: an empty grid
			let dt = (t1 - t0) / f32(SUBSTEPS);
			for (var i = 0; i < SUBSTEPS; i++) {
				let p = o + d * (t0 + (f32(i) + 0.5) * dt);
				let m = medium_at(p);
				if (m.extinction.g <= 0.0) { continue; }
				let lit = sun_transmittance_to(transmittance_lut, linear_clamp, p, P.sun.xyz) * cloud_shadow(noise, linear_repeat, p);
				let s = P.planet.w * (lit * (m.rayleigh * phase_r + m.mie * phase_m)
					+ multiple_scattering(ms_lut, linear_clamp, p) * m.scattering);
				let seg = exp(-m.extinction * dt);
				lum += trans * (s - s * seg) / m.extinction;  // energy-conserving (Hillaire 2015)
				trans *= seg;
			}
		}
		textureStore(air_scatter, vec3u(id.xy, z), vec4f(lum, 1.0));
		textureStore(air_transmittance, vec3u(id.xy, z), vec4f(trans, 1.0));
		t0 = t1;
	}
}
