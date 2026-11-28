// The tiny planet: the moon, the camera, the sun going round, the two froxel grids and the
// full-screen pass that reads them. Also the HUD, the reveal keys and the test mode.
import { start } from '../common/app.js';
import { keys } from '../common/i18n.js';
import { shader, texture, bindGroup, Uniforms } from '../common/gpu.js';
import { makeNoise } from '../common/noise.js';
import { perspective, viewMatrix, multiply, invert, normalize, dot, cross, length, sub } from '../common/math.js';
import { Planet } from './planet_mesh.js';
import { OrbitCamera } from './camera.js';
import { Volumes, AIR_PRESETS, CLOUD_PRESETS, PARAMS_ROWS } from './volumes.js';

const OVERLAYS = ['off', 'air grid', 'cloud grid'];
const HELP = {
	fr: `Glisser clic gauche / {KeyW}{KeyA}{KeyS}{KeyD} se déplacer, glisser clic droit regarder, molette altitude
{KeyQ} {KeyE} soleil, {KeyP} pause soleil et vent, {BracketLeft} {BracketRight} couverture nuageuse, {KeyR} / {KeyT} taille des grilles nuages / air
{Digit1} air seul, {Digit2} nuages seuls, {Digit3} les deux, {KeyO} octaves des nuages, {KeyG} voir les cellules, {KeyH} cacher`,
	en: `LMB drag / {KeyW}{KeyA}{KeyS}{KeyD} move, RMB drag look, wheel altitude
{KeyQ} {KeyE} sun, {KeyP} pause sun and wind, {BracketLeft} {BracketRight} coverage, {KeyR} / {KeyT} cloud / air grid size
{Digit1} air only, {Digit2} clouds only, {Digit3} both, {KeyO} cloud octaves, {KeyG} show the grid cells, {KeyH} hide`,
	ja: `左ドラッグ / {KeyW}{KeyA}{KeyS}{KeyD} 移動、右ドラッグ 見回す、ホイール 高度
{KeyQ} {KeyE} 太陽、{KeyP} 太陽と風を一時停止、{BracketLeft} {BracketRight} 雲量、{KeyR} / {KeyT} 雲 / 空気グリッドのサイズ
{Digit1} 空気のみ、{Digit2} 雲のみ、{Digit3} 両方、{KeyO} 雲のオクターブ、{KeyG} グリッドのセルを表示、{KeyH} 隠す`,
};

// Camera presets for the test screenshots: altitude, sun angle, tilt, move (forward, right), overlay, face the sun.
const SHOTS = {
	orbit: [120, 0.6, -Math.PI / 2, [0, 0], 0, false],
	terminator: [90, 2.95, -Math.PI / 2, [0, 0], 0, false],
	noon: [1.6, 0.6, 0.25, [0, 0], 0, false],
	sunset: [1.6, 2.88, 0.12, [0, 0], 0, true],
	clouds: [2, 0.6, 0.7, [0.1, 0.3], 0, false],
	grid: [90, 1.4, -Math.PI / 2, [0, 0], 2, false],
};

class PlanetScene {
	constructor(app) {
		this.app = app;
		this.sunAngle = 0.9;
		this.sunRunning = true;
		this.overlay = 0;
		this.exposure = 0.8;
	}

	async init() {
		const { device, params } = this.app;
		this.noise = await makeNoise(device, 128);
		this.planet = new Planet();
		const mesh = this.planet.mesh();
		this.indexCount = mesh.indices.length;
		this.vertexBuffer = device.createBuffer({ size: mesh.vertices.byteLength, usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST });
		this.indexBuffer = device.createBuffer({ size: mesh.indices.byteLength, usage: GPUBufferUsage.INDEX | GPUBufferUsage.COPY_DST });
		device.queue.writeBuffer(this.vertexBuffer, 0, mesh.vertices);
		device.queue.writeBuffer(this.indexBuffer, 0, mesh.indices);
		this.mesh = mesh;
		this.camera = new OrbitCamera(this.planet);
		this.volumes = new Volumes(device, this.noise);
		if (params.has('grid')) this.volumes.cloudSize = params.get('grid').split('x').map(Number);
		await this.volumes.init();
		this.frameUniforms = new Uniforms(device, 15, 'frame');

		const [ground, composite] = await Promise.all([shader(device, 'shaders/ground.wgsl'), shader(device, 'shaders/composite.wgsl')]);
		const attr = (location, offset) => ({ shaderLocation: location, offset, format: 'float32x3' });
		this.groundPipeline = device.createRenderPipeline({
			layout: 'auto',
			vertex: { module: ground, entryPoint: 'vs', buffers: [{ arrayStride: 36, attributes: [attr(0, 0), attr(1, 12), attr(2, 24)] }] },
			fragment: { module: ground, entryPoint: 'fs', targets: [{ format: 'rgba16float' }] },
			primitive: { topology: 'triangle-list', cullMode: 'back' },
			depthStencil: { format: 'depth32float', depthWriteEnabled: true, depthCompare: 'less' },
		});
		this.compositePipeline = device.createRenderPipeline({
			layout: 'auto',
			vertex: { module: composite, entryPoint: 'vs' },
			fragment: { module: composite, entryPoint: 'fs', targets: [{ format: this.app.gpu.format }] },
		});
		const v = this.volumes;
		this.groundGroup = bindGroup(device, this.groundPipeline,
			[v.params.buffer, v.transmittanceLut, null, this.noise, v.clamp, v.repeat, ...Array(7).fill(null), this.frameUniforms.buffer]);
		if (this.app.testing) this.#testSetup();
	}

	update(dt) {
		const { input } = this.app;
		const v = this.volumes;
		if (input.hit('KeyP')) {
			this.sunRunning = !this.sunRunning;
			v.windPaused = !this.sunRunning;
		}
		if (this.sunRunning) this.sunAngle += dt * 0.05;
		if (input.key('KeyQ')) this.sunAngle -= dt * 0.6;
		if (input.key('KeyE')) this.sunAngle += dt * 0.6;
		if (input.hit('Digit1')) [v.airOn, v.cloudsOn] = [true, false];
		if (input.hit('Digit2')) [v.airOn, v.cloudsOn] = [false, true];
		if (input.hit('Digit3')) [v.airOn, v.cloudsOn] = [true, true];
		if (input.hit('KeyO')) v.octavesOn = !v.octavesOn;
		if (input.hit('KeyG')) this.overlay = (this.overlay + 1) % OVERLAYS.length;
		if (input.hit('BracketLeft')) v.coverage = Math.max(0, v.coverage - 0.05);
		if (input.hit('BracketRight')) v.coverage = Math.min(1, v.coverage + 0.05);
		const next = (list, now) => list[(list.findIndex((s) => s.join() === now.join()) + 1) % list.length];
		if (input.hit('KeyR')) v.setSizes(v.airSize, next(CLOUD_PRESETS, v.cloudSize));
		if (input.hit('KeyT')) v.setSizes(next(AIR_PRESETS, v.airSize), v.cloudSize);
		v.sunDir = normalize([Math.cos(this.sunAngle), 0.35, Math.sin(this.sunAngle)]);
		this.camera.update(dt, input);

		const { canvas } = this.app;
		const aspect = canvas.width / canvas.height;
		const pose = this.camera.pose();
		const tanY = Math.tan(this.camera.fov / 2);
		const view = viewMatrix(pose.pos, pose.right, pose.up, pose.back);
		const proj = perspective(this.camera.fov, aspect, 0.05, 1000);
		this.viewProj = multiply(proj, view);
		this.pose = pose;
		v.update(dt, { ...pose, tanX: tanY * aspect, tanY });
		const f = this.frameUniforms;
		f.set(0, this.viewProj);
		f.set(4, invert(proj));
		f.set(8, invert(view));
		f.set(12, [...v.cloudSize, 1]);
		f.set(13, [...[[0, 0, 0], v.airSize, v.cloudSize][this.overlay], 0]);
		f.set(14, [this.exposure, 0, 0, 0]);
		f.upload();
	}

	// Offscreen HDR colour and depth at the canvas size; the composite reads both.
	#targets() {
		const { canvas, device } = this.app;
		const v = this.volumes;
		if (this.size !== `${canvas.width}x${canvas.height}`) {
			this.size = `${canvas.width}x${canvas.height}`;
			this.sceneTex?.destroy();
			this.depthTex?.destroy();
			const usage = GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING;
			this.sceneTex = texture(device, { size: [canvas.width, canvas.height], format: 'rgba16float', usage, label: 'scene' });
			this.depthTex = texture(device, { size: [canvas.width, canvas.height], format: 'depth32float', usage, label: 'depth' });
			this.compositeGrids = null;
		}
		if (this.compositeGrids !== v.grids) {  // new targets or resized grids
			this.compositeGrids = v.grids;
			this.compositeGroup = bindGroup(device, this.compositePipeline, [v.params.buffer, null, null, null, v.clamp,
				...Array(8).fill(null), this.frameUniforms.buffer, this.sceneTex, this.depthTex, v.grids.outS, v.grids.outT]);
		}
	}

	render() {
		const { device, timer } = this.app;
		this.#targets();
		const encoder = device.createCommandEncoder();
		this.volumes.encode(encoder, timer);
		const ground = encoder.beginRenderPass({
			colorAttachments: [{ view: this.sceneTex.createView(), loadOp: 'clear', storeOp: 'store', clearValue: [0, 0, 0, 1] }],
			depthStencilAttachment: { view: this.depthTex.createView(), depthLoadOp: 'clear', depthStoreOp: 'store', depthClearValue: 1 },
			timestampWrites: timer.pass('ground'),
		});
		ground.setPipeline(this.groundPipeline);
		ground.setBindGroup(0, this.groundGroup);
		ground.setVertexBuffer(0, this.vertexBuffer);
		ground.setIndexBuffer(this.indexBuffer, 'uint32');
		ground.drawIndexed(this.indexCount);
		ground.end();
		const out = encoder.beginRenderPass({
			colorAttachments: [{ view: this.app.output(), loadOp: 'clear', storeOp: 'store', clearValue: [0, 0, 0, 1] }],
			timestampWrites: timer.pass('composite'),
		});
		out.setPipeline(this.compositePipeline);
		out.setBindGroup(0, this.compositeGroup);
		out.draw(3);
		out.end();
		timer.resolve(encoder);
		device.queue.submit([encoder.finish()]);
	}

	hud() {
		const { app, volumes: v, camera } = this;
		const size = (s) => s.join('×');
		const layers = (v.airOn ? 'air ' : '') + (v.cloudsOn ? 'clouds' : '');
		app.hud(`${app.fps.toFixed(0)} fps   altitude ${camera.altitude.toFixed(1)} m   ${layers}   coverage ${v.coverage.toFixed(2)}   octaves ${v.octavesOn ? 'on' : 'off'}   cells: ${OVERLAYS[this.overlay]}
air grid ${size(v.airSize)}   cloud grid ${size(v.cloudSize)}   range ${v.range.near.toFixed(1)} – ${v.range.far.toFixed(1)} m, exponent ${v.range.exponent.toFixed(2)}
GPU: ${app.timer.text()}
${keys(HELP)}`);
	}

	// ---- test mode (node tests/run.mjs planet [shot.png] [shot=orbit]) ----

	#testSetup() {
		const name = this.app.params.get('shot');
		if (!name) return;
		const [alt, sun, tilt, move, overlay, faceSun] = SHOTS[name];
		this.sunRunning = false;
		this.volumes.windPaused = true;
		this.sunAngle = sun;
		this.overlay = overlay;
		this.camera.move(...move);
		this.camera.altitude = alt;
		this.camera.tilt = tilt;
		if (faceSun) this.camera.fwd = normalize([Math.cos(sun), 0.35, Math.sin(sun)]);
	}

	test(frame) {
		if (frame === 0) {
			this.#checkMesh();
			this.#checkFroxelRays();
		}
		if (frame === 4) this.#checkGpu().then(() => { this.gpuChecked = true; });
		// a shot waits for the clouds' history to settle
		if (frame >= (this.app.params.has('shot') ? 30 : 6) && this.gpuChecked) this.app.test.done();
	}

	#checkMesh() {
		const { test } = this.app;
		const { vertices, indices } = this.mesh;
		let lo = Infinity, hi = -Infinity, inward = 0, back = 0;
		const seams = new Map();
		let seamBreaks = 0;
		const at = (i, o = 0) => [vertices[i * 9 + o], vertices[i * 9 + o + 1], vertices[i * 9 + o + 2]];
		for (let i = 0; i < vertices.length / 9; i++) {
			const p = at(i);
			const r = length(p);
			lo = Math.min(lo, r);
			hi = Math.max(hi, r);
			if (dot(at(i, 3), normalize(p)) < 0.3) inward++;
			const key = p.map((x) => Math.round(x * 1e3)).join();
			const n = at(i, 3);
			if (seams.has(key) && length(sub(seams.get(key), n)) > 1e-4) seamBreaks++;
			seams.set(key, n);
		}
		for (let t = 0; t < indices.length; t += 3) {
			const p0 = at(indices[t]);
			if (dot(cross(sub(at(indices[t + 1]), p0), sub(at(indices[t + 2]), p0)), p0) <= 0) back++;
		}
		const R = this.planet.radius;
		test.check(lo > R - 4 && hi < R + 3, `ground radius ${lo.toFixed(2)} – ${hi.toFixed(2)}`);
		test.check(inward === 0, `normals face out (${inward} don't)`);
		test.check(seamBreaks === 0, `one normal per point on the cube's edges (${seamBreaks} differ)`);
		test.check(back === 0, `triangles counter-clockwise from outside (${back} aren't)`);
	}

	// The grid's columns must be the camera's own pixel rays: froxel_dir (common.wgsl) redone here,
	// against the inverse view-projection.
	#checkFroxelRays() {
		const { test } = this.app;
		const p = this.volumes.params.data;
		const row = (i) => [p[i * 4], p[i * 4 + 1], p[i * 4 + 2], p[i * 4 + 3]];
		const [, , , tanX] = row(5), [rx, ry, rz, tanY] = row(6), [ux, uy, uz] = row(7), [fx, fy, fz] = row(8);
		const inv = invert(this.viewProj);
		let worst = 0;
		for (const [u, v] of [[0.1, 0.2], [0.5, 0.5], [0.9, 0.95]]) {
			const nx = u * 2 - 1, ny = 1 - v * 2;
			const d = normalize([fx + rx * nx * tanX + ux * ny * tanY, fy + ry * nx * tanX + uy * ny * tanY, fz + rz * nx * tanX + uz * ny * tanY]);
			const far = [0, 1, 2, 3].map((i) => inv[i] * nx + inv[4 + i] * ny + inv[8 + i] * 1 + inv[12 + i]);
			const ray = normalize(sub(far.slice(0, 3).map((x) => x / far[3]), this.pose.pos));
			worst = Math.max(worst, Math.acos(Math.min(1, dot(d, ray))));
		}
		test.check(worst < 1e-3, `froxel columns are the camera's rays (off by ${worst.toFixed(5)} rad)`);
		const dist = length(this.pose.pos);
		const { near, far } = this.volumes.range;
		test.check(Math.abs(near - Math.max(dist - 56, 0)) < 1e-3 && Math.abs(far - (dist + 56)) < 1e-3, 'range hugs the atmosphere');
		test.check(p.length === PARAMS_ROWS * 4, `Params is ${PARAMS_ROWS} vec4`);
	}

	async #checkGpu() {
		const { test } = this.app;
		const v = this.volumes;
		const lut = await readHalf(this.app.device, v.transmittanceLut, [256, 64, 1]);
		const T = (x, y) => Array.from(lut.slice((y * 256 + x) * 4, (y * 256 + x) * 4 + 3));
		const top = T(0, 63), zenith = T(0, 0), horizon = T(255, 0);
		test.check(top.every((c) => c > 0.99), `no air above the atmosphere (${top.map((c) => c.toFixed(3))})`);
		test.check(zenith[2] > horizon[2] && horizon[0] > horizon[2], `the horizon is dimmer and redder (zenith ${zenith.map((c) => c.toFixed(2))}, horizon ${horizon.map((c) => c.toFixed(2))})`);
		const [cx, cy, cz] = v.cloudSize;
		const s = await readHalf(this.app.device, v.grids.outS, [cx, cy, cz]);
		const t = await readHalf(this.app.device, v.grids.outT, [cx, cy, cz]);
		let bad = 0, lit = 0;
		for (let i = 0; i < s.length; i += 4) {
			for (let c = 0; c < 3; c++) {
				if (!Number.isFinite(s[i + c]) || s[i + c] < 0 || !(t[i + c] >= 0 && t[i + c] <= 1.001)) bad++;
			}
			if (s[i + 2] > 0.01) lit++;
		}
		test.check(bad === 0, `grid values finite, light >= 0, transmittance in [0, 1] (${bad} bad)`);
		test.check(lit > s.length / 4 * 0.01, `the grid holds light (${(lit / (s.length / 4) * 100).toFixed(1)}% of froxels)`);
	}
}

// An rgba16float texture back to the CPU, as floats.
async function readHalf(device, tex, [w, h, d]) {
	const bytesPerRow = Math.ceil(w * 8 / 256) * 256;
	const buf = device.createBuffer({ size: bytesPerRow * h * d, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ });
	const enc = device.createCommandEncoder();
	enc.copyTextureToBuffer({ texture: tex }, { buffer: buf, bytesPerRow, rowsPerImage: h }, [w, h, d]);
	device.queue.submit([enc.finish()]);
	await buf.mapAsync(GPUMapMode.READ);
	const raw = new Uint16Array(buf.getMappedRange());
	const out = new Float32Array(w * h * d * 4);
	const half = (x) => {
		const e = (x >> 10) & 31, m = x & 1023, sign = x >> 15 ? -1 : 1;
		if (e === 31) return m ? NaN : sign * Infinity;
		return sign * (e ? 2 ** (e - 15) * (1 + m / 1024) : 2 ** -14 * (m / 1024));
	};
	for (let z = 0; z < d; z++)
		for (let y = 0; y < h; y++)
			for (let x = 0; x < w * 4; x++)
				out[((z * h + y) * w) * 4 + x] = half(raw[((z * h + y) * bytesPerRow) / 2 + x]);
	buf.destroy();
	return out;
}

start(PlanetScene);
