// The opaque world: the sky, the forest floor (with the sim draped on it, T), the lit props and
// the hero; then the tone mapping to the canvas. All in linear HDR until `post`.
#include "frame.wgsl"
#include "pattern.wgsl"

@group(0) @binding(5) var hdr: texture_2d<f32>;
@group(0) @binding(6) var solid_tex: texture_2d<f32>;  // the sim's obstacles, distance in m (< 0 inside)

struct Full {
	@builtin(position) pos: vec4f,
}

@vertex
fn full_vs(@builtin(vertex_index) i: u32) -> Full {
	let uv = vec2f(f32((i << 1u) & 2u), f32(i & 2u));
	return Full(vec4f(uv * 2.0 - 1.0, 0.0, 1.0));
}

@fragment
fn sky_fs(v: Full) -> @location(0) vec4f {
	let ndc = vec2f(v.pos.x / frame.screen.x * 2.0 - 1.0, 1.0 - v.pos.y / frame.screen.y * 2.0);
	let far = frame.inv_view_proj * vec4f(ndc, 1.0, 1.0);
	return vec4f(sky(normalize(far.xyz / far.w - frame.cam.xyz)), 1.0);
}

struct Floor {
	@builtin(position) pos: vec4f,
	@location(0) world: vec3f,
	@location(1) normal: vec3f,
}

// One vertex per height sample; the normal from its neighbours (Godot's generate_normals).
@vertex
fn floor_vs(@builtin(vertex_index) i: u32) -> Floor {
	let x = i % GROUND_SAMPLES;
	let z = i / GROUND_SAMPLES;
	let world = vec3f(f32(x) * GROUND_STEP + GROUND_MIN, heights[i], f32(z) * GROUND_STEP + GROUND_MIN);
	let n = vec3f(height(max(x, 1u) - 1u, z) - height(x + 1u, z), 2.0 * GROUND_STEP, height(x, max(z, 1u) - 1u) - height(x, z + 1u));
	return Floor(frame.view_proj * vec4f(world, 1.0), world, normalize(n));
}

// Dark moss to dead leaves (ground.gd's noise texture), or the sim: red / blue velocity x / z,
// green density, faint lines on the cells (sim_ground.gdshader).
@fragment
fn floor_fs(v: Floor) -> @location(0) vec4f {
	let x = v.world.xz * 1.5;
	let n = (value_noise(x) * 4.0 + value_noise(x * 2.1) * 2.0 + value_noise(x * 4.3)) / 7.0;
	let albedo = mix(srgb(vec3f(0.05, 0.07, 0.04)), srgb(vec3f(0.16, 0.13, 0.08)), smoothstep(0.25, 0.75, n));
	let uv = (v.world.xz - frame.sim.xy) / frame.sim.z;
	let cells = uv * frame.sim.z / frame.sim.w;
	let g = abs(fract(cells) - 0.5) / fwidth(cells);  // before any branch: derivatives
	if (frame.flags.x > 0.0 && all(uv >= vec2f(0.0)) && all(uv <= vec2f(1.0))) {
		let s = textureSampleLevel(sim_tex, smp, uv, 0.0);
		let vel = clamp(s.xy / 5.0, vec2f(-1.0), vec2f(1.0));  // 5 m/s at full colour
		var color = vec3f(0.5 + 0.5 * vel.x, 0.75 * clamp(s.z, 0.0, 1.3), 0.5 + 0.5 * vel.y);
		let size = vec2f(textureDimensions(solid_tex));
		if (textureLoad(solid_tex, vec2i(clamp(uv * size, vec2f(0.0), size - 1.0)), 0).r < 0.0) {
			color = vec3f(0.05);  // a trunk or a stone: a wall for the sim
		}
		color *= mix(0.8, 1.0, clamp(min(g.x, g.y) - 0.5, 0.0, 1.0));
		return vec4f(color, 1.0);  // unshaded, linear as Godot's ALBEDO
	}
	return vec4f(shade(v.world, normalize(v.normal), albedo), 1.0);
}

struct Lit {
	@builtin(position) pos: vec4f,
	@location(0) world: vec3f,
	@location(1) normal: vec3f,
	@location(2) color: vec4f,  // linear albedo, emission
}

// The props and the hero: their vertices are already in world space (world.js's Mesh).
@vertex
fn lit_vs(@location(0) p: vec3f, @location(1) n: vec3f, @location(2) color: vec4f) -> Lit {
	return Lit(frame.view_proj * vec4f(p, 1.0), p, n, color);
}

@fragment
fn lit_fs(v: Lit) -> @location(0) vec4f {
	return vec4f(shade(v.world, normalize(v.normal), v.color.rgb) + v.color.rgb * v.color.a, 1.0);
}

// AgX (Troy Sobotka's, minimal fit by bwrensch), as game.gd's TONE_MAPPER_AGX.
fn agx(c: vec3f) -> vec3f {
	let inset = mat3x3f(0.842479, 0.0423282, 0.0423757, 0.0784336, 0.878469, 0.0784336, 0.0792237, 0.0791661, 0.879143);
	let outset = mat3x3f(1.19688, -0.0528969, -0.0529716, -0.0980209, 1.15190, -0.0980435, -0.0990297, -0.0989612, 1.15107);
	var x = clamp(log2(inset * max(c, vec3f(1e-10))), vec3f(-12.47393), vec3f(4.026069));
	x = (x + 12.47393) / 16.5;
	let x2 = x * x;
	let x4 = x2 * x2;
	x = 15.5 * x4 * x2 - 40.14 * x4 * x + 31.96 * x4 - 6.868 * x2 * x + 0.4298 * x2 + 0.1191 * x - 0.00232;
	return clamp(outset * x, vec3f(0.0), vec3f(1.0));  // already display-encoded
}

@fragment
fn post_fs(v: Full) -> @location(0) vec4f {
	return vec4f(agx(textureLoad(hdr, vec2i(v.pos.xy), 0).rgb * frame.screen.z), 1.0);
}
