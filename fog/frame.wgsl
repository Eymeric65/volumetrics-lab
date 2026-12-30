// What every draw shares: the frame's uniforms, the ground's heights, the fluid sim's state, the
// night's lights (moon, sky ambient, the three wisps) and the sky colours.
struct Frame {
	view_proj: mat4x4f,
	inv_view_proj: mat4x4f,
	cam: vec4f,  // position, time
	sim: vec4f,  // the sim's corner x, z, size, cell (m)
	fog: vec4f,  // the sheets' centre x, z, opacity per sheet, sim on
	flags: vec4f,  // sim view (T), wireframe (K), near, far
	screen: vec4f,  // width, height, exposure, sheets shown
	wisps: array<vec4f, 3>,
	take: vec4f,  // what a shot changes: the sheets' drift (m/s), the fog's depth (m)
}

@group(0) @binding(0) var<uniform> frame: Frame;
@group(0) @binding(1) var<storage, read> heights: array<f32>;  // World.heights, row-major
@group(0) @binding(2) var sim_tex: texture_2d<f32>;  // velocity.xy, density, pattern
@group(0) @binding(3) var smp: sampler;

const GROUND_MIN = -32.0;
const GROUND_STEP = 0.5;
const GROUND_SAMPLES = 129u;

fn height(x: u32, z: u32) -> f32 {
	return heights[min(z, GROUND_SAMPLES - 1u) * GROUND_SAMPLES + min(x, GROUND_SAMPLES - 1u)];
}

// Bilinear, as World.heightAt.
fn ground(xz: vec2f) -> f32 {
	let g = clamp((xz - GROUND_MIN) / GROUND_STEP, vec2f(0.0), vec2f(f32(GROUND_SAMPLES) - 1.001));
	let i = vec2u(g);
	let f = g - vec2f(i);
	return mix(mix(height(i.x, i.y), height(i.x + 1u, i.y), f.x), mix(height(i.x, i.y + 1u), height(i.x + 1u, i.y + 1u), f.x), f.y);
}

// Distance along the view axis from a depth-buffer value (common/math.js's perspective).
fn view_distance(depth: f32) -> f32 {
	let near = frame.flags.z;
	let far = frame.flags.w;
	return near * far / (far + depth * (near - far));
}

fn srgb(c: vec3f) -> vec3f {
	return pow(c, vec3f(2.2));
}

// Godot's ProceduralSkyMaterial with game.gd's night colours, and the moon's glow.
const MOON_DIR = vec3f(0.41, 0.574, 0.709);  // toward the moon: rotation (-35°, 30°)
fn moon_color() -> vec3f {
	return srgb(vec3f(0.6, 0.7, 1.0)) * 0.6;
}

fn sky(dir: vec3f) -> vec3f {
	let top = srgb(vec3f(0.02, 0.03, 0.07));
	let horizon = srgb(vec3f(0.1, 0.13, 0.2));
	let bottom = srgb(vec3f(0.01, 0.01, 0.02));
	let v = acos(clamp(dir.y, -1.0, 1.0)) / (0.5 * 3.14159265);  // 0 up, 1 horizon, 2 down
	var c = mix(horizon, top, 1.0 - pow(min(v, 1.0), 1.0 / 0.15));  // sky_curve
	if (v > 1.0) {
		c = mix(horizon, bottom, 1.0 - pow(2.0 - v, 1.0 / 0.02));  // ground_curve
	}
	let a = acos(clamp(dot(dir, normalize(MOON_DIR)), -1.0, 1.0));
	let disc = 0.008;  // rad
	let glow = pow(clamp(1.0 - (a - disc) / (0.5236 - disc), 0.0, 1.0), 1.0 / 0.15);  // sun_angle_max 30°, sun_curve
	return mix(c, moon_color() * select(1.0, 4.0, a < disc), select(glow, 1.0, a < disc));
}

// Lambert from the moon and the wisps, plus the sky's ambient (Godot's light energies; its
// omni lights fade as a window over the range times 1 / distance).
fn shade(p: vec3f, n: vec3f, albedo: vec3f) -> vec3f {
	let ambient = 0.8 * 0.5 * (sky(vec3f(0.0, 1.0, 0.0)) + sky(normalize(vec3f(1.0, 0.1, 0.0))));
	var light = ambient + moon_color() * max(dot(n, normalize(MOON_DIR)), 0.0);
	let wisp = srgb(vec3f(0.4, 0.9, 0.8)) * 1.5;
	for (var i = 0; i < 3; i++) {
		let d = frame.wisps[i].xyz - p;
		let dist = length(d);
		var window = clamp(1.0 - pow(dist / 7.0, 4.0), 0.0, 1.0);
		window *= window;
		light += wisp * max(dot(n, d / dist), 0.0) * window / max(dist, 1e-4);
	}
	return albedo * light;
}
