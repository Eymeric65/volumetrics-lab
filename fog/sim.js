// A tiny 2D fluid around the player, run by fluid.wgsl (port of ground-fog/fluid_sim.gd).
// `state` holds (velocity.xy m/s, fog density, pattern): cell (i, j) covers world x, z in
// [(originCell + (i, j)) * cell, + cell). The grid scrolls by whole cells to stay centred.
import { shader, texture, sampler, bindGroup, computePipeline, Uniforms } from '../common/gpu.js';

export const MAX_SPLATS = 64;
export const FLOATS_PER_SPLAT = 12;  // fluid.wgsl's Splat: three vec4

export class FluidSim {
	cells = 128;
	cell = 0.125;
	jacobiIterations = 20;
	refill = 0.2;  // per second: the cleared fog creeps back
	damping = 0.8;  // velocity kept after one second
	vorticity = 6;  // confinement: how hard the swirls are kept spinning

	constructor(device) {
		this.device = device;
		this.originCell = [0, 0];
		this._started = false;
	}

	async init() {
		const device = this.device, n = this.cells;
		const tex = (format) => texture(device, { size: [n, n], format });
		this.state = [tex('rgba16float'), tex('rgba16float')];  // every step ends in state[0]
		const pressure = [tex('r32float'), tex('r32float')];
		const curl = tex('r32float'), div = tex('r32float');
		this.splatBuffer = device.createBuffer({ size: MAX_SPLATS * FLOATS_PER_SPLAT * 4, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST });
		this.params = new Uniforms(device, 3, 'fluid params');
		const module = await shader(device, 'fluid.wgsl');
		const smp = sampler(device);
		const [s0, s1] = this.state, u = this.params.buffer, k = this.splatBuffer;
		// binding i = entry i, see fluid.wgsl; each stage only declares what it uses
		const stage = (entry, resources) => {
			const pipeline = computePipeline(device, module, entry);
			return { pipeline, group: bindGroup(device, pipeline, resources) };
		};
		this.curl = stage('curl', [u, null, s0, null, null, null, curl]);
		this.advect = stage('advect', [u, k, s0, smp, curl, s1]);
		this.divergence = stage('divergence', [u, null, s1, null, null, null, div, null, null, pressure[0]]);
		const jacobi = (from, to) => stage('jacobi', [u, null, null, null, null, null, to, from, div]);
		this.jacobi = [jacobi(pressure[0], pressure[1]), jacobi(pressure[1], pressure[0])];  // an even count ends in a
		this.project = stage('project', [u, k, s1, null, null, s0, null, pressure[0]]);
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
		this.params.set(0, [shift[0], shift[1], count, dt]);
		this.params.set(1, [this.cell, this.refill, this.damping, this.vorticity]);
		this.params.set(2, [corner[0], corner[1], 0, 0]);
		this.params.upload();

		const encoder = this.device.createCommandEncoder();
		const pass = encoder.beginComputePass({ timestampWrites: timer?.pass('sim') });
		const groups = Math.ceil(c / 8);
		const stages = [this.curl, this.advect, this.divergence];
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

	toGrid(p) {
		return [p[0] / this.cell - this.originCell[0] - 0.5, p[2] / this.cell - this.originCell[1] - 0.5];
	}
}
