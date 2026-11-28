// The WebGPU plumbing every scene shares: the device, WGSL files with #include, uniform blocks,
// textures, and GPU timers per pass.

// Device and canvas. Requests timestamp-query and float32-filterable when the adapter has them.
export async function initGPU(canvas) {
	if (!navigator.gpu) throw new Error('This browser has no WebGPU (Chrome, Edge, Safari 26+ or a recent Firefox).');
	const adapter = await navigator.gpu.requestAdapter({ powerPreference: 'high-performance' });
	if (!adapter) throw new Error('No WebGPU adapter.');
	const wanted = ['timestamp-query', 'float32-filterable'].filter((f) => adapter.features.has(f));
	const device = await adapter.requestDevice({
		requiredFeatures: wanted,
		requiredLimits: {
			maxStorageBufferBindingSize: adapter.limits.maxStorageBufferBindingSize,
			maxBufferSize: adapter.limits.maxBufferSize,
			maxStorageTexturesPerShaderStage: adapter.limits.maxStorageTexturesPerShaderStage,
			maxComputeInvocationsPerWorkgroup: adapter.limits.maxComputeInvocationsPerWorkgroup,
		},
	});
	device.addEventListener('uncapturederror', (e) => console.error('GPUValidationError ' + e.error.message));
	device.lost.then((info) => console.error(`GPU device lost (${info.reason}): ${info.message}`));
	const context = canvas.getContext('webgpu');
	const format = navigator.gpu.getPreferredCanvasFormat();
	context.configure({ device, format, alphaMode: 'opaque' });
	return { device, context, format, canvas, timestamps: device.features.has('timestamp-query') };
}

// Keeps the canvas at its displayed size (device pixels, capped). Returns true when it changed.
export function fitCanvas(canvas, maxPixels = 2560 * 1440) {
	const dpr = Math.min(window.devicePixelRatio || 1, 2);
	let w = Math.max(1, Math.round(canvas.clientWidth * dpr));
	let h = Math.max(1, Math.round(canvas.clientHeight * dpr));
	const k = Math.min(1, Math.sqrt(maxPixels / (w * h)));
	w = Math.round(w * k);
	h = Math.round(h * k);
	if (canvas.width === w && canvas.height === h) return false;
	canvas.width = w;
	canvas.height = h;
	return true;
}

// A WGSL file with its `#include "other.wgsl"` lines replaced (paths relative to the file).
export async function loadWGSL(url, seen = new Set()) {
	const abs = new URL(url, document.baseURI).href;
	if (seen.has(abs)) return '';
	seen.add(abs);
	const text = await (await fetch(abs)).text();
	const parts = await Promise.all(text.split('\n').map(async (line) => {
		const m = line.match(/^\s*#include\s+"(.+)"/);
		return m ? loadWGSL(new URL(m[1], abs).href, seen) : line;
	}));
	return parts.join('\n');
}

// A shader module from a WGSL file; compile errors go to the console with their line.
export async function shader(device, url, defines = '') {
	const code = defines + (await loadWGSL(url));
	const module = device.createShaderModule({ label: url, code });
	const info = await module.getCompilationInfo();
	for (const m of info.messages) {
		const line = code.split('\n')[m.lineNum - 1] ?? '';
		const log = m.type === 'error' ? console.error : console.warn;
		log(`WGSL ${m.type} ${url}:${m.lineNum}:${m.linePos} ${m.message}\n    ${line.trim()}`);
	}
	return module;
}

// A uniform buffer seen as vec4 rows: u.set(row, [x, y, z, w]) then u.upload().
export class Uniforms {
	constructor(device, rows, label = 'uniforms') {
		this.device = device;
		this.data = new Float32Array(rows * 4);
		this.buffer = device.createBuffer({ label, size: this.data.byteLength, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
	}
	set(row, values) {
		this.data.set(values, row * 4);
	}
	upload() {
		this.device.queue.writeBuffer(this.buffer, 0, this.data);
	}
}

export function texture(device, { size, format = 'rgba16float', dimension = '2d', usage, label, mips = 1 }) {
	return device.createTexture({
		label, size, format, dimension, mipLevelCount: mips,
		usage: usage ?? (GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.STORAGE_BINDING | GPUTextureUsage.COPY_DST | GPUTextureUsage.COPY_SRC),
	});
}

export function sampler(device, { repeat = false, linear = true } = {}) {
	const mode = repeat ? 'repeat' : 'clamp-to-edge';
	const filter = linear ? 'linear' : 'nearest';
	return device.createSampler({ addressModeU: mode, addressModeV: mode, addressModeW: mode, magFilter: filter, minFilter: filter, mipmapFilter: filter });
}

// A bind group from a plain list of resources, binding i = entries[i] (null skips a binding).
export function bindGroup(device, pipeline, entries, group = 0) {
	return device.createBindGroup({
		layout: pipeline.getBindGroupLayout(group),
		entries: entries.map((r, i) => r === null ? null : {
			binding: i,
			resource: r instanceof GPUBuffer ? { buffer: r } : r instanceof GPUTexture ? r.createView() : r,
		}).filter(Boolean),
	});
}

export function computePipeline(device, module, entryPoint = 'main', constants) {
	return device.createComputePipeline({ layout: 'auto', compute: { module, entryPoint, constants } });
}

// GPU time of each pass, in ms, averaged over a few frames. timer.pass('air') goes into a pass
// descriptor as `timestampWrites`; timer.resolve(encoder) before finish; timer.read() after submit.
export class Timer {
	constructor(gpu, maxPasses = 16) {
		this.enabled = gpu.timestamps;
		this.ms = {};
		if (!this.enabled) return;
		const device = gpu.device;
		this.set = device.createQuerySet({ type: 'timestamp', count: maxPasses * 2 });
		this.resolveBuf = device.createBuffer({ size: maxPasses * 16, usage: GPUBufferUsage.QUERY_RESOLVE | GPUBufferUsage.COPY_SRC });
		this.readBuf = device.createBuffer({ size: maxPasses * 16, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ });
		this.labels = [];
		this.busy = false;
	}
	pass(label) {
		if (!this.enabled || this.busy) return undefined;
		const i = this.labels.length;
		this.labels.push(label);
		return { querySet: this.set, beginningOfPassWriteIndex: i * 2, endOfPassWriteIndex: i * 2 + 1 };
	}
	resolve(encoder) {
		if (!this.enabled || this.busy || !this.labels.length) return;
		const n = this.labels.length * 2;
		encoder.resolveQuerySet(this.set, 0, n, this.resolveBuf, 0);
		encoder.copyBufferToBuffer(this.resolveBuf, 0, this.readBuf, 0, n * 8);
		this.pending = true;
	}
	read() {
		if (!this.enabled || this.busy || !this.pending) { if (this.enabled && !this.busy) this.labels = []; return; }
		this.busy = true;
		this.pending = false;
		const labels = this.labels;
		this.readBuf.mapAsync(GPUMapMode.READ).then(() => {
			const t = new BigInt64Array(this.readBuf.getMappedRange());
			labels.forEach((l, i) => {
				const ms = Number(t[i * 2 + 1] - t[i * 2]) / 1e6;
				this.ms[l] = this.ms[l] === undefined ? ms : this.ms[l] * 0.9 + ms * 0.1;
			});
			this.readBuf.unmap();
			this.busy = false;
		});
		this.labels = [];
	}
	text() {
		return Object.entries(this.ms).map(([k, v]) => `${k} ${v.toFixed(2)}`).join('   ') + (this.enabled ? ' ms' : '(no GPU timer)');
	}
}
