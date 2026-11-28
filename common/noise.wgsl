// One tileable 3D noise volume, written once at startup (replaces Godot's NoiseTexture3D):
//   r  Perlin fBm, 4 cells across the tile, 4 octaves
//   g  Worley fBm inverted (1 at the cell centres: billows), 4 / 8 / 16 cells
//   b  Worley fBm inverted, finer: 8 / 16 / 32 cells
//   a  Perlin fBm, finer: 8 cells, 3 octaves
// Every lattice wraps at its period, so the texture tiles with repeat sampling.

@group(0) @binding(0) var out: texture_storage_3d<rgba8unorm, write>;

fn hash3(p: vec3u) -> vec3f {
	var v = p * vec3u(1664525u, 1013904223u, 22695477u) + vec3u(1013904223u, 1664525u, 2891336453u);
	v.x += v.y * v.z; v.y += v.z * v.x; v.z += v.x * v.y;
	v ^= v >> vec3u(16u);
	v.x += v.y * v.z; v.y += v.z * v.x; v.z += v.x * v.y;
	return vec3f(v & vec3u(0xffffu)) / 65535.0;
}

fn wrap(c: vec3i, period: i32) -> vec3u {
	return vec3u(((c % period) + period) % period);
}

// Gradient noise in about [-1, 1], period `period` cells over p in [0, period).
fn perlin(p: vec3f, period: i32) -> f32 {
	let i = vec3i(floor(p));
	let f = fract(p);
	let u = f * f * f * (f * (f * 6.0 - 15.0) + 10.0);
	var corners: array<f32, 8>;
	for (var k = 0; k < 8; k++) {
		let o = vec3i(k & 1, (k >> 1) & 1, (k >> 2) & 1);
		let g = normalize(hash3(wrap(i + o, period)) * 2.0 - 1.0);
		corners[k] = dot(g, f - vec3f(o));
	}
	let x0 = mix(mix(corners[0], corners[1], u.x), mix(corners[2], corners[3], u.x), u.y);
	let x1 = mix(mix(corners[4], corners[5], u.x), mix(corners[6], corners[7], u.x), u.y);
	return mix(x0, x1, u.z) * 1.6;
}

// Distance to the nearest feature point, one point per cell, about [0, 1].
fn worley(p: vec3f, period: i32) -> f32 {
	let i = vec3i(floor(p));
	var d = 1e9;
	for (var z = -1; z <= 1; z++) {
		for (var y = -1; y <= 1; y++) {
			for (var x = -1; x <= 1; x++) {
				let c = i + vec3i(x, y, z);
				let q = vec3f(c) + hash3(wrap(c, period));
				d = min(d, length(p - q));
			}
		}
	}
	return clamp(d, 0.0, 1.0);
}

fn perlin_fbm(uvw: vec3f, cells: i32, octaves: i32) -> f32 {
	var sum = 0.0;
	var amp = 0.5;
	var period = cells;
	for (var o = 0; o < octaves; o++) {
		sum += perlin(uvw * f32(period), period) * amp;
		amp *= 0.5;
		period *= 2;
	}
	return clamp(sum * 0.5 / (1.0 - amp * 2.0) * 1.4 + 0.5, 0.0, 1.0);
}

fn worley_fbm(uvw: vec3f, cells: i32) -> f32 {
	let a = worley(uvw * f32(cells), cells);
	let b = worley(uvw * f32(cells * 2), cells * 2);
	let c = worley(uvw * f32(cells * 4), cells * 4);
	return 1.0 - (a * 0.625 + b * 0.25 + c * 0.125);
}

@compute @workgroup_size(4, 4, 4)
fn main(@builtin(global_invocation_id) id: vec3u) {
	let size = textureDimensions(out);
	if (any(id >= size)) { return; }
	let uvw = (vec3f(id) + 0.5) / vec3f(size);
	textureStore(out, id, vec4f(perlin_fbm(uvw, 4, 4), worley_fbm(uvw, 4), worley_fbm(uvw, 8), perlin_fbm(uvw, 8, 3)));
}
