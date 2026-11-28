// Just enough vector and matrix math. Vectors are plain [x, y, z] arrays; matrices are
// column-major Float32Array(16), as WGSL reads them. Y is up, the camera looks down -Z.

export const add = (a, b) => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
export const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
export const scale = (a, k) => [a[0] * k, a[1] * k, a[2] * k];
export const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
export const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
export const length = (a) => Math.hypot(a[0], a[1], a[2]);
export const normalize = (a) => scale(a, 1 / (length(a) || 1));
export const lerp = (a, b, t) => a + (b - a) * t;
export const lerp3 = (a, b, t) => [lerp(a[0], b[0], t), lerp(a[1], b[1], t), lerp(a[2], b[2], t)];
export const clamp = (x, lo, hi) => Math.min(hi, Math.max(lo, x));
export const smoothstep = (a, b, x) => { const t = clamp((x - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); };

// Rotate v around the unit axis by angle (Rodrigues).
export function rotate(v, axis, angle) {
	const c = Math.cos(angle), s = Math.sin(angle);
	return add(add(scale(v, c), scale(cross(axis, v), s)), scale(axis, dot(axis, v) * (1 - c)));
}

// WebGPU clip space: depth 0 at the near plane, 1 at the far plane.
export function perspective(fovY, aspect, near, far) {
	const f = 1 / Math.tan(fovY / 2);
	const m = new Float32Array(16);
	m[0] = f / aspect;
	m[5] = f;
	m[10] = far / (near - far);
	m[11] = -1;
	m[14] = (near * far) / (near - far);
	return m;
}

// World -> view, from a camera position and its right / up / back axes (orthonormal).
export function viewMatrix(pos, right, up, back) {
	const m = new Float32Array(16);
	[right, up, back].forEach((a, i) => { m[i] = a[0]; m[4 + i] = a[1]; m[8 + i] = a[2]; });
	m[12] = -dot(right, pos);
	m[13] = -dot(up, pos);
	m[14] = -dot(back, pos);
	m[15] = 1;
	return m;
}

// The axes of a camera at `pos` looking at `target` (right, up, back).
export function lookAxes(pos, target, upHint = [0, 1, 0]) {
	const back = normalize(sub(pos, target));
	const right = normalize(cross(upHint, back));
	return [right, cross(back, right), back];
}

export function multiply(a, b) {
	const m = new Float32Array(16);
	for (let c = 0; c < 4; c++)
		for (let r = 0; r < 4; r++)
			m[c * 4 + r] = a[r] * b[c * 4] + a[4 + r] * b[c * 4 + 1] + a[8 + r] * b[c * 4 + 2] + a[12 + r] * b[c * 4 + 3];
	return m;
}

export function invert(m) {
	const a = m, o = new Float32Array(16);
	const b00 = a[0] * a[5] - a[1] * a[4], b01 = a[0] * a[6] - a[2] * a[4], b02 = a[0] * a[7] - a[3] * a[4];
	const b03 = a[1] * a[6] - a[2] * a[5], b04 = a[1] * a[7] - a[3] * a[5], b05 = a[2] * a[7] - a[3] * a[6];
	const b06 = a[8] * a[13] - a[9] * a[12], b07 = a[8] * a[14] - a[10] * a[12], b08 = a[8] * a[15] - a[11] * a[12];
	const b09 = a[9] * a[14] - a[10] * a[13], b10 = a[9] * a[15] - a[11] * a[13], b11 = a[10] * a[15] - a[11] * a[14];
	const d = 1 / (b00 * b11 - b01 * b10 + b02 * b09 + b03 * b08 - b04 * b07 + b05 * b06);
	o[0] = (a[5] * b11 - a[6] * b10 + a[7] * b09) * d;
	o[1] = (a[2] * b10 - a[1] * b11 - a[3] * b09) * d;
	o[2] = (a[13] * b05 - a[14] * b04 + a[15] * b03) * d;
	o[3] = (a[10] * b04 - a[9] * b05 - a[11] * b03) * d;
	o[4] = (a[6] * b08 - a[4] * b11 - a[7] * b07) * d;
	o[5] = (a[0] * b11 - a[2] * b08 + a[3] * b07) * d;
	o[6] = (a[14] * b02 - a[12] * b05 - a[15] * b01) * d;
	o[7] = (a[8] * b05 - a[10] * b02 + a[11] * b01) * d;
	o[8] = (a[4] * b10 - a[5] * b08 + a[7] * b06) * d;
	o[9] = (a[1] * b08 - a[0] * b10 - a[3] * b06) * d;
	o[10] = (a[12] * b04 - a[13] * b02 + a[15] * b00) * d;
	o[11] = (a[9] * b02 - a[8] * b04 - a[11] * b00) * d;
	o[12] = (a[5] * b07 - a[4] * b09 - a[6] * b06) * d;
	o[13] = (a[0] * b09 - a[1] * b07 + a[2] * b06) * d;
	o[14] = (a[13] * b01 - a[12] * b03 - a[14] * b00) * d;
	o[15] = (a[8] * b03 - a[9] * b01 + a[10] * b00) * d;
	return o;
}

// A small seeded random generator (mulberry32), for repeatable levels.
export function rng(seed) {
	let s = seed >>> 0;
	const next = () => {
		s = (s + 0x6d2b79f5) >>> 0;
		let t = s;
		t = Math.imul(t ^ (t >>> 15), t | 1);
		t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
		return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
	};
	next.range = (a, b) => a + (b - a) * next();
	next.normal = () => Math.sqrt(-2 * Math.log(1 - next())) * Math.cos(2 * Math.PI * next());
	return next;
}

// 3D simplex-like smooth value noise for CPU-side terrain (seeded, ~[-1, 1]).
export function makeNoise3(seed) {
	const r = rng(seed);
	const perm = new Uint8Array(512);
	const p = [...Array(256).keys()];
	for (let i = 255; i > 0; i--) { const j = Math.floor(r() * (i + 1)); [p[i], p[j]] = [p[j], p[i]]; }
	for (let i = 0; i < 512; i++) perm[i] = p[i & 255];
	const grad = (h, x, y, z) => {
		const u = h < 8 ? x : y, v = h < 4 ? y : h === 12 || h === 14 ? x : z;
		return ((h & 1) ? -u : u) + ((h & 2) ? -v : v);
	};
	const fade = (t) => t * t * t * (t * (t * 6 - 15) + 10);
	// Perlin's improved noise
	const noise = (x, y, z) => {
		const X = Math.floor(x) & 255, Y = Math.floor(y) & 255, Z = Math.floor(z) & 255;
		x -= Math.floor(x); y -= Math.floor(y); z -= Math.floor(z);
		const u = fade(x), v = fade(y), w = fade(z);
		const A = perm[X] + Y, AA = perm[A] + Z, AB = perm[A + 1] + Z, B = perm[X + 1] + Y, BA = perm[B] + Z, BB = perm[B + 1] + Z;
		return lerp(lerp(lerp(grad(perm[AA] & 15, x, y, z), grad(perm[BA] & 15, x - 1, y, z), u),
			lerp(grad(perm[AB] & 15, x, y - 1, z), grad(perm[BB] & 15, x - 1, y - 1, z), u), v),
			lerp(lerp(grad(perm[AA + 1] & 15, x, y, z - 1), grad(perm[BA + 1] & 15, x - 1, y, z - 1), u),
				lerp(grad(perm[AB + 1] & 15, x, y - 1, z - 1), grad(perm[BB + 1] & 15, x - 1, y - 1, z - 1), u), v), w);
	};
	// fractal sum, `octaves` layers
	return (x, y, z, octaves = 4) => {
		let sum = 0, amp = 1, freq = 1, norm = 0;
		for (let i = 0; i < octaves; i++) {
			sum += noise(x * freq, y * freq, z * freq) * amp;
			norm += amp;
			amp *= 0.5;
			freq *= 2;
		}
		return sum / norm;
	};
}
