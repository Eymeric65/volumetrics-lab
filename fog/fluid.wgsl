// A tiny 2D fluid (Stam 2003, "Real-Time Fluid Dynamics for Games"; Harris, GPU Gems ch. 38) on a
// grid that scrolls with the player. state = (velocity.xy in m/s, fog density, pattern): density 1
// is undisturbed fog, the pattern is the fog's noise, carried by the flow and relaxing back to
// world_noise. One entry point per stage, dispatched in this order each step:
//   curl        curl of the last velocity
//   advect      scroll, carry the state back along the flow, vorticity confinement (Fedkiw
//               2001: keeps the swirls the grid would smear out), splat the stick and the body,
//               damp the velocity, let the fog refill
//   divergence  of the new velocity (and pressure reset)
//   jacobi      one Jacobi iteration of the pressure (run 20 times, a <-> b)
//   project     subtract the pressure gradient (the flow swirls instead of compressing), then add
//               the wave attack's outward rings, which must stay divergent to push the fog away
// Port of ground-fog/fluid.glsl. Every stage reads sampled textures and writes another one (core
// WebGPU has no read-write rgba16float storage): state 0 -> 1 (advect) -> 0 (project).
#include "pattern.wgsl"

struct Params {
	shift: vec2f,  // cells the grid moved since the last step
	splat_count: f32,
	dt: f32,
	cell: f32,  // metres
	refill: f32,  // rate the density returns to 1, per second
	damping: f32,  // fraction of the velocity kept after one second
	vorticity: f32,  // confinement strength
	origin: vec2f,  // world cell of grid cell (0, 0)
}

// In grid cells (cell (i, j) is at (i, j)), velocities in m/s.
struct Splat {
	seg: vec4f,  // segment a.xy -> b.xy swept this step
	push: vec4f,  // velocity.xy imparted, radius, carve (density removed per second)
	ring: vec4f,  // outward speed, ring radius, ring width, unused
}

@group(0) @binding(0) var<uniform> p: Params;
@group(0) @binding(1) var<storage, read> splats: array<Splat>;
@group(0) @binding(2) var state_in: texture_2d<f32>;
@group(0) @binding(3) var smp: sampler;
@group(0) @binding(4) var curl_in: texture_2d<f32>;
@group(0) @binding(5) var state_out: texture_storage_2d<rgba16float, write>;
@group(0) @binding(6) var scalar_out: texture_storage_2d<r32float, write>;  // curl, divergence, pressure
@group(0) @binding(7) var pressure_in: texture_2d<f32>;
@group(0) @binding(8) var divergence_in: texture_2d<f32>;
@group(0) @binding(9) var pressure_reset: texture_storage_2d<r32float, write>;

// The previous state at a (fractional) cell position of the previous grid; outside it, cells
// scroll in still, full of fog, with the world's pattern.
fn sample_state(pos: vec2f, size: vec2f) -> vec4f {
	if (any(pos < vec2f(-0.5)) || any(pos > size - 0.5)) {
		return vec4f(0.0, 0.0, 1.0, world_noise(pos + p.origin - p.shift));
	}
	return textureSampleLevel(state_in, smp, (pos + 0.5) / size, 0.0);
}

fn curl_at(c: vec2i, size: vec2i) -> f32 {
	return textureLoad(curl_in, clamp(c, vec2i(0), size - 1), 0).r;
}

fn velocity_at(c: vec2i, size: vec2i) -> vec2f {
	return textureLoad(state_in, clamp(c, vec2i(0), size - 1), 0).xy;
}

// Open border: the pressure is 0 outside, so the fog can flow out.
fn pressure_at(c: vec2i, size: vec2i) -> f32 {
	if (any(c < vec2i(0)) || any(c >= size)) {
		return 0.0;
	}
	return textureLoad(pressure_in, c, 0).r;
}

fn segment_distance(q: vec2f, a: vec2f, b: vec2f) -> f32 {
	let ab = b - a;
	let t = clamp(dot(q - a, ab) / max(dot(ab, ab), 1e-6), 0.0, 1.0);
	return length(q - a - ab * t);
}

// The cell of this invocation, or none past the grid.
fn cell_of(id: vec3u, size: vec2i) -> vec2i {
	let c = vec2i(id.xy);
	return select(vec2i(-1), c, all(c < size));
}

@compute @workgroup_size(8, 8)
fn curl(@builtin(global_invocation_id) id: vec3u) {
	let size = vec2i(textureDimensions(state_in));
	let c = cell_of(id, size);
	if (c.x < 0) { return; }
	let dvy = velocity_at(c + vec2i(1, 0), size).y - velocity_at(c - vec2i(1, 0), size).y;
	let dvx = velocity_at(c + vec2i(0, 1), size).x - velocity_at(c - vec2i(0, 1), size).x;
	textureStore(scalar_out, c, vec4f(0.5 * (dvy - dvx) / p.cell));
}

@compute @workgroup_size(8, 8)
fn advect(@builtin(global_invocation_id) id: vec3u) {
	let isize = vec2i(textureDimensions(state_in));
	let c = cell_of(id, isize);
	if (c.x < 0) { return; }
	let size = vec2f(isize);
	let src = vec2f(c) + p.shift;  // this cell in the previous grid
	var vel = sample_state(src, size).xy;
	let s = sample_state(src - vel * p.dt / p.cell, size);  // semi-Lagrangian back-trace
	vel = s.xy;
	var density = s.z;
	let o = c + vec2i(p.shift);  // the confinement force, from the last step's curl
	let eta = vec2f(abs(curl_at(o + vec2i(1, 0), isize)) - abs(curl_at(o - vec2i(1, 0), isize)),
		abs(curl_at(o + vec2i(0, 1), isize)) - abs(curl_at(o - vec2i(0, 1), isize)));
	let n = eta / (length(eta) + 1e-5);
	vel += p.dt * p.vorticity * p.cell * curl_at(o, isize) * vec2f(n.y, -n.x);
	let q = vec2f(c);
	for (var i = 0; i < i32(p.splat_count); i++) {
		let k = splats[i];
		let d = segment_distance(q, k.seg.xy, k.seg.zw);
		let w = exp(-(d * d) / (k.push.z * k.push.z));
		vel = mix(vel, k.push.xy, w);  // the stick drags the air along
		density -= k.push.w * w * p.dt * density;
	}
	vel *= pow(p.damping, p.dt);
	density += (1.0 - density) * (1.0 - exp(-p.refill * p.dt));
	let pattern = mix(s.w, world_noise(q + p.origin), 1.0 - exp(-0.3 * p.refill * p.dt));
	textureStore(state_out, c, vec4f(vel, max(density, 0.0), pattern));
}

@compute @workgroup_size(8, 8)
fn divergence(@builtin(global_invocation_id) id: vec3u) {
	let size = vec2i(textureDimensions(state_in));
	let c = cell_of(id, size);
	if (c.x < 0) { return; }
	let dx = velocity_at(c + vec2i(1, 0), size).x - velocity_at(c - vec2i(1, 0), size).x;
	let dy = velocity_at(c + vec2i(0, 1), size).y - velocity_at(c - vec2i(0, 1), size).y;
	textureStore(scalar_out, c, vec4f(0.5 * (dx + dy) / p.cell));
	textureStore(pressure_reset, c, vec4f(0.0));
}

@compute @workgroup_size(8, 8)
fn jacobi(@builtin(global_invocation_id) id: vec3u) {
	let size = vec2i(textureDimensions(pressure_in));
	let c = cell_of(id, size);
	if (c.x < 0) { return; }
	let sum = pressure_at(c + vec2i(1, 0), size) + pressure_at(c - vec2i(1, 0), size)
		+ pressure_at(c + vec2i(0, 1), size) + pressure_at(c - vec2i(0, 1), size);
	textureStore(scalar_out, c, vec4f(0.25 * (sum - textureLoad(divergence_in, c, 0).r * p.cell * p.cell)));
}

@compute @workgroup_size(8, 8)
fn project(@builtin(global_invocation_id) id: vec3u) {
	let size = vec2i(textureDimensions(state_in));
	let c = cell_of(id, size);
	if (c.x < 0) { return; }
	let s = textureLoad(state_in, c, 0);
	let gradient = vec2f(pressure_at(c + vec2i(1, 0), size) - pressure_at(c - vec2i(1, 0), size),
		pressure_at(c + vec2i(0, 1), size) - pressure_at(c - vec2i(0, 1), size));
	var vel = s.xy - 0.5 * gradient / p.cell;
	let q = vec2f(c);
	for (var i = 0; i < i32(p.splat_count); i++) {
		let k = splats[i];
		if (k.ring.x == 0.0) {
			continue;
		}
		let out_dir = q - k.seg.xy;
		let d = length(out_dir);
		let x = (d - k.ring.y) / k.ring.z;
		let w = exp(-x * x);
		vel = mix(vel, out_dir / max(d, 1e-3) * k.ring.x, w);
	}
	textureStore(state_out, c, vec4f(vel, s.zw));
}
