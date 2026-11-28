// Draws a SmokeGrid (port of smoke/smoke_volume.gd): smoke.wgsl's march over the whole screen,
// then its resolve over the level, plus the smoke's life (grows out in `growTime`, lasts
// `lifetime`, fades in `fadeTime`) and the holes.
import { shader, Uniforms, bindGroup, sampler } from '../common/gpu.js';

const MAX_HOLES = 16;  // smoke.wgsl's MAX_HOLES

export class SmokeVolume {
	growTime = 1.5;
	lifetime = 18.0;
	fadeTime = 2.0;
	age = Infinity;
	clock = 0;
	visible = false;
	jitter = true;
	holes = [];
	frame = 0;

	constructor(app, grid) {
		this.app = app;
		this.grid = grid;
		this.u = new Uniforms(app.device, 50, 'smoke');
	}

	async init(noise, screenFormat) {
		const device = this.app.device;
		const module = await shader(device, new URL('smoke.wgsl', import.meta.url).href);
		const pipeline = (entry, targets) => device.createRenderPipeline({
			layout: 'auto',
			vertex: { module, entryPoint: 'vs_fullscreen' },
			fragment: { module, entryPoint: entry, targets },
		});
		this.march = pipeline('fs_march', [{ format: 'rgba16float' }, { format: 'r32float' }]);
		const premul = { srcFactor: 'one', dstFactor: 'one-minus-src-alpha' };
		this.resolve = pipeline('fs_resolve', [{ format: screenFormat, blend: { color: premul, alpha: premul } }, { format: 'rgba16float' }]);
		this.noise = noise;
		this.clamped = sampler(device);
		this.repeated = sampler(device, { repeat: true });
	}

	// The per-pixel targets, remade with the canvas size (and the level's depth buffer).
	resize(w, h, depth) {
		const device = this.app.device;
		const target = (format) => device.createTexture({ size: [w, h], format,
			usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_SRC });
		this.color = target('rgba16float');
		this.dist = target('r32float');
		this.history = [target('rgba16float'), target('rgba16float')];
		this.marchGroup = bindGroup(device, this.march, [this.u.buffer, this.grid.texture, this.noise, this.clamped, this.repeated, depth]);
		// Group k writes history[k] and reads the other one.
		this.resolveGroups = [1, 0].map((k) => bindGroup(device, this.resolve,
			[this.u.buffer, null, null, this.clamped, null, null, this.color, this.dist, this.history[k]]));
		this.historyValid = false;
	}

	// Call when a fill is ready: the smoke starts growing from its seed.
	start() {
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

	// view: {eye, viewProj, invViewProj, screen (view), sunDir}
	render(encoder, view) {
		if (!this.visible) {
			this.historyValid = false;
			return;
		}
		const { u, grid } = this;
		const x = Math.min(this.age / this.growTime, 1);
		const grow = 1 - (1 - x) ** 3;  // fast burst, slow settle
		const maxArrival = Math.max(grid.maxArrival, grid.cell);
		u.set(0, view.invViewProj);
		u.set(4, this.prevViewProj ?? view.viewProj);
		u.set(8, [...view.eye, this.clock]);
		u.set(9, [...grid.origin, grid.edgeRange]);
		u.set(10, [...grid.size(), maxArrival]);
		u.set(11, [...view.sunDir, grow * (grid.maxArrival + 1)]);
		u.set(12, [3, 3, 3, Math.min(Math.max((this.lifetime - this.age) / this.fadeTime, 0), 1)]);
		u.set(13, [this.holes.length, this.jitter ? 1 : 0, this.frame++, this.historyValid ? 1 : 0]);
		this.holes.forEach((h, i) => {
			u.set(14 + i, [...h.a, h.radius]);
			u.set(30 + i, [...h.b, h.regrow]);
			u.data[46 * 4 + i] = h.made;
		});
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
		pass.setBindGroup(0, this.resolveGroups[k]);
		pass.draw(3);
		pass.end();
		this.prevViewProj = view.viewProj;
		this.historyValid = true;
	}
}
