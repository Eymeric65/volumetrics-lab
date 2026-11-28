// A wavy forest floor (heights from noise on a square grid), trees and standing stones on it,
// the glowing wisps over the stones, and the little mesh toolkit they and the hero are built with.
// Port of ground-fog/ground.gd and game.gd's _build_night.
import { makeNoise3, rng } from '../common/math.js';

export const SIZE = 64;  // metres, centred on the origin
export const STEP = 0.5;  // metres between height samples
export const SAMPLES = SIZE / STEP + 1;  // per side
const AMPLITUDE = 1.8;
const TREE_COUNT = 70;
const SEED = 7;

export const srgb = (c) => c.map((x) => x ** 2.2);  // colours are given as Godot's, sRGB
export const rotX = (v, a) => {
	const c = Math.cos(a), s = Math.sin(a);
	return [v[0], v[1] * c - v[2] * s, v[1] * s + v[2] * c];
};
export const rotY = (v, a) => {
	const c = Math.cos(a), s = Math.sin(a);
	return [v[0] * c + v[2] * s, v[1], -v[0] * s + v[2] * c];
};

export class World {
	constructor() {
		const noise = makeNoise3(SEED);
		this.heights = new Float32Array(SAMPLES * SAMPLES);
		for (let z = 0; z < SAMPLES; z++)
			for (let x = 0; x < SAMPLES; x++) {
				const px = x * STEP - SIZE / 2, pz = z * STEP - SIZE / 2;
				// rolling mounds plus a gentle swell
				this.heights[z * SAMPLES + x] = AMPLITUDE * noise(px * 0.03, 0.5, pz * 0.03) + 0.3 * Math.sin(px * 0.45) * Math.sin(pz * 0.35);
			}
		this.trunks = [];  // colliders: {x, z, r}
		this.stones = [];  // {x, z, yaw, hx, hz}
		this.wisps = [];
		this.props = new Mesh();
		this._scatter();
	}

	// Bilinear, as the mesh between its vertices (frame.wgsl's ground() is the same).
	heightAt(x, z) {
		const gx = Math.min(Math.max((x + SIZE / 2) / STEP, 0), SAMPLES - 1.001);
		const gz = Math.min(Math.max((z + SIZE / 2) / STEP, 0), SAMPLES - 1.001);
		const ix = Math.floor(gx), iz = Math.floor(gz), fx = gx - ix, fz = gz - iz;
		const h = this.heights, i = iz * SAMPLES + ix;
		const a = h[i] + (h[i + 1] - h[i]) * fx;
		const b = h[i + SAMPLES] + (h[i + SAMPLES + 1] - h[i + SAMPLES]) * fx;
		return a + (b - a) * fz;
	}

	// Pushes a vertical capsule of radius r at p (xz, in place) out of the trunks and stones:
	// what Godot's collision shapes did. All are taller than a jump, so heights are ignored.
	pushOut(p, r) {
		for (const t of this.trunks) {
			const dx = p[0] - t.x, dz = p[2] - t.z, d = Math.hypot(dx, dz), min = t.r + r;
			if (d < min && d > 1e-6) {
				p[0] += dx / d * (min - d);
				p[2] += dz / d * (min - d);
			}
		}
		for (const s of this.stones) {
			const l = rotY([p[0] - s.x, 0, p[2] - s.z], s.yaw);  // into the stone's frame
			const cx = Math.min(Math.max(l[0], -s.hx), s.hx), cz = Math.min(Math.max(l[2], -s.hz), s.hz);
			let dx = l[0] - cx, dz = l[2] - cz, d = Math.hypot(dx, dz);
			if (d >= r) continue;
			if (d < 1e-6) {  // inside: out through the nearest side
				const ox = s.hx - Math.abs(l[0]), oz = s.hz - Math.abs(l[2]);
				[dx, dz, d] = ox < oz ? [Math.sign(l[0]) || 1, 0, -ox] : [0, Math.sign(l[2]) || 1, -oz];
			} else {
				dx /= d;
				dz /= d;
			}
			l[0] += dx * (r - d);
			l[2] += dz * (r - d);
			const w = rotY(l, -s.yaw);
			p[0] = s.x + w[0];
			p[2] = s.z + w[2];
		}
	}

	_scatter() {
		const random = rng(SEED);
		const bark = [0.09, 0.07, 0.06], leaves = [0.04, 0.09, 0.06], stone = [0.22, 0.23, 0.25];
		while (this.trunks.length < TREE_COUNT) {
			const x = random.range(-1, 1) * (SIZE / 2 - 2), z = random.range(-1, 1) * (SIZE / 2 - 2);
			if (Math.hypot(x, z) < 12) continue;  // the clearing with the stones stays open
			const r = random.range(0.2, 0.45), h = random.range(7, 12);
			const base = this.heightAt(x, z) - 0.3;
			this.props.add(cylinder(r * 0.7, r, h), bark, (p) => [p[0] + x, p[1] + base + h / 2, p[2] + z]);
			const crown = random.range(2, 3.5);
			this.props.add(sphere(crown, crown * 2.6), leaves, (p) => [p[0] + x, p[1] + base + h - 0.5, p[2] + z]);
			this.trunks.push({ x, z, r });
		}
		for (let i = 0; i < 7; i++) {  // a ring of standing stones around the clearing
			const a = 2 * Math.PI * i / 7, x = Math.cos(a) * 8.5, z = Math.sin(a) * 8.5;
			const size = [0.9, 2.6 + 0.4 * Math.sin(i * 2.3), 0.5];
			const y = this.heightAt(x, z) - 0.2 + size[1] / 2;
			this.props.add(box(...size), stone, (p) => { const q = rotY(p, -a); return [q[0] + x, q[1] + y, q[2] + z]; }, (n) => rotY(n, -a));
			this.stones.push({ x, z, yaw: -a, hx: size[0] / 2, hz: size[2] / 2 });
		}
		for (let i = 0; i < 3; i++) {  // glowing wisps over the stones (lit in frame.wgsl's shade)
			const a = 2 * Math.PI * (i + 0.5) / 3, x = Math.cos(a) * 8.5, z = Math.sin(a) * 8.5;
			const at = [x, this.heightAt(x, z) + 3.2, z];
			this.wisps.push(at);
			this.props.add(sphere(0.12, 0.24), [0.4, 0.9, 0.8], (p) => [p[0] + at[0], p[1] + at[1], p[2] + at[2]], undefined, 4);
		}
	}
}

// Vertex data for the lit objects: position, normal, linear colour, emission (10 floats).
export class Mesh {
	constructor() {
		this.data = [];
		this.index = [];
	}
	add(part, color, place = (p) => p, turn = (n) => n, emit = 0) {
		const base = this.data.length / 10, c = srgb(color);
		part.p.forEach((p, i) => this.data.push(...place(p), ...turn(part.n[i]), ...c, emit));
		for (const k of part.i) this.index.push(base + k);
	}
}

// A profile [radius, y, normal radius, normal y] turned around Y: cylinders, spheres, capsules.
function lathe(profile, seg = 12) {
	const part = { p: [], n: [], i: [] };
	for (const [r, y, nr, ny] of profile)
		for (let k = 0; k <= seg; k++) {
			const a = 2 * Math.PI * k / seg, c = Math.cos(a), s = Math.sin(a);
			part.p.push([r * c, y, r * s]);
			part.n.push([nr * c, ny, nr * s]);
		}
	for (let j = 0; j < profile.length - 1; j++)
		for (let k = 0; k < seg; k++) {
			const i = j * (seg + 1) + k, below = i + seg + 1;
			part.i.push(i, i + 1, below, i + 1, below + 1, below);
		}
	return part;
}

// Along Y, centred, capped (Godot's CylinderMesh).
export function cylinder(top, bottom, h) {
	const side = Math.atan2(bottom - top, h);
	const [nr, ny] = [Math.cos(side), Math.sin(side)];
	return lathe([[0, h / 2, 0, 1], [top, h / 2, 0, 1], [top, h / 2, nr, ny], [bottom, -h / 2, nr, ny], [bottom, -h / 2, 0, -1], [0, -h / 2, 0, -1]]);
}

// Radius r, height h: an ellipsoid when h != 2r (Godot's SphereMesh).
export function sphere(r, h, rings = 8) {
	const a = h / 2, profile = [];
	for (let k = 0; k <= rings; k++) {
		const t = Math.PI * k / rings, s = Math.sin(t), c = Math.cos(t), l = Math.hypot(s * a, c * r);
		profile.push([r * s, a * c, s * a / l, c * r / l]);
	}
	return lathe(profile);
}

// Total height h (Godot 4's CapsuleMesh): two hemispheres apart by h - 2r.
export function capsule(r, h, rings = 8) {
	const profile = [];
	for (let k = 0; k <= rings; k++) {
		const t = Math.PI * k / rings, s = Math.sin(t), c = Math.cos(t);
		const y = (k <= rings / 2 ? 1 : -1) * (h / 2 - r);
		profile.push([r * s, y + r * c, s, c]);
		if (k === rings / 2) profile.push([r, -y, 1, 0]);  // the straight middle
	}
	return lathe(profile);
}

export function box(sx, sy, sz) {
	const part = { p: [], n: [], i: [] };
	for (let axis = 0; axis < 3; axis++)
		for (const sign of [-1, 1]) {
			const n = [0, 0, 0], u = [0, 0, 0], v = [0, 0, 0];
			n[axis] = sign;
			u[(axis + 1) % 3] = 1;
			v[(axis + 2) % 3] = 1;
			const base = part.p.length;
			for (const [a, b] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) {
				part.p.push([0, 1, 2].map((k) => (n[k] + u[k] * a + v[k] * b) * [sx, sy, sz][k] / 2));
				part.n.push(n);
			}
			part.i.push(base, base + 1, base + 2, base, base + 2, base + 3);
		}
	return part;
}

// Triangles of an n × n vertex grid (row-major), as the floor and the fog sheets use.
export function grid(n) {
	const index = new Uint32Array((n - 1) * (n - 1) * 6);
	let k = 0;
	for (let z = 0; z < n - 1; z++)
		for (let x = 0; x < n - 1; x++) {
			const i = z * n + x;
			index.set([i, i + 1, i + n, i + 1, i + n + 1, i + n], k);
			k += 6;
		}
	return index;
}

// The edges of a triangle list, each once: the line-list index for the wireframe (K), since
// WebGPU has no line polygon mode.
export function edges(index) {
	const seen = new Set(), out = [];
	for (let t = 0; t < index.length; t += 3)
		for (let k = 0; k < 3; k++) {
			const a = index[t + k], b = index[t + (k + 1) % 3];
			const key = Math.min(a, b) * 2 ** 26 + Math.max(a, b);
			if (!seen.has(key)) {
				seen.add(key);
				out.push(a, b);
			}
		}
	return new Uint32Array(out);
}
