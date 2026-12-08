// A tiny 2D fluid (Stam 2003, "Real-Time Fluid Dynamics for Games"; Harris, GPU Gems ch. 38) on a
// grid that scrolls with the player. state = (velocity.xy in m/s, fog density, pattern): density 1
// is undisturbed fog, the pattern is the fog's noise, carried by the flow and relaxing back to
// world_noise. The trunks and stones are solid cells (GPU Gems ch. 38, "Arbitrary Boundaries"):
// no flow into them, the pressure doesn't push through them, so the fog goes around.
// One entry point per stage, dispatched in this order each step:
//   obstacles   the distance to the nearest trunk or stone, per cell of this step's grid
//   curl        curl of the last velocity
//   advect      scroll, carry the state back along the flow, vorticity confinement (Fedkiw
//               2001: keeps the swirls the grid would smear out), splat the stick and the body,
//               damp the velocity, let the fog refill, slide along the obstacles
//   divergence  of the new velocity (and pressure reset)
//   jacobi      one Jacobi iteration of the pressure (run 20 times, a <-> b)
//   project     subtract the pressure gradient (the flow swirls instead of compressing), then add
//               the wave attack's outward rings, which must stay divergent to push the fog away;
//               no flow into the obstacles. In the wind mode, also thin the fog where the air is fast (F)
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
	obstacle_count: f32,
	unused: f32,
	mode: f32,  // what clears the fog (F): 0 erase, 1 wind, see sim.js's MODES
	wind_thin: f32,  // wind: how fast air faster than wind_calm thins the fog, per (m/s)² per second
	wind_calm: f32,  // wind: m/s the fog takes without thinning
	unused2: f32,
}

// In world metres. A trunk is a circle; a stone a box turned by `turn` (cos, sin) about Y.
struct Obstacle {
	shape: vec4f,  // centre x, z, then radius, 0 (trunk) or half sizes x, z (stone)
	turn: vec4f,  // cos, sin of the yaw, kind (0 trunk, 1 stone), unused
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
@group(0) @binding(10) var<storage, read> obstacles: array<Obstacle>;
@group(0) @binding(11) var solid_in: texture_2d<f32>;  // distance to the nearest obstacle, m (< 0 inside)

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

// The distance to the nearest obstacle at a cell of this step's grid (far: none past the border).
fn obstacle_distance(c: vec2i, size: vec2i) -> f32 {
	if (any(c < vec2i(0)) || any(c >= size)) {
		return 1e3;
	}
	return textureLoad(solid_in, c, 0).r;
}

fn is_solid(c: vec2i, size: vec2i) -> bool {
	return obstacle_distance(c, size) < 0.0;
}

// Open border: the pressure is 0 outside, so the fog can flow out. An obstacle's cell takes the
// pressure of the cell asking (no push through the wall: the gradient across it is 0).
fn pressure_at(c: vec2i, size: vec2i) -> f32 {
	if (any(c < vec2i(0)) || any(c >= size)) {
		return 0.0;
	}
	return textureLoad(pressure_in, c, 0).r;
}

fn pressure_beside(c: vec2i, centre: f32, size: vec2i) -> f32 {
	return select(pressure_at(c, size), centre, is_solid(c, size));
}

// Velocity of a neighbour for the divergence: an obstacle doesn't move.
fn flow_beside(c: vec2i, size: vec2i) -> vec2f {
	return select(velocity_at(c, size), vec2f(0.0), is_solid(c, size));
}

// Removes the part of the velocity going into an obstacle next to the cell (free slip: the fog
// slides along the wall).
fn slide(vel_in: vec2f, c: vec2i, size: vec2i) -> vec2f {
	var vel = vel_in;
	if (is_solid(c + vec2i(1, 0), size)) { vel.x = min(vel.x, 0.0); }
	if (is_solid(c - vec2i(1, 0), size)) { vel.x = max(vel.x, 0.0); }
	if (is_solid(c + vec2i(0, 1), size)) { vel.y = min(vel.y, 0.0); }
	if (is_solid(c - vec2i(0, 1), size)) { vel.y = max(vel.y, 0.0); }
	return vel;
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
fn obstacle_field(@builtin(global_invocation_id) id: vec3u) {
	let size = vec2i(textureDimensions(scalar_out));
	let c = cell_of(id, size);
	if (c.x < 0) { return; }
	let q = (vec2f(c) + p.origin + 0.5) * p.cell;  // the cell's centre, world x, z
	var d = 1e3;
	for (var i = 0; i < i32(p.obstacle_count); i++) {
		let o = obstacles[i];
		let rel = q - o.shape.xy;
		if (o.turn.z == 0.0) {
			d = min(d, length(rel) - o.shape.z);
		} else {  // into the stone's frame (world.js's rotY), then a box's distance
			let l = vec2f(rel.x * o.turn.x + rel.y * o.turn.y, -rel.x * o.turn.y + rel.y * o.turn.x);
			let e = abs(l) - o.shape.zw;
			d = min(d, length(max(e, vec2f(0.0))) + min(max(e.x, e.y), 0.0));
		}
	}
	textureStore(scalar_out, c, vec4f(d));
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
		if (p.mode == 0.0) {  // erase: the stick and the body wipe the fog away where they pass
			density -= k.push.w * w * p.dt * density;
		}
	}
	vel *= pow(p.damping, p.dt);
	density += (1.0 - density) * (1.0 - exp(-p.refill * p.dt));
	let pattern = mix(s.w, world_noise(q + p.origin), 1.0 - exp(-0.3 * p.refill * p.dt));
	if (is_solid(c, isize)) {  // inside a trunk or a stone: still, and full (no dip in the sheets)
		textureStore(state_out, c, vec4f(0.0, 0.0, 1.0, pattern));
		return;
	}
	textureStore(state_out, c, vec4f(slide(vel, c, isize), max(density, 0.0), pattern));
}

@compute @workgroup_size(8, 8)
fn divergence(@builtin(global_invocation_id) id: vec3u) {
	let size = vec2i(textureDimensions(state_in));
	let c = cell_of(id, size);
	if (c.x < 0) { return; }
	let dx = flow_beside(c + vec2i(1, 0), size).x - flow_beside(c - vec2i(1, 0), size).x;
	let dy = flow_beside(c + vec2i(0, 1), size).y - flow_beside(c - vec2i(0, 1), size).y;
	textureStore(scalar_out, c, vec4f(0.5 * (dx + dy) / p.cell));
	textureStore(pressure_reset, c, vec4f(0.0));
}

@compute @workgroup_size(8, 8)
fn jacobi(@builtin(global_invocation_id) id: vec3u) {
	let size = vec2i(textureDimensions(pressure_in));
	let c = cell_of(id, size);
	if (c.x < 0) { return; }
	let centre = textureLoad(pressure_in, c, 0).r;
	let sum = pressure_beside(c + vec2i(1, 0), centre, size) + pressure_beside(c - vec2i(1, 0), centre, size)
		+ pressure_beside(c + vec2i(0, 1), centre, size) + pressure_beside(c - vec2i(0, 1), centre, size);
	textureStore(scalar_out, c, vec4f(0.25 * (sum - textureLoad(divergence_in, c, 0).r * p.cell * p.cell)));
}

@compute @workgroup_size(8, 8)
fn project(@builtin(global_invocation_id) id: vec3u) {
	let size = vec2i(textureDimensions(state_in));
	let c = cell_of(id, size);
	if (c.x < 0) { return; }
	let s = textureLoad(state_in, c, 0);
	if (is_solid(c, size)) {
		textureStore(state_out, c, vec4f(0.0, 0.0, s.zw));
		return;
	}
	let centre = pressure_at(c, size);
	let gradient = vec2f(pressure_beside(c + vec2i(1, 0), centre, size) - pressure_beside(c - vec2i(1, 0), centre, size),
		pressure_beside(c + vec2i(0, 1), centre, size) - pressure_beside(c - vec2i(0, 1), centre, size));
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
	var density = s.z;
	if (p.mode == 1.0) {  // wind: fast air thins the fog (it mixes in the drier air above)
		let fast = max(length(vel) - p.wind_calm, 0.0);
		density *= exp(-p.wind_thin * fast * fast * p.dt);
	}
	textureStore(state_out, c, vec4f(slide(vel, c, size), density, s.w));
}
