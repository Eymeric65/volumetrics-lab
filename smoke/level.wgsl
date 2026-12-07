// The test level: a sky gradient, the boxes lit by the sun (shadows by ray-box tests against the
// same boxes), and the debug voxels (unlit cubes, one instance per cell).
#include "raymarch.wgsl"

const MAX_BOXES = 32;

struct U {
	view_proj: mat4x4f,
	inv_view_proj: mat4x4f,
	camera: vec4f,  // w: box count
	sun_dir: vec4f,  // toward the sun; w: 1 = a chroma green sky (capture.js)
	boxes: array<vec4f, MAX_BOXES * 2>,  // min, max: what casts shadows
}

@group(0) @binding(0) var<uniform> u: U;

// Godot's ProceduralSkyMaterial defaults, in linear.
const SKY_TOP = vec3f(0.122, 0.174, 0.263);
const SKY_HORIZON = vec3f(0.375, 0.388, 0.406);
const GROUND = vec3f(0.033, 0.024, 0.016);
const ALBEDO = vec3f(0.26, 0.24, 0.21);  // (0.55, 0.53, 0.5) sRGB

struct Sky {
	@builtin(position) pos: vec4f,
	@location(0) uv: vec2f,
}

@vertex
fn vs_sky(@builtin(vertex_index) i: u32) -> Sky {
	let p = vec2f(f32(i & 1u) * 4.0 - 1.0, f32(i >> 1u) * 4.0 - 1.0);
	return Sky(vec4f(p, 0.0, 1.0), vec2f(p.x, -p.y) * 0.5 + 0.5);
}

@fragment
fn fs_sky(in: Sky) -> @location(0) vec4f {
	if (u.sun_dir.w > 0.5) {
		// The video's keyed shots, no sky: 1 chroma green; 2 black and 3 white, the pair a matte is
		// taken from (alpha = 1 - (white - black)).
		return vec4f(select(vec3f(0.0, 1.0, 0.0), vec3f(f32(u.sun_dir.w > 2.5)), u.sun_dir.w > 1.5), 1.0);
	}
	let dir = normalize(unproject(in.uv, 1.0, u.inv_view_proj) - u.camera.xyz);
	var c = select(mix(SKY_HORIZON, GROUND, pow(clamp(-dir.y * 4.0, 0.0, 1.0), 0.5)),
		mix(SKY_HORIZON, SKY_TOP, pow(clamp(dir.y, 0.0, 1.0), 0.6)), dir.y > 0.0);
	c += vec3f(8.0) * smoothstep(0.9995, 0.9998, dot(dir, u.sun_dir.xyz));
	return vec4f(tonemap(c), 1.0);
}

struct Box {
	@builtin(position) pos: vec4f,
	@location(0) world: vec3f,
	@location(1) normal: vec3f,
}

@vertex
fn vs_box(@location(0) pos: vec3f, @location(1) normal: vec3f) -> Box {
	return Box(u.view_proj * vec4f(pos, 1.0), pos, normal);
}

fn in_shadow(p: vec3f) -> bool {
	for (var i = 0; i < i32(u.camera.w); i++) {
		let t = ray_box(p, u.sun_dir.xyz, u.boxes[i * 2].xyz, u.boxes[i * 2 + 1].xyz);
		if (t.x < t.y && t.y > 0.0) {
			return true;
		}
	}
	return false;
}

@fragment
fn fs_box(in: Box) -> @location(0) vec4f {
	let n = in.normal;
	let ambient = mix(GROUND, SKY_TOP * 1.6, n.y * 0.5 + 0.5);
	var sun = max(dot(n, u.sun_dir.xyz), 0.0);
	if (sun > 0.0 && in_shadow(in.world + n * 0.002)) {
		sun = 0.0;
	}
	return vec4f(tonemap(ALBEDO * (sun + ambient)), 1.0);
}

struct Voxel {
	@builtin(position) pos: vec4f,
	@location(0) color: vec4f,
}

@vertex
fn vs_voxel(@location(0) pos: vec3f, @location(2) center: vec4f, @location(3) color: vec4f) -> Voxel {
	return Voxel(u.view_proj * vec4f(center.xyz + pos * center.w, 1.0), color);
}

@fragment
fn fs_voxel(in: Voxel) -> @location(0) vec4f {
	return in.color;
}

// The video's shots (capture.js): the cells as solid cubes, shaded by their faces and outlined,
// so a pile of them reads as cubes; and a box's edges (thin boxes) in one flat colour.
struct Cube {
	@builtin(position) pos: vec4f,
	@location(0) color: vec3f,
	@location(1) local: vec3f,  // in the cube, -0.5..0.5
}

@vertex
fn vs_cube(@location(0) pos: vec3f, @location(1) normal: vec3f, @location(2) center: vec4f, @location(3) color: vec4f) -> Cube {
	let shade = 0.45 + 0.55 * max(dot(normal, u.sun_dir.xyz), 0.0);
	return Cube(u.view_proj * vec4f(center.xyz + pos * center.w, 1.0), color.rgb * shade, pos);
}

@fragment
fn fs_cube(in: Cube) -> @location(0) vec4f {
	// On a face one coordinate is 0.5: the next largest says how near the face's border is.
	let a = abs(in.local);
	let second = a.x + a.y + a.z - max(a.x, max(a.y, a.z)) - min(a.x, min(a.y, a.z));
	return vec4f(in.color * mix(1.0, 0.55, smoothstep(0.42, 0.45, second)), 1.0);
}

@fragment
fn fs_edge(in: Box) -> @location(0) vec4f {
	return vec4f(1.0, 0.78, 0.2, 1.0);
}
