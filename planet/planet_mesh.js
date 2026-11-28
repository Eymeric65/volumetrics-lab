// The tiny moon: a cube sphere pushed out along its normals by a height field (2.5D terrain on a
// sphere): soft hills and a few craters, pastel vertex colours. Centred on the origin.
import { rng, makeNoise3, normalize, dot, cross, sub, scale, smoothstep, lerp3 } from '../common/math.js';

export class Planet {
	constructor({ radius = 40, faceCells = 96, hills = 1.6, craterCount = 22, seed = 7 } = {}) {
		Object.assign(this, { radius, faceCells, hills, seed });
		this.noise = makeNoise3(seed);
		const r = rng(seed);
		this.craters = [];  // [unit centre, angular radius]
		for (let i = 0; i < craterCount; i++) {
			const d = normalize([r.normal(), r.normal(), r.normal()]);
			const size = i > 2 ? r.range(2, 9) : r.range(9, 13);
			this.craters.push([d, size / radius]);
		}
	}

	// Ground radius (distance from the centre) under the direction d.
	heightAt(d) {
		return this.radius + this.height(normalize(d))[0];
	}

	// [height above the radius, crater floor weight 0..1], d a unit vector.
	height(d) {
		const p = scale(d, this.radius * 0.045);  // the noise's frequency: features ~20 m
		let h = this.noise(p[0], p[1], p[2], 4) * this.hills;
		let floor = 0;
		for (const [c, ang] of this.craters) {
			const x = Math.acos(Math.min(1, Math.max(-1, dot(d, c)))) / ang;  // 1 at the rim
			if (x > 2) continue;
			const depth = ang * this.radius * 0.14;
			const bowl = depth * (x * x - 1);  // parabola, 0 at the rim
			const rim = depth * 0.35 * Math.exp(-(((x - 1) * 3) ** 2));
			h += (x < 1 ? Math.min(bowl, 0) : 0) + rim;
			floor = Math.max(floor, 1 - smoothstep(0.6, 1, x));
		}
		return [h, floor];
	}

	color(d, h, floor) {
		const plains = [0.5, 0.7, 0.55];  // mint
		const high = [0.85, 0.76, 0.6];  // cream
		const crater = [0.6, 0.52, 0.78];  // lilac
		const p = scale(d, this.radius * 0.135);
		const t = smoothstep(-0.3, 0.9, h + this.noise(p[0], p[1], p[2], 2) * 0.4);
		return lerp3(lerp3(plains, high, t), crater, floor);
	}

	// Interleaved float32 [position, normal, colour] and uint32 indices, triangles counter-clockwise
	// seen from outside (WebGPU's default front face).
	mesh() {
		const faces = [  // normal, u axis, v axis
			[[1, 0, 0], [0, 0, 1], [0, 1, 0]], [[-1, 0, 0], [0, 0, -1], [0, 1, 0]],
			[[0, 1, 0], [1, 0, 0], [0, 0, 1]], [[0, -1, 0], [1, 0, 0], [0, 0, -1]],
			[[0, 0, 1], [-1, 0, 0], [0, 1, 0]], [[0, 0, -1], [1, 0, 0], [0, 1, 0]],
		];
		const n = this.faceCells;
		const count = 6 * (n + 1) * (n + 1);
		const pos = new Float32Array(count * 3);
		const col = new Float32Array(count * 3);
		const twin = new Uint32Array(count);  // cube-edge vertices shared by two or three faces: one normal
		const weld = new Map();
		const index = [];
		let k = 0;
		for (const [f, u, v] of faces) {
			const base = k;
			for (let j = 0; j <= n; j++) {
				for (let i = 0; i <= n; i++, k++) {
					// tan warp: cells of even size on the sphere
					const a = Math.tan((i / n * 2 - 1) * Math.PI / 4);
					const b = Math.tan((j / n * 2 - 1) * Math.PI / 4);
					const d = normalize([f[0] + u[0] * a + v[0] * b, f[1] + u[1] * a + v[1] * b, f[2] + u[2] * a + v[2] * b]);
					const [h, floor] = this.height(d);
					pos.set(scale(d, this.radius + h), k * 3);
					col.set(this.color(d, h, floor), k * 3);
					twin[k] = k;
					if (i === 0 || j === 0 || i === n || j === n) {
						const key = d.map((x) => Math.round(x * 1e4)).join();
						twin[k] = weld.get(key) ?? k;
						weld.set(key, twin[k]);
					}
				}
			}
			for (let j = 0; j < n; j++) {
				for (let i = 0; i < n; i++) {
					const q = base + j * (n + 1) + i;
					for (const tri of [[q, q + 1, q + n + 2], [q, q + n + 2, q + n + 1]]) {
						if (dot(this.#faceNormal(pos, tri), this.#at(pos, tri[0])) < 0) tri.reverse();
						index.push(...tri);
					}
				}
			}
		}
		const nrm = new Float32Array(count * 3);
		for (let t = 0; t < index.length; t += 3) {
			const fn = this.#faceNormal(pos, [index[t], index[t + 1], index[t + 2]]);
			for (let c = 0; c < 3; c++) {
				const o = twin[index[t + c]] * 3;
				nrm[o] += fn[0]; nrm[o + 1] += fn[1]; nrm[o + 2] += fn[2];
			}
		}
		const vertices = new Float32Array(count * 9);
		for (let i = 0; i < count; i++) {
			const nn = normalize(this.#at(nrm, twin[i]));
			vertices.set(this.#at(pos, i), i * 9);
			vertices.set(nn, i * 9 + 3);
			vertices.set(this.#at(col, i), i * 9 + 6);
		}
		return { vertices, indices: new Uint32Array(index) };
	}

	#at(a, i) {
		return [a[i * 3], a[i * 3 + 1], a[i * 3 + 2]];
	}

	#faceNormal(pos, [a, b, c]) {
		const p0 = this.#at(pos, a);
		return cross(sub(this.#at(pos, b), p0), sub(this.#at(pos, c), p0));
	}
}
