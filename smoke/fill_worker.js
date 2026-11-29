// The fill (port of SmokeGrid._run_fill / _march): floods a volume budget from a point, nearest
// cells first, then gives each smoke cell its depth from the smoke's open edge. Runs on a Web
// Worker (Godot: a WorkerThreadPool task); the main thread imports fill() too, for the blocking
// fills of the tests.

// The shapes a smoke can be given instead of its round one. Each is negative inside, for a point
// in the shape's own units: y up, the origin where the shape stands. It grows from that origin, so
// what the smoke takes is the shape seen from there: the heart's hollow flanks are filled in.
export const SHAPES = {
	cube: (x, y, z) => Math.max(Math.abs(x) - 0.5, Math.abs(y - 0.5) - 0.5, Math.abs(z) - 0.5),
	// Base radius 0.5, apex at y = 1.
	cone: (x, y, z) => Math.max(-y, Math.hypot(x, z) - 0.5 * (1 - y)),
	// The sextic heart (x² + 9/4 z² + u² - 1)³ = (x² + 9/80 z²) u³, on its tip, facing +z.
	heart: (x, y, z) => {
		const u = y - 1, a = x * x + 2.25 * z * z + u * u - 1;
		return a * a * a - (x * x + 0.1125 * z * z) * u * u * u;
	},
};
const SHAPE_RADIUS = 2.6;  // none of them reaches further from its origin

// `solid` is the worker's own copy of the map. Returns the arrival distance per cell, the smoke
// cells in fill order, and the RG8 texture: R distance to the open edge / edgeRange,
// G arrival / maxArrival. With a `shape` (a key of SHAPES) the budget goes to the cells the
// smallest such shape holds instead of the nearest ones (shapeFlood).
export function fill({ seed, volume, shape, solid: map, dims, origin, cell, edgeRange }) {
	const t0 = performance.now();
	const [nx, ny, nz] = dims;
	const index = (c) => c[0] + nx * (c[1] + ny * c[2]);
	const inside = (c) => c[0] > 0 && c[1] > 0 && c[2] > 0 && c[0] < nx - 1 && c[1] < ny - 1 && c[2] < nz - 1;
	const budget = Math.round(volume / cell ** 3);
	const start = seed.map((v, k) => Math.floor((v - origin[k]) / cell));
	while (inside(start) && map[index(start)]) start[1]++;
	let blocked = map, from = seed;
	if (shape && inside(start)) {
		// A shaped smoke stands on the floor under the landing point, and grows from there.
		while (!map[index(start) - nx]) start[1]--;
		const floor = origin[1] + start[1] * cell;
		from = [seed[0], floor + 0.5 * cell, seed[2]];
		// Its cells are chosen first; the march below then only measures the way to each of them.
		blocked = shapeFlood(SHAPES[shape], [seed[0], floor, seed[2]], index(start), map, budget, dims, origin, cell);
	}
	let flood = { out: new Float32Array(0), order: new Int32Array(0) };
	if (inside(start)) {
		// The first cells get their exact distance to the landing point, the march does the rest.
		const seeds = [], dists = [];
		for (let dz = -2; dz <= 2; dz++) for (let dy = -2; dy <= 2; dy++) for (let dx = -2; dx <= 2; dx++) {
			const c = [start[0] + dx, start[1] + dy, start[2] + dz];
			const d = Math.hypot(...c.map((v, k) => origin[k] + (v + 0.5) * cell - from[k]));
			if (inside(c) && !blocked[index(c)] && d <= 2 * cell) {
				seeds.push(index(c));
				dists.push(d);
			}
		}
		flood = march(blocked, seeds, dists, budget, Infinity, dims, cell);
	}
	const { order, out: dist } = flood;
	const last = order.length ? Math.max(dist[order[order.length - 1]], cell) : cell;

	// Distance to the open edge: marched inward from the smoke cells that touch free air.
	const notSmoke = new Uint8Array(map.length).fill(1);
	for (const i of order) notSmoke[i] = 0;
	const edgeSeeds = [], edgeDists = [];
	const axes = [1, -1, nx, -nx, nx * ny, -nx * ny];
	for (const i of order) {
		if (axes.some((a) => notSmoke[i + a] && !map[i + a])) {
			edgeSeeds.push(i);
			edgeDists.push(0.5 * cell);
		}
	}
	const edge = march(notSmoke, edgeSeeds, edgeDists, order.length, edgeRange, dims, cell).out;

	const rg = new Uint8Array(map.length * 2);
	const arrivalScale = 255 / last;
	// The smoke cells' bounds, in cells: the march only runs inside them (volume.js).
	const lo = [nx, ny, nz], hi = [-1, -1, -1];
	for (const i of order) {
		const e = edge[i];
		rg[i * 2] = e < 0 ? 255 : Math.floor(Math.min(e / edgeRange, 1) * 255);
		rg[i * 2 + 1] = Math.floor(dist[i] * arrivalScale);
		const c = [i % nx, Math.floor(i / nx) % ny, Math.floor(i / (nx * ny))];
		for (let k = 0; k < 3; k++) {
			if (c[k] < lo[k]) lo[k] = c[k];
			if (c[k] > hi[k]) hi[k] = c[k];
		}
	}
	// World bounds: the lowest cell's min corner to the highest cell's max corner. null: no smoke.
	const box = order.length ? [lo.map((v, k) => origin[k] + v * cell), hi.map((v, k) => origin[k] + (v + 1) * cell)] : null;
	return { arrival: dist, filled: order, maxArrival: last, sealed: order.length < budget, rg, box, ms: performance.now() - t0 };
}

// The cells of a shaped smoke: from `start`, always the reachable cell that the smallest shape
// holds (gauge), until `budget` cells are taken. In the open that is the shape itself, at the size
// that holds the budget. Where the map is in the way the smoke still spends all of it: it takes
// the passage it needs, a tunnel however far out of the shape, and goes on beyond.
// Returns the march's mask: 0 on the cells taken, 1 everywhere else.
function shapeFlood(f, at, start, map, budget, dims, origin, cell) {
	const [nx, ny] = dims;
	const blocked = new Uint8Array(map.length).fill(1);
	const seen = new Uint8Array(map.length);
	const heap = new MinHeap();
	heap.push(0, start);
	seen[start] = 1;
	for (let count = 0; heap.size && count < budget; count++) {
		const i = heap.pop();
		blocked[i] = 0;
		for (const step of [1, -1, nx, -nx, nx * ny, -nx * ny]) {
			const j = i + step;
			if (map[j] || seen[j]) continue;
			seen[j] = 1;
			const c = [j % nx, Math.floor(j / nx) % ny, Math.floor(j / (nx * ny))];
			heap.push(gauge(f, ...c.map((v, k) => origin[k] + (v + 0.5) * cell - at[k])), j);
		}
	}
	return blocked;
}

// The size (metres per unit) at which the shape `f`, growing from its origin, first holds the
// point (x, y, z), metres from that origin. A point no size reaches (under the floor the shape
// stands on) costs more than any that one does, the nearest first.
function gauge(f, x, y, z) {
	const r = Math.hypot(x, y, z);
	const inside = (d) => f(x / r * d, y / r * d, z / r * d) < 0;
	// The furthest point of the shape on the ray from its origin through the point: walked in
	// from outside, then bisected.
	const step = SHAPE_RADIUS / 64;
	for (let d = SHAPE_RADIUS; d > 0; d -= step) {
		if (!inside(d)) continue;
		let lo = d, hi = d + step;
		for (let k = 0; k < 16; k++) {
			const mid = 0.5 * (lo + hi);
			if (inside(mid)) lo = mid;
			else hi = mid;
		}
		return r / lo;
	}
	return 1e6 + r;
}

// Fast marching (first-order eikonal): the distance from `seeds` through the cells where
// `blocked` is 0, nearest first, until `maxCells` are reached or the distance passes `maxDist`.
// Unlike a graph search over neighbours it measures straight-line distance, so a front in open
// space is a sphere, not a polyhedron. Six neighbours: no slipping through corners.
// Returns {out: distance per cell (-1 = not reached), order: the cells reached, in order}.
function march(blocked, seeds, seedDists, maxCells, maxDist, dims, h) {
	const n = blocked.length;
	const out = new Float32Array(n).fill(-1);
	const best = new Float32Array(n).fill(Infinity);
	const heap = new MinHeap();
	seeds.forEach((s, k) => {
		best[s] = seedDists[k];
		heap.push(seedDists[k], s);
	});
	const order = new Int32Array(Math.min(maxCells, n));
	let count = 0;
	const sx = 1, sy = dims[0], sz = dims[0] * dims[1];
	const steps = [sx, -sx, sy, -sy, sz, -sz];
	// The smaller reached one of two neighbours (Infinity if neither).
	const near = (u, v) => (u >= 0 ? (v >= 0 && v < u ? v : u) : v >= 0 ? v : Infinity);
	while (heap.size && count < maxCells) {
		const dist = heap.cost[0];
		const i = heap.pop();
		if (out[i] >= 0) continue;
		if (dist > maxDist) break;
		out[i] = dist;
		order[count++] = i;
		for (const step of steps) {
			const j = i + step;
			if (blocked[j] || out[j] >= 0) continue;
			// The smallest reached neighbour on each axis, sorted a <= b <= c.
			let a = near(out[j - sx], out[j + sx]);
			let b = near(out[j - sy], out[j + sy]);
			let c = near(out[j - sz], out[j + sz]);
			if (a > b) [a, b] = [b, a];
			if (b > c) [b, c] = [c, b];
			if (a > b) [a, b] = [b, a];
			// Solve |grad T| = 1 with 1, 2, then 3 axes, keeping the first that is consistent.
			let t = a + h;
			if (t > b) {
				t = 0.5 * (a + b + Math.sqrt(2 * h * h - (a - b) * (a - b)));
				if (t > c) {
					const sum = a + b + c;
					t = (sum + Math.sqrt(sum * sum - 3 * (a * a + b * b + c * c - h * h))) / 3;
				}
			}
			if (t < best[j]) {
				best[j] = t;
				heap.push(t, j);
			}
		}
	}
	return { out, order: order.slice(0, count) };
}

// Binary min-heap of (cost, cell).
class MinHeap {
	cost = [];
	cell = [];
	get size() {
		return this.cell.length;
	}
	push(cost, i) {
		let k = this.cost.length;
		while (k > 0) {
			const parent = (k - 1) >> 1;
			if (this.cost[parent] <= cost) break;
			this.cost[k] = this.cost[parent];
			this.cell[k] = this.cell[parent];
			k = parent;
		}
		this.cost[k] = cost;
		this.cell[k] = i;
	}
	pop() {
		const top = this.cell[0];
		const lastCost = this.cost.pop();
		const lastCell = this.cell.pop();
		const n = this.cost.length;
		if (n === 0) return top;
		let k = 0;
		for (;;) {
			let child = 2 * k + 1;
			if (child >= n) break;
			if (child + 1 < n && this.cost[child + 1] < this.cost[child]) child++;
			if (this.cost[child] >= lastCost) break;
			this.cost[k] = this.cost[child];
			this.cell[k] = this.cell[child];
			k = child;
		}
		this.cost[k] = lastCost;
		this.cell[k] = lastCell;
		return top;
	}
}

if (typeof WorkerGlobalScope !== 'undefined' && self instanceof WorkerGlobalScope) {
	self.onmessage = (e) => {
		const r = fill(e.data);
		self.postMessage(r, [r.arrival.buffer, r.filled.buffer, r.rg.buffer]);
	};
}
