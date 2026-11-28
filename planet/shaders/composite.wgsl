// The one full-screen pass: read the fine grid at each pixel's depth.
//   pixel = (scene + stars + sun disc) x transmittance + light scattered toward the camera
// The grid stores both at each slice's far edge, from the camera on. Then G's cell outlines,
// exposure, ACES, sRGB.
#include "common.wgsl"
#include "frame.wgsl"

@group(0) @binding(4) var linear_clamp: sampler;
@group(0) @binding(14) var scene: texture_2d<f32>;
@group(0) @binding(15) var depth: texture_depth_2d;
@group(0) @binding(16) var scatter: texture_3d<f32>;
@group(0) @binding(17) var transmittance_grid: texture_3d<f32>;

@vertex
fn vs(@builtin(vertex_index) i: u32) -> @builtin(position) vec4f {
	let p = vec2f(f32((i << 1u) & 2u), f32(i & 2u));  // one triangle over the screen
	return vec4f(p * 2.0 - 1.0, 0.0, 1.0);
}

fn hash(q: vec3f) -> f32 {
	var p = fract(q * vec3f(443.897, 441.423, 437.195));
	p += dot(p, p.yzx + 19.19);
	return fract((p.x + p.y) * p.z);
}

// Space: a few stars, two layers of random cells on the view sphere.
fn stars(d: vec3f) -> vec3f {
	var col = vec3f(0.004, 0.005, 0.012);
	for (var layer = 0; layer < 2; layer++) {
		let p = d * (180.0 + 170.0 * f32(layer));
		let cell = floor(p);
		let h = hash(cell);
		if (h > 0.93) {
			let centre = cell + 0.5 + (vec3f(hash(cell + 1.3), hash(cell + 2.7), hash(cell + 4.1)) - 0.5) * 0.6;
			let b = smoothstep(0.12, 0.0, length(p - centre)) * (h - 0.93) * 14.0;
			col += b * mix(vec3f(0.7, 0.8, 1.0), vec3f(1.0, 0.85, 0.7), hash(cell + 7.0));
		}
	}
	return col;
}

// 1 on the borders of the cells of a grid coordinate, about a pixel wide.
fn cell_lines(c: vec2f, fw: vec2f) -> f32 {
	let f = abs(fract(c + 0.5) - 0.5) / max(fw, vec2f(1e-5));
	return 1.0 - clamp(min(f.x, f.y), 0.0, 1.0);
}

fn aces(x: vec3f) -> vec3f {  // Narkowicz's fit
	return clamp(x * (2.51 * x + 0.03) / (x * (2.43 * x + 0.59) + 0.14), vec3f(0.0), vec3f(1.0));
}

@fragment
fn fs(@builtin(position) frag: vec4f) -> @location(0) vec4f {
	let size = vec2f(textureDimensions(scene));
	let px = vec2i(frag.xy);
	let uv = frag.xy / size;
	let z_buf = textureLoad(depth, px, 0);
	let sky = z_buf >= 1.0;
	var view = F.inv_proj * vec4f(uv.x * 2.0 - 1.0, 1.0 - uv.y * 2.0, z_buf, 1.0);
	let vpos = view.xyz / view.w;
	let t = select(length(vpos), P.cam_fwd.w, sky);
	let w = slice_w(t);
	// derivatives first: they need uniform control flow
	let grid_xy = uv * F.overlay.xy;
	let fw_xy = fwidth(grid_xy);
	let grid_z = vec2f(w * F.overlay.z);
	let fw_z = fwidth(grid_z);

	var col = textureLoad(scene, px, 0).rgb;
	let z = w * F.grid.z;
	let uvw = vec3f(uv, (z - 0.5) / F.grid.z);
	var s = vec3f(0.0);
	var tr = vec3f(1.0);
	if (F.grid.w > 0.0) {
		let k = clamp(z, 0.0, 1.0);  // the first slice fades in from the camera
		s = textureSampleLevel(scatter, linear_clamp, uvw, 0.0).rgb * k;
		tr = mix(vec3f(1.0), textureSampleLevel(transmittance_grid, linear_clamp, uvw, 0.0).rgb, k);
	}
	if (sky) {
		let d = normalize((F.inv_view * vec4f(vpos, 0.0)).xyz);
		// stars fade in a bright sky (the eye adapts), then the sun's disc; both dimmed below
		col = stars(d) * exp(-dot(s, vec3f(0.2126, 0.7152, 0.0722)) * 6.0);
		let c = dot(d, P.sun.xyz);
		col += vec3f(1.0, 0.96, 0.9) * P.planet.w * 12.0 * smoothstep(0.99955, 0.9997, c);
		col += vec3f(1.0, 0.9, 0.75) * P.planet.w * 0.02 * pow(max(c, 0.0), 400.0);
	}
	col = col * tr + s;
	if (F.overlay.x > 0.0) {
		var lines = cell_lines(grid_xy, fw_xy);
		if (!sky) { lines = max(lines, cell_lines(grid_z, fw_z)); }
		col = mix(col, vec3f(1.0, 0.45, 0.2) * 2.0, lines * 0.35);
	}
	return vec4f(pow(aces(col * F.misc.x), vec3f(1.0 / 2.2)), 1.0);
}
