// Draws a SmokeGrid (port of smoke/smoke_volume.gd): smoke.wgsl's march over the screen at 1/scale
// resolution, then its resolve (upsample, temporal blend) over the level, plus the smoke's life
// (grows out in `growTime`, lasts `lifetime`, fades in `fadeTime`) and the holes.
import { shader, Uniforms, bindGroup, sampler } from '../common/gpu.js';

const MAX_HOLES = 16;  // smoke.wgsl's MAX_HOLES
// How far past its cells the smoke can show: smoke.wgsl's WARP (the noise moves the lookup up to
// 0.2 m) plus one cell for the trilinear blend.
const BOX_MARGIN = 0.2 + 0.1;
export const SCALES = [1, 2, 4];  // screen pixels per march texel, per axis

export class SmokeVolume {
	minGrowTime = 1.5;
	growSpeed = 2.5;  // metres of path per second, on average: a long way round takes longer
	growTime = 1.5;  // set by start()
	lifetime = 18.0;
	fadeTime = 2.0;
	age = Infinity;
	clock = 0;
	visible = false;
	jitter = true;
	tight = true;  // march the smoke's bounds; false: the whole grid (the cost before)
	scale = 2;  // half resolution per axis: a quarter of the rays
	holes = [];
	frame = 0;
	// What the march computes (smoke.wgsl's u.stage): 0 the smoke; 1 flat, a grey where a ray enters
	// it; 2 absorption only; 3 lit, without the noise. The steps the video builds it in (capture.js).
	stage = 0;

	constructor(app, grid) {
		this.app = app;
		this.grid = grid;
		this.u = new Uniforms(app.device, 58, 'smoke');
	}

	async init(noise, screenFormat) {
		const device = this.app.device;
		const module = await shader(device, new URL('smoke.wgsl', import.meta.url).href);
		const pipeline = (entry, targets) => device.createRenderPipeline({
			layout: 'auto',
			vertex: { module, entryPoint: 'vs_fullscreen' },
			fragment: { module, entryPoint: entry, targets },
		});
		this.march = pipeline('fs_march', [{ format: 'rgba16float' }, { format: 'rg32float' }]);
		const premul = { srcFactor: 'one', dstFactor: 'one-minus-src-alpha' };
		this.resolve = pipeline('fs_resolve', [{ format: screenFormat, blend: { color: premul, alpha: premul } }, { format: 'rgba16float' }]);
		this.noise = noise;
		this.clamped = sampler(device);
		this.repeated = sampler(device, { repeat: true });
	}

	// The targets, remade with the canvas size (and the level's depth buffer) or the scale. The march
	// targets are 1/scale of the screen per axis; the history stays at full resolution.
	resize(w, h, depth) {
		const device = this.app.device;
		this.size = [w, h, depth];
		const target = (format, tw = w, th = h) => device.createTexture({ size: [tw, th], format,
			usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_SRC });
		const lw = Math.ceil(w / this.scale), lh = Math.ceil(h / this.scale);
		for (const t of [this.color, this.dist, ...(this.history ?? [])]) t?.destroy();
		this.color = target('rgba16float', lw, lh);
		this.dist = target('rg32float', lw, lh);
		this.history = [target('rgba16float'), target('rgba16float')];
		this.marchGroup = bindGroup(device, this.march, [this.u.buffer, this.grid.texture, this.noise, this.clamped, this.repeated, depth]);
		// Group k writes history[k] and reads the other one.
		this.resolveGroups = [1, 0].map((k) => bindGroup(device, this.resolve,
			[this.u.buffer, null, null, this.clamped, null, depth, this.color, this.dist, this.history[k]]));
		this.historyValid = false;
	}

	setScale(s) {
		this.scale = s;
		if (this.size) this.resize(...this.size);
	}

	// The box the rays march through: the smoke's cells plus the margin, or the whole grid.
	marchBox() {
		const g = this.grid;
		const gridMax = g.origin.map((v, k) => v + g.size()[k]);
		if (!this.tight || !g.box) return [g.origin, gridMax];
		return [g.box[0].map((v, k) => Math.max(v - BOX_MARGIN, g.origin[k])),
			g.box[1].map((v, k) => Math.min(v + BOX_MARGIN, gridMax[k]))];
	}

	// Call when a fill is ready: the smoke starts growing from its seed.
	start() {
		this.growTime = Math.max(this.minGrowTime, this.grid.maxArrival / this.growSpeed);
		this.age = 0;
		this.visible = true;
		this.holes = [];
		this.historyValid = false;
	}

	// Carves a capsule from `a` to `b` (a == b: a sphere) out of the smoke; it grows back in
	// `regrow` seconds. The oldest hole goes when there are MAX_HOLES.
	addHole(a, b, radius, regrow) {
		if (this.holes.length === MAX_HOLES) this.holes.shift();
		this.holes.push({ a, b, radius, regrow, made: this.clock });
	}

	update(dt) {
		this.clock += dt;
		if (!this.visible) return;
		this.age += dt;
		if (this.age > this.lifetime) this.visible = false;
	}

	// view: {eye, viewProj, invViewProj, screen (view), sunDir, scissor (optional: [x, y, w, h])}
	render(encoder, view) {
		if (!this.visible) {
			this.historyValid = false;
			return;
		}
		const { u, grid } = this;
		const x = Math.min(this.age / this.growTime, 1);
		// fast burst, slow settle; a shot can ask for a slow start instead (growCurve 'ease')
		const grow = this.growCurve === 'ease' ? x * x * (3 - 2 * x) : 1 - (1 - x) ** 3;
		const maxArrival = Math.max(grid.maxArrival, grid.cell);
		const [boxMin, boxMax] = this.marchBox();
		u.set(0, view.invViewProj);
		u.set(4, this.prevViewProj ?? view.viewProj);
		u.set(8, [...view.eye, this.clock]);
		u.set(9, [...grid.origin, grid.edgeRange]);
		u.set(10, [...grid.size(), maxArrival]);
		u.set(11, [...view.sunDir, grow * (grid.maxArrival + 1)]);
		u.set(12, [...(this.sun ?? [3, 3, 3]), Math.min(Math.max((this.lifetime - this.age) / this.fadeTime, 0), 1)]);
		u.set(13, [this.holes.length, this.jitter ? 1 : 0, this.frame++, this.historyValid ? 1 : 0]);
		this.holes.forEach((h, i) => {
			u.set(14 + i, [...h.a, h.radius]);
			u.set(30 + i, [...h.b, h.regrow]);
			u.data[46 * 4 + i] = h.made;
		});
		u.set(50, [...boxMin, this.scale]);
		u.set(51, [...boxMax, 0]);
		u.set(52, [this.stage, this.world ?? 0, this.noiseFreq ?? 0, this.noiseDepth ?? 0]);
		u.set(53, this.ambient ? [...this.ambient.sky, this.ambient.height] : [0, 0, 0, 0]);
		u.set(54, this.ambient ? [...this.ambient.ground, this.ambient.fill ?? 0] : [0, 0, 0, 0]);
		u.set(55, this.puff ?? [0, 0, 0, 0]);
		u.set(56, this.street ?? [0, 0, 0, 0]);
		u.set(57, this.wind ?? [0, 0, 0, 0]);
		u.upload();

		const timer = this.app.timer;
		const clear = (v) => ({ view: v.createView(), loadOp: 'clear', storeOp: 'store', clearValue: [0, 0, 0, 0] });
		let pass = encoder.beginRenderPass({ colorAttachments: [clear(this.color), clear(this.dist)], timestampWrites: timer.pass('smoke') });
		pass.setPipeline(this.march);
		pass.setBindGroup(0, this.marchGroup);
		pass.draw(3);
		pass.end();

		const k = this.frame & 1;
		pass = encoder.beginRenderPass({
			colorAttachments: [{ view: view.screen, loadOp: 'load', storeOp: 'store' }, clear(this.history[k])],
			timestampWrites: timer.pass('resolve'),
		});
		pass.setPipeline(this.resolve);
		if (view.scissor) pass.setScissorRect(...view.scissor);  // capture.js: a wipe
		pass.setBindGroup(0, this.resolveGroups[k]);
		pass.draw(3);
		pass.end();
		this.prevViewProj = view.viewProj;
		this.historyValid = true;
	}
}
