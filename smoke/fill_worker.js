// The fill (port of SmokeGrid._run_fill / _march): floods a volume budget from a point, nearest
// cells first, then gives each smoke cell its depth from the smoke's open edge. Runs on a Web
// Worker (Godot: a WorkerThreadPool task); the main thread imports fill() too, for the blocking
// fills of the tests.

// `solid` is the worker's own copy of the map. Returns the arrival distance per cell, the smoke
// cells in fill order, and the RG8 texture: R distance to the open edge / edgeRange,
// G arrival / maxArrival.
export function fill({ seed, volume, rule, sources, solid: map, dims, origin, cell, edgeRange }) {
	const t0 = performance.now();
	const [nx, ny, nz] = dims;
	const index = (c) => c[0] + nx * (c[1] + ny * c[2]);
	const inside = (c) => c[0] > 0 && c[1] > 0 && c[2] > 0 && c[0] < nx - 1 && c[1] < ny - 1 && c[2] < nz - 1;
	// One smoke: the cells it takes from `blocked` (the map, plus the smokes before it), as march().
	const flood = (src, cells, blocked) => {
		const start = src.seed.map((v, k) => Math.floor((v - origin[k]) / cell));
		while (inside(start) && blocked[index(start)]) start[1]++;
		if (!inside(start)) return { out: new Float32Array(0), order: new Int32Array(0) };
		if (src.rule && src.rule !== 'march') {
			// The video's other rules (capture.js): the cost of a cell is no longer its distance.
			// A shape is measured from the landing point, on the floor of its cell.
			const foot = [src.seed[0], origin[1] + start[1] * cell, src.seed[2]];
			const centre = (i) => [i % nx, Math.floor(i / nx) % ny, Math.floor(i / (nx * ny))].map((v, k) => origin[k] + (v + 0.5) * cell - foot[k]);
			const cost = src.rule === 'graph' ? null : (i) => SHAPES[src.rule](...centre(i));
			return search(blocked, index(start), cost, cells, src.size ?? Infinity, dims, cell);
		}
		// The first cells get their exact distance to the landing point, the march does the rest.
		const seeds = [], dists = [];
		for (let dz = -2; dz <= 2; dz++) for (let dy = -2; dy <= 2; dy++) for (let dx = -2; dx <= 2; dx++) {
			const c = [start[0] + dx, start[1] + dy, start[2] + dz];
			const d = Math.hypot(...c.map((v, k) => origin[k] + (v + 0.5) * cell - src.seed[k]));
			if (inside(c) && !blocked[index(c)] && d <= 2 * cell) {
				seeds.push(index(c));
				dists.push(d);
			}
		}
		return march(blocked, seeds, dists, cells, Infinity, dims, cell);
	};
	const list = sources ?? [{ seed, volume, rule }];
	let budget = 0, dist = new Float32Array(0), order = new Int32Array(0), last = cell;
	let blocked = map;
	for (const src of list) {
		const cells = src.volume ? Math.round(src.volume / cell ** 3) : map.length;  // no volume: up to src.size
		const f = flood(src, cells, blocked);
		budget += src.volume ? cells : f.order.length;
		if (!f.order.length) continue;
		last = Math.max(last, f.out[f.order[f.order.length - 1]]);
		if (!order.length) ({ out: dist, order } = f);
		else {
			for (const i of f.order) dist[i] = f.out[i];
			const both = new Int32Array(order.length + f.order.length);
			both.set(order);
			both.set(f.order, order.length);
			order = both;
		}
		if (list.length > 1) {  // the next smoke fills around this one
			if (blocked === map) blocked = map.slice();
			for (const i of f.order) blocked[i] = 1;
		}
	}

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

// The rules the video tries before and after the march (capture.js). Lowest cost first, through
// face neighbours, until `maxCells` are reached or the cost passes `maxCost`.
// No `cost`: a plain breadth-first search, each step to a neighbour costs one cell. It measures a
// path along the grid's axes, so in open space the front is an octahedron: the "diamond".
// With `cost` (a function of the cell): a cell costs what its position says, or what its way in
// did if that was more, so the smoke takes the shape of the cost's level sets.
function search(blocked, start, cost, maxCells, maxCost, dims, h) {
	const out = new Float32Array(blocked.length).fill(-1);
	const queued = new Uint8Array(blocked.length);
	const heap = new MinHeap();
	const order = [];
	const steps = [1, -1, dims[0], -dims[0], dims[0] * dims[1], -dims[0] * dims[1]];
	heap.push(cost ? cost(start) : 0, start);
	queued[start] = 1;
	while (heap.size && order.length < maxCells) {
		const c = heap.cost[0];
		const i = heap.pop();
		if (c > maxCost) break;
		out[i] = c;
		order.push(i);
		for (const step of steps) {
			const j = i + step;
			if (blocked[j] || queued[j]) continue;
			queued[j] = 1;
			heap.push(cost ? Math.max(c, cost(j)) : c + h, j);
		}
	}
	return { out, order: Int32Array.from(order) };
}

// Shapes as costs: for a point (metres from the landing point on the floor, y up), the size the
// shape must have to reach it. Each grows from the ground, where the grenade landed.
const HEART_TILT = Math.tan(41.1 * Math.PI / 180);  // the tip's sides, tangent to the two lobes
const SHAPES = {
	// A low dome, as a smoke spreads on open ground: 1.9 times as wide as tall. Its radius.
	dome: (x, y, z) => Math.hypot(x, z, y * 1.9),
	// A mound with a flat top and steep sides, lobed, a little less deep (z) than wide, with a skirt along
	// the ground: a smoke that spread unevenly.
	lumps: (x, y, z) => (Math.hypot(x, z / 0.75) ** 3 + (Math.max(y, 0) * 1.62) ** 3) ** (1 / 3)
		/ ((1 + 0.13 * lobes(x * 1.1, y * 1.1, z * 1.1) + 0.07 * lobes(x * 2.6 + 7, y * 2.6, z * 2.6 + 3)) * (1 + 0.2 * Math.exp(-Math.max(y, 0) / 0.25))),
	// A cube standing on the ground: half its side.
	cube: (x, y, z) => Math.max(Math.abs(x), Math.abs(z), y / 2),
	// An upright cone, 1.6 times as tall as its base's radius: that radius.
	cone: (x, y, z) => Math.hypot(x, z) + Math.max(y, 0) / 1.6,
	// A heart standing on its tip, facing z: two discs of radius 0.5 centred 1.1 up and 0.5 to each
	// side, on a wedge from the tip. Rounded in depth (0.45 thick each way). Its size: 1 = 2 m wide.
	// The tip is 0.3 m under the floor: the smoke's noise eats that much of a thin point.
	heart: (x, y0, z) => {
		const y = y0 + 0.3, ax = Math.abs(x), r2 = ax * ax + y * y;
		let s = y >= HEART_TILT * ax ? Math.sqrt(r2) / 1.1 : Infinity;
		const pc = 0.5 * ax + 1.1 * y, disc = pc * pc - 1.21 * r2;  // the smallest s with |p / s - c| <= 0.5
		if (disc >= 0 && pc > 0) s = Math.min(s, (pc - Math.sqrt(disc)) / 1.21);
		return Math.hypot(s, z / 0.45);
	},
};

// Smooth value noise in -1..1, the same for a given point.
const hash = (i, j, k) => {
	let h = Math.imul(i, 374761393) + Math.imul(j, 668265263) + Math.imul(k, 2147483647);
	h = Math.imul(h ^ (h >>> 13), 1274126177);
	return ((h ^ (h >>> 16)) >>> 0) / 4294967295 * 2 - 1;
};
function lobes(x, y, z) {
	const i = Math.floor(x), j = Math.floor(y), k = Math.floor(z);
	const s = (t) => t * t * (3 - 2 * t), u = s(x - i), v = s(y - j), w = s(z - k);
	const mix = (a, b, t) => a + (b - a) * t;
	return mix(mix(mix(hash(i, j, k), hash(i + 1, j, k), u), mix(hash(i, j + 1, k), hash(i + 1, j + 1, k), u), v),
		mix(mix(hash(i, j, k + 1), hash(i + 1, j, k + 1), u), mix(hash(i, j + 1, k + 1), hash(i + 1, j + 1, k + 1), u), v), w);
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
