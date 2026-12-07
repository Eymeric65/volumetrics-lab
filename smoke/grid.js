// The smoke's world (port of smoke/smoke_grid.gd): a voxel grid fixed in world space, `origin`
// its min corner. bake() marks once the cells the map's boxes overlap (bakeBounds() redoes a
// region: the door). requestFill() floods a volume budget on a Web Worker and calls `onReady`
// once `texture` holds the result; fillNow() does the same, blocking (tests).
import { fill } from './fill_worker.js';

export class SmokeGrid {
	cell = 0.1;
	dims = [162, 82, 162];  // includes a one-cell solid border, so the fill never checks bounds
	origin = [-8.1, -0.1, -8.1];
	edgeRange = 1.0;  // depth over which the smoke thickens from an open edge (walls are not edges)
	arrival = new Float32Array(0);  // path length in metres from the seed, -1 where there is no smoke
	filled = new Int32Array(0);  // smoke cells in fill order
	maxArrival = 0;
	box = null;  // [min, max] world corners of the smoke cells, null when there are none
	sealed = false;  // the fill ran out of space before the budget was spent
	fillMs = 0;
	// The video's shots (capture.js): another rule than the fast march for which cells fill first,
	// or several smokes at once, [{seed, volume or size, rule}] (see fill_worker.js).
	rule = null;
	sources = null;

	constructor(device, onReady) {
		this.device = device;
		this.onReady = onReady;
		const [nx, ny, nz] = this.dims;
		this.solid = new Uint8Array(nx * ny * nz);
		// rg8unorm, one texel per cell (see fill_worker.js). Starts zeroed: no smoke.
		this.texture = device.createTexture({ label: 'smoke grid', size: this.dims, dimension: '3d', format: 'rg8unorm',
			usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST });
		this.worker = new Worker(new URL('fill_worker.js', import.meta.url), { type: 'module' });
		this.worker.onmessage = (e) => {
			this.task = false;
			this.apply(e.data);
			this.onReady();
			if (this.pending) {
				const next = this.pending;
				this.pending = null;
				this.requestFill(...next);
			}
		};
		this.task = false;
		this.pending = null;  // [seed, volume] asked while a fill was running
	}

	size() { return this.dims.map((d) => d * this.cell); }
	index(c) { return c[0] + this.dims[0] * (c[1] + this.dims[1] * c[2]); }
	coords(i) { const [nx, ny] = this.dims; return [i % nx, Math.floor(i / nx) % ny, Math.floor(i / (nx * ny))]; }
	cellCenter(c) { return c.map((v, k) => this.origin[k] + (v + 0.5) * this.cell); }
	inside(c) { return c.every((v, k) => v > 0 && v < this.dims[k] - 1); }
	usedM3() { return this.filled.length * this.cell ** 3; }
	busy() { return this.task; }

	// --- Map -----------------------------------------------------------------------------------
	// The level is boxes, so the bake is analytic: no physics queries. A cell is solid when a box
	// overlaps it by more than 0.05 cell on each axis (Godot queried a box 0.9 cell wide at the
	// cell centre: a wall that only touches a cell's face doesn't block it).

	// Marks every cell a box overlaps. Returns the number of solid cells marked.
	bake(boxes) {
		this.solid.fill(1);
		this.setCells(this.dims.map((d) => [1, d - 2]), 0);
		let n = 0;
		for (const [lo, hi] of boxes) n += this.setCells(this.range(lo, hi, 0.05), 1);
		return n;
	}

	// Rebakes the cells in `region` (a door opened or closed).
	bakeBounds([rlo, rhi], boxes) {
		const r = this.range(rlo, rhi, 1e-3);
		this.setCells(r, 0);
		for (const [lo, hi] of boxes)
			this.setCells(this.range(lo, hi, 0.05).map(([a, b], k) => [Math.max(a, r[k][0]), Math.min(b, r[k][1])]), 1);
	}

	// Solid cells inside the border (the debug view): a walk over the whole grid.
	solidCells() {
		const cells = [];
		for (let i = 0; i < this.solid.length; i++) if (this.solid[i] && this.inside(this.coords(i))) cells.push(i);
		return cells;
	}

	// The cells inside the border that a box overlaps by more than `margin` cells, per axis [a, b].
	range(lo, hi, margin) {
		return [0, 1, 2].map((k) => [
			Math.max(1, Math.floor((lo[k] - this.origin[k]) / this.cell + margin)),
			Math.min(this.dims[k] - 2, Math.ceil((hi[k] - this.origin[k]) / this.cell - margin) - 1)]);
	}

	setCells([[x0, x1], [y0, y1], [z0, z1]], v) {
		let n = 0;
		for (let z = z0; z <= z1; z++) for (let y = y0; y <= y1; y++) {
			const row = this.index([0, y, z]);
			for (let x = x0; x <= x1; x++, n++) this.solid[row + x] = v;
		}
		return n;
	}

	// --- Fill ----------------------------------------------------------------------------------

	// Starts a fill on the worker; `onReady` fires when it is on the GPU. A request made while
	// one runs replaces any earlier waiting one.
	requestFill(seed, volume) {
		if (this.task) {
			this.pending = [seed, volume];
			return;
		}
		this.task = true;
		const job = this.job(seed, volume, this.solid.slice());
		this.worker.postMessage(job, [job.solid.buffer]);
	}

	// The same, blocking.
	fillNow(seed, volume) {
		this.apply(fill(this.job(seed, volume, this.solid)));
		return this.filled.length;
	}

	job(seed, volume, solid) {
		return { seed, volume, solid, rule: this.rule, sources: this.sources, dims: this.dims, origin: this.origin, cell: this.cell, edgeRange: this.edgeRange };
	}

	apply(r) {
		this.arrival = r.arrival;
		this.filled = r.filled;
		this.maxArrival = r.maxArrival;
		this.box = r.box;
		this.sealed = r.sealed;
		this.fillMs = r.ms;
		const [nx, ny] = this.dims;
		this.device.queue.writeTexture({ texture: this.texture }, r.rg, { bytesPerRow: nx * 2, rowsPerImage: ny }, this.dims);
	}
}
