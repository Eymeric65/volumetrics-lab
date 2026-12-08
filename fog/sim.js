// A tiny 2D fluid around the player, run by fluid.wgsl (port of ground-fog/fluid_sim.gd).
// `state` holds (velocity.xy m/s, fog density, pattern): cell (i, j) covers world x, z in
// [(originCell + (i, j)) * cell, + cell). The grid scrolls by whole cells to stay centred.
import { shader, texture, sampler, bindGroup, computePipeline, Uniforms } from '../common/gpu.js';

export const MAX_SPLATS = 64;
export const FLOATS_PER_SPLAT = 12;  // fluid.wgsl's Splat: three vec4
export const MAX_OBSTACLES = 64;  // the nearest trunks and stones; a 16 m square holds ~10, a 32 m one ~40
// The sim's side in cells (G), always 12.5 cm each: 16 m or 32 m.
export const AREAS = [128, 256];
// What clears the fog (F), fluid.wgsl's p.mode: the stick and the body wipe it away, or fast air
// thins it (they only move the air).
export const MODES = ['erase', 'wind'];

export class FluidSim {
	cells = 128;
	cell = 0.125;
	jacobiIterations = 20;
	refill = 0.2;  // per second: the cleared fog creeps back
	damping = 0.8;  // velocity kept after one second
	vorticity = 6;  // confinement: how hard the swirls are kept spinning
	mode = 0;  // index in MODES
	windThin = 0.3;  // wind: thinning per (m/s)² over windCalm, per second
	windCalm = 3.5;  // wind: m/s the fog takes without thinning

	obstaclesOn = true;  // O: the fog goes around the trunks and stones, or through them

	constructor(device) {
		this.device = device;
		this.originCell = [0, 0];
		this._started = false;
		this.trunks = [];
		this.stones = [];
		this.obstacleCount = 0;
	}

	// The world's colliders, as World keeps them: trunks {x, z, r}, stones {x, z, yaw, hx, hz}.
	setObstacles(trunks, stones) {
		this.trunks = trunks;
		this.stones = stones;
	}

	async init() {
		const device = this.device;
		this.obstacleBuffer = device.createBuffer({ size: MAX_OBSTACLES * 8 * 4, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST });
		this.splatBuffer = device.createBuffer({ size: MAX_SPLATS * FLOATS_PER_SPLAT * 4, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST });
		this.params = new Uniforms(device, 4, 'fluid params');
		this.module = await shader(device, 'fluid.wgsl');
		this.sampler = sampler(device);
		this._build();
	}

	// A new grid of `cells`², still and full of fog (the textures are rebuilt: rebind state and solid).
	resize(cells) {
		this.cells = cells;
		this._started = false;
		this._build();
	}

	// The textures at this.cells² and each stage's pipeline and bind group.
	_build() {
		const device = this.device, n = this.cells, module = this.module, smp = this.sampler;
		this._textures?.forEach((t) => t.destroy());
		const tex = (format) => texture(device, { size: [n, n], format });
		this.state = [tex('rgba16float'), tex('rgba16float')];  // every step ends in state[0]
		const pressure = [tex('r32float'), tex('r32float')];
		const curl = tex('r32float'), div = tex('r32float');
		this.solid = tex('r32float');  // distance to the nearest obstacle, m
		this._textures = [...this.state, ...pressure, curl, div, this.solid];
		const [s0, s1] = this.state, u = this.params.buffer, k = this.splatBuffer, o = this.solid;
		// binding i = entry i, see fluid.wgsl; each stage only declares what it uses
		const stage = (entry, resources) => {
			const pipeline = computePipeline(device, module, entry);
			return { pipeline, group: bindGroup(device, pipeline, resources) };
		};
		this.obstacles = stage('obstacle_field', [u, null, null, null, null, null, o, null, null, null, this.obstacleBuffer]);
		this.curl = stage('curl', [u, null, s0, null, null, null, curl]);
		this.advect = stage('advect', [u, k, s0, smp, curl, s1, null, null, null, null, null, o]);
		this.divergence = stage('divergence', [u, null, s1, null, null, null, div, null, null, pressure[0], null, o]);
		const jacobi = (from, to) => stage('jacobi', [u, null, null, null, null, null, to, from, div, null, null, o]);
		this.jacobi = [jacobi(pressure[0], pressure[1]), jacobi(pressure[1], pressure[0])];  // an even count ends in a
		this.project = stage('project', [u, k, s1, null, null, s0, null, pressure[0], null, null, null, o]);
	}

	// World position of the grid's corner (cell (0, 0)'s low corner), x and z.
	origin() {
		return [this.originCell[0] * this.cell, this.originCell[1] * this.cell];
	}

	size() {
		return this.cells * this.cell;
	}

	// One step. `splats`: in world space, see Hero.splats.
	step(dt, center, splats, timer) {
		const c = this.cells;
		const corner = [Math.floor(center[0] / this.cell) - c / 2, Math.floor(center[2] / this.cell) - c / 2];
		const shift = this._started ? [corner[0] - this.originCell[0], corner[1] - this.originCell[1]] : [c * 4, 0];  // first step: all fresh
		this.originCell = corner;
		this._started = true;
		const count = Math.min(splats.length, MAX_SPLATS);
		this.device.queue.writeBuffer(this.splatBuffer, 0, this.pack(splats, count));
		const obstacles = this.packObstacles(center);
		this.device.queue.writeBuffer(this.obstacleBuffer, 0, obstacles);
		this.params.set(0, [shift[0], shift[1], count, dt]);
		this.params.set(1, [this.cell, this.refill, this.damping, this.vorticity]);
		this.params.set(2, [corner[0], corner[1], this.obstacleCount, 0]);
		this.params.set(3, [this.mode, this.windThin, this.windCalm, 0]);
		this.params.upload();

		const encoder = this.device.createCommandEncoder();
		const pass = encoder.beginComputePass({ timestampWrites: timer?.pass('sim') });
		const groups = Math.ceil(c / 8);
		const stages = [this.obstacles, this.curl, this.advect, this.divergence];
		for (let i = 0; i < this.jacobiIterations; i++) stages.push(this.jacobi[i % 2]);
		stages.push(this.project);
		for (const s of stages) {
			pass.setPipeline(s.pipeline);
			pass.setBindGroup(0, s.group);
			pass.dispatchWorkgroups(groups, groups);
		}
		pass.end();
		this.device.queue.submit([encoder.finish()]);
	}

	pack(splats, count) {
		const f = new Float32Array(MAX_SPLATS * FLOATS_PER_SPLAT);
		for (let i = 0; i < count; i++) {
			const s = splats[i], a = this.toGrid(s.a), b = this.toGrid(s.b), ring = s.ring ?? [0, 0, 0];
			f.set([a[0], a[1], b[0], b[1],
				s.vel[0], s.vel[2], s.radius / this.cell, s.carve,
				ring[0], ring[1] / this.cell, Math.max(ring[2] / this.cell, 0.5), 0], i * FLOATS_PER_SPLAT);
		}
		return f;
	}

	// The trunks and stones that can touch the grid, nearest first: fluid.wgsl's Obstacle.
	packObstacles(center) {
		const f = new Float32Array(MAX_OBSTACLES * 8);
		this.obstacleCount = 0;
		if (!this.obstaclesOn) return f;
		const reach = this.size() / 2 * Math.SQRT2 + 1;  // the grid's corner, plus the biggest prop
		const near = (o) => Math.hypot(o.x - center[0], o.z - center[2]);
		const list = [...this.trunks.map((t) => [t, [t.x, t.z, t.r, 0, 1, 0, 0, 0]]),
			...this.stones.map((s) => [s, [s.x, s.z, s.hx, s.hz, Math.cos(s.yaw), Math.sin(s.yaw), 1, 0]])]
			.filter(([o]) => near(o) < reach)
			.sort(([a], [b]) => near(a) - near(b))
			.slice(0, MAX_OBSTACLES);
		list.forEach(([, row], i) => f.set(row, i * 8));
		this.obstacleCount = list.length;
		return f;
	}

	toGrid(p) {
		return [p[0] / this.cell - this.originCell[0] - 0.5, p[2] / this.cell - this.originCell[1] - 0.5];
	}
}
