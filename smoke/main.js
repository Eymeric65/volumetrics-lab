// Scene 1: CS2-style smoke (port of smoke/smoke_demo.gd). Throw a volume budget at the map and
// watch it fill what it can.
import { start } from '../common/app.js';
import { shader, Uniforms, bindGroup } from '../common/gpu.js';
import { makeNoise } from '../common/noise.js';
import { add, sub, scale, length, perspective, viewMatrix, multiply, invert } from '../common/math.js';
import { Level, Player, BOXES, HATCH, DOOR, PRESETS, PRESET_VIA } from './level.js';
import { SmokeGrid } from './grid.js';
import { SmokeVolume, SCALES } from './volume.js';
import { runTests } from './test.js';
import { keys } from '../common/i18n.js';

const HELP = {
	fr: `Clic droit / {KeyE} lancer   1-5 préréglages   {KeyR} relancer   {Minus} {Equal} budget (Maj x10)
Clic gauche tirer   {KeyQ} HE   {KeyG} porte   {KeyB} voxels   {KeyX} rayons X   {KeyJ} jitter
{KeyK} résolution du ray marching   {KeyO} boîte : la fumée / toute la grille
{KeyF} voler (Espace / {KeyC})   {BracketLeft} {BracketRight} soleil   {KeyH} cacher   Échap souris`,
	en: `RMB / {KeyE} throw   1-5 presets   {KeyR} rethrow   {Minus} {Equal} budget (Shift x10)
LMB shoot   {KeyQ} HE   {KeyG} door   {KeyB} voxels   {KeyX} x-ray   {KeyJ} jitter
{KeyK} march resolution   {KeyO} march box: the smoke / the whole grid
{KeyF} fly (Space / {KeyC})   {BracketLeft} {BracketRight} sun   {KeyH} hide this   Esc mouse`,
	ja: `右クリック / {KeyE} 投げる   1-5 プリセット   {KeyR} 投げ直す   {Minus} {Equal} 予算 (Shift で x10)
左クリック 撃つ   {KeyQ} HE   {KeyG} ドア   {KeyB} ボクセル   {KeyX} 透視   {KeyJ} ジッター
{KeyK} レイマーチの解像度   {KeyO} 範囲: 煙だけ / グリッド全体
{KeyF} 飛行 (Space / {KeyC})   {BracketLeft} {BracketRight} 太陽   {KeyH} 隠す   Esc マウス`,
};

// 36 vertices (position, normal) per box: two triangles per face.
function boxMesh(lo, hi) {
	const v = [];
	for (let k = 0; k < 3; k++) for (const s of [0, 1]) {
		const n = [0, 0, 0];
		n[k] = s ? 1 : -1;
		const corner = (a, b) => {
			const p = [0, 0, 0];
			p[k] = s ? hi[k] : lo[k];
			p[(k + 1) % 3] = a ? hi[(k + 1) % 3] : lo[(k + 1) % 3];
			p[(k + 2) % 3] = b ? hi[(k + 2) % 3] : lo[(k + 2) % 3];
			return [...p, ...n];
		};
		v.push(...corner(0, 0), ...corner(1, 0), ...corner(1, 1), ...corner(0, 0), ...corner(1, 1), ...corner(0, 1));
	}
	return v;
}

const hsv = (h, s, v) => [5, 3, 1].map((n) => {
	const k = (n + h * 6) % 6;
	return v - v * s * Math.max(0, Math.min(k, 4 - k, 1));
});

// 2 -> '1/2 res (1/4 of the rays)'.
const marchRes = (s) => s === 1 ? 'full res' : `1/${s} res (1/${s * s} of the rays)`;

const GRAVITY = [0, -9.8, 0];

// A grenade in flight: a ballistic arc from the hand to `via` (or straight to `target`), then, with
// a `via`, a drop to `target`. pos(t) is null once it has landed.
export class Grenade {
	constructor(hand, target, via = null, arc = null) {
		const aim = via ?? target;
		const d = sub(aim, hand);
		this.arc = arc ?? Math.min(Math.max(0.45 + Math.hypot(d[0], d[2]) * 0.06, 0.5), 1.3);  // seconds
		// hand + v0 t + g t²/2 = aim at t = arc
		this.v0 = scale(sub(d, scale(GRAVITY, 0.5 * this.arc ** 2)), 1 / this.arc);
		Object.assign(this, { hand, target, via, t: 0 });
	}

	pos() {
		const { t, arc } = this;
		if (t < arc) return add(add(this.hand, scale(this.v0, t)), scale(GRAVITY, 0.5 * t * t));
		if (!this.via) return null;
		// Straight down from `via`, at the arc's vertical speed, under gravity.
		const td = t - arc, vy = this.v0[1] + GRAVITY[1] * arc;
		const y = this.via[1] + vy * td + 0.5 * GRAVITY[1] * td * td;
		return y > this.target[1] ? [this.via[0], y, this.via[2]] : null;
	}
}

class SmokeScene {
	volumeM3 = 27;
	bulletRadius = 0.3;
	bulletRegrow = 2;
	heRadius = 4.5;
	heRegrow = 4;
	seedPoint = null;
	xray = false;
	voxels = 0;  // 0 off, 1 the smoke's cells coloured by arrival (blue = seed, red = edge), 2 + the map's
	voxelCount = 0;
	sunYaw = -35 * Math.PI / 180;  // Godot's sun: rotation (-50°, -35°, 0)
	stats = '';
	bakeStats = '';
	aiming = false;
	readyCount = 0;
	grenade = null;  // the one in flight
	startOnLanding = false;  // its fill is done: the smoke starts when it lands
	// Only the video's shots (?capture=..., capture.js) set these: the camera that replaces the
	// player's {eye, axes, fov}, and what else the picture shows (cubes, a wipe, a green sky...).
	camera = null;
	show = {};

	constructor(app) {
		this.app = app;
		// SwiftShader renders on the CPU: the test draws at 320×180, scaled up to the window.
		if (app.testing) Object.assign(app.canvas.style, { width: '320px', height: '180px', transformOrigin: '0 0', transform: 'scale(4)' });
		app.canvas.addEventListener('mousedown', () => app.input.locked || app.input.lock());
		this.level = new Level();
		this.player = new Player();
		this.grid = new SmokeGrid(app.device, () => this.onSmokeReady());
		this.volume = new SmokeVolume(app, this.grid);
	}

	async init() {
		const { device, gpu } = this.app;
		const t = performance.now();
		const cells = this.grid.bake(this.level.solids());
		this.bakeStats = `map baked once: ${cells} solid cells, ${(performance.now() - t).toFixed(0)} ms`;

		const module = await shader(device, new URL('level.wgsl', import.meta.url).href);
		const depth = (write, compare = 'less') => ({ format: 'depth32float', depthWriteEnabled: write, depthCompare: compare });
		const boxLayout = { arrayStride: 24, attributes: [{ shaderLocation: 0, offset: 0, format: 'float32x3' }, { shaderLocation: 1, offset: 12, format: 'float32x3' }] };
		const pipeline = (name, buffers, depthStencil, blend, fs = name) => device.createRenderPipeline({
			layout: 'auto',
			vertex: { module, entryPoint: 'vs_' + name, buffers },
			fragment: { module, entryPoint: 'fs_' + fs, targets: [{ format: gpu.format, blend }] },
			primitive: { topology: 'triangle-list' },
			depthStencil,
		});
		this.skyPipe = pipeline('sky', [], depth(false, 'always'));
		this.boxPipe = pipeline('box', [boxLayout], depth(true));
		const alpha = { srcFactor: 'src-alpha', dstFactor: 'one-minus-src-alpha' };
		this.voxelPipe = pipeline('voxel', [{ arrayStride: 24, attributes: [boxLayout.attributes[0]] },
			{ arrayStride: 32, stepMode: 'instance', attributes: [{ shaderLocation: 2, offset: 0, format: 'float32x4' }, { shaderLocation: 3, offset: 16, format: 'float32x4' }] }],
		depth(false), { color: alpha, alpha });
		this.u = new Uniforms(device, 10 + 64, 'level');
		this.groups = [this.skyPipe, this.boxPipe, this.voxelPipe].map((p) => bindGroup(device, p, [this.u.buffer]));
		if (this.app.params.has('capture')) {
			// The shots' own draws: the cells as solid, shaded cubes, and a box's edges in one colour.
			this.cubePipe = pipeline('cube', [boxLayout, { arrayStride: 32, stepMode: 'instance',
				attributes: [{ shaderLocation: 2, offset: 0, format: 'float32x4' }, { shaderLocation: 3, offset: 16, format: 'float32x4' }] }], depth(true));
			this.edgePipe = pipeline('box', [boxLayout], depth(true), undefined, 'edge');
			this.captureGroups = [this.cubePipe, this.edgePipe].map((p) => bindGroup(device, p, [this.u.buffer]));
		}
		const vertexBuffer = (data) => {
			const b = device.createBuffer({ size: data.byteLength, usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST });
			device.queue.writeBuffer(b, 0, data);
			return b;
		};
		// The map, then the hatch, then the door: each of the last two drawn only while shut.
		this.boxes = vertexBuffer(new Float32Array([...BOXES, HATCH, DOOR].flatMap(([lo, hi]) => boxMesh(lo, hi))));
		this.grenadeBuf = device.createBuffer({ size: 32 * 4, usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST });
		this.cube = vertexBuffer(new Float32Array(boxMesh([-0.5, -0.5, -0.5], [0.5, 0.5, 0.5])));
		this.boxesBuffer = (boxes) => vertexBuffer(new Float32Array(boxes.flatMap(([lo, hi]) => boxMesh(lo, hi))));  // capture.js

		await this.volume.init(await makeNoise(device, 128), gpu.format);
	}

	// The fill runs on a worker; the smoke pops when it is done (rethrows, budget changes, tests).
	throwAt(point) {
		this.seedPoint = point;
		this.grid.requestFill(point, this.volumeM3);
	}

	// A thrown grenade: it flies from the hand to `point` (through `via` when it has to come in from
	// above). The fill starts now, on the worker, and the smoke when the grenade lands.
	throwGrenade(point, via = null) {
		const [right, up] = this.player.axes();
		const hand = add(add(add(this.player.eye(), scale(this.player.forward(), 0.4)), scale(right, 0.25)), scale(up, -0.2));
		this.grenade = new Grenade(hand, point, via);
		this.startOnLanding = false;
		this.throwAt(point);
	}

	onSmokeReady() {
		this.readyCount++;
		this.stats = `fill ${this.grid.fillMs.toFixed(0)} ms (worker)`;
		this.refreshVoxels();
		if (this.grenade) {
			// The grid already holds the new smoke: the old one goes, the new one waits for the landing.
			this.volume.visible = false;
			this.startOnLanding = true;
		} else this.volume.start();
	}

	// Moves the grenade; when it lands, the smoke starts (or will, as soon as its fill is done).
	flyGrenade(dt) {
		const g = this.grenade;
		if (!g) return;
		g.t += dt;
		if (g.pos()) return;
		this.grenade = null;
		if (this.startOnLanding) this.volume.start();
	}

	toggleDoor() {
		this.level.doorClosed = !this.level.doorClosed;
		this.grid.bakeBounds(DOOR, this.level.solids());
	}

	setVolume(m3) {
		this.volumeM3 = Math.max(m3, 1);
		if (this.seedPoint) this.throwAt(this.seedPoint);
	}

	aim() {
		return this.level.raycast(this.player.eye(), this.player.forward());
	}

	throwAimed() {
		const hit = this.aim();
		if (hit) this.throwGrenade(add(hit.position, scale(hit.normal, this.grid.cell * 0.5)));
	}

	shoot() {
		const from = this.player.eye();
		const hit = this.aim();
		this.volume.addHole(from, hit ? hit.position : add(from, scale(this.player.forward(), 100)), this.bulletRadius, this.bulletRegrow);
	}

	// The reveal: the grid's cells as little cubes (port of smoke/smoke_debug.gd).
	refreshVoxels() {
		const g = this.grid;
		const cells = this.voxels ? [...g.filled] : [];
		const solid = this.voxels === 2 ? g.solidCells() : [];
		const data = new Float32Array((cells.length + solid.length) * 8);
		let k = 0;
		const put = (i, color) => {
			data.set([...g.cellCenter(g.coords(i)), g.cell * 0.8, ...color], k);
			k += 8;
		};
		for (const i of cells) put(i, [...hsv(0.66 * (1 - g.arrival[i] / Math.max(g.maxArrival, g.cell)), 0.8, 1), 0.9]);
		for (const i of solid) put(i, [0.2, 0.2, 0.2, 0.35]);
		this.voxelCount = cells.length + solid.length;
		if (!this.voxelCount) return;
		this.voxelBuf?.destroy();
		this.voxelBuf = this.app.device.createBuffer({ size: data.byteLength, usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST });
		this.app.device.queue.writeBuffer(this.voxelBuf, 0, data);
	}

	update(dt) {
		const { input } = this.app;
		// Clicks act only once the mouse is captured: the first one captures it.
		for (const b of input.clicks) {
			if (!this.aiming) continue;
			if (b === 0) this.shoot();
			else if (b === 2) this.throwAimed();
		}
		this.aiming = input.locked;
		const step = input.key('ShiftLeft') || input.key('ShiftRight') ? 10 : 1;
		if (input.hit('KeyE')) this.throwAimed();
		if (input.hit('KeyQ')) {
			const hit = this.aim();
			if (hit) this.volume.addHole(hit.position, hit.position, this.heRadius, this.heRegrow);
		}
		if (input.hit('KeyR') && this.seedPoint) this.throwAt(this.seedPoint);
		if (input.hit('KeyG')) this.toggleDoor();
		if (input.hit('KeyB')) {
			this.voxels = (this.voxels + 1) % 3;
			this.refreshVoxels();
		}
		if (input.hit('KeyX')) this.xray = !this.xray;
		if (input.hit('KeyJ')) this.volume.jitter = !this.volume.jitter;
		if (input.hit('KeyK')) this.volume.setScale(SCALES[(SCALES.indexOf(this.volume.scale) + 1) % SCALES.length]);
		if (input.hit('KeyO')) this.volume.tight = !this.volume.tight;
		if (input.hit('Equal')) this.setVolume(this.volumeM3 + step);
		if (input.hit('Minus')) this.setVolume(this.volumeM3 - step);
		for (const key in PRESETS) if (input.hit(key)) this.throwGrenade(PRESETS[key], PRESET_VIA[key]);
		this.player.update(dt, input, this.level.solids());
		this.sunYaw += (input.key('BracketRight') - input.key('BracketLeft')) * dt;
		this.flyGrenade(dt);
		this.volume.update(dt);
	}

	render() {
		const { device, gpu, canvas, timer } = this.app;
		const w = canvas.width, h = canvas.height;
		if (this.depth?.width !== w || this.depth?.height !== h) {
			this.depth?.destroy();
			this.depth = device.createTexture({ size: [w, h], format: 'depth32float', usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING });
			this.volume.resize(w, h, this.depth);
		}
		const { eye, axes, fov } = this.camera ?? { eye: this.player.eye(), axes: this.player.axes(), fov: 75 };
		const show = this.show;
		const viewProj = multiply(perspective(fov * Math.PI / 180, w / h, 0.05, 200), viewMatrix(eye, ...axes));
		const invViewProj = invert(viewProj);
		const e = (show.sunElevation ?? 50) * Math.PI / 180;
		const sunDir = [Math.cos(e) * Math.sin(this.sunYaw), Math.sin(e), Math.cos(e) * Math.cos(this.sunYaw)];
		const solids = this.level.solids();
		this.u.set(0, viewProj);
		this.u.set(4, invViewProj);
		this.u.set(8, [...eye, solids.length]);
		this.u.set(9, [...sunDir, Number(show.chroma) || 0]);
		solids.forEach(([lo, hi], i) => {
			this.u.set(10 + i * 2, [...lo, 0]);
			this.u.set(11 + i * 2, [...hi, 0]);
		});
		this.u.upload();
		const grenadesAt = [this.grenade, ...(show.grenades ?? [])].map((g) => g?.pos()).filter(Boolean).slice(0, 4);
		if (grenadesAt.length) device.queue.writeBuffer(this.grenadeBuf, 0, new Float32Array(grenadesAt.flatMap((p) => [...p, show.grenadeSize ?? 0.08, 0.16, 0.2, 0.1, 1])));

		const encoder = device.createCommandEncoder();
		const screen = this.app.output();
		const pass = encoder.beginRenderPass({
			colorAttachments: [{ view: screen, loadOp: 'clear', storeOp: 'store', clearValue: [0, 0, 0, 1] }],
			depthStencilAttachment: { view: this.depth.createView(), depthLoadOp: 'clear', depthStoreOp: 'store', depthClearValue: 1 },
			timestampWrites: timer.pass('level'),
		});
		pass.setPipeline(this.skyPipe);
		pass.setBindGroup(0, this.groups[0]);
		pass.draw(3);
		// X-ray hides the meshes only: the smoke still sees the walls (the grid).
		if (!this.xray) {
			pass.setPipeline(this.boxPipe);
			pass.setBindGroup(0, this.groups[1]);
			pass.setVertexBuffer(0, this.boxes);
			pass.draw(BOXES.length * 36);
			// The hatch stands open while a grenade is on its way in.
			if (!this.grenade?.via) pass.draw(36, 1, BOXES.length * 36);
			if (this.level.doorClosed) pass.draw(36, 1, (BOXES.length + 1) * 36);
		}
		if (this.voxels && this.voxelCount) {
			pass.setPipeline(this.voxelPipe);
			pass.setBindGroup(0, this.groups[2]);
			pass.setVertexBuffer(0, this.cube);
			pass.setVertexBuffer(1, this.voxelBuf);
			pass.draw(36, this.voxelCount);
		}
		if (grenadesAt.length) {
			pass.setPipeline(this.voxelPipe);
			pass.setBindGroup(0, this.groups[2]);
			pass.setVertexBuffer(0, this.cube);
			pass.setVertexBuffer(1, this.grenadeBuf);
			pass.draw(36, grenadesAt.length);
		}
		// The shots: a box's edges, and the cells as cubes, right of the wipe when there is one (the
		// smoke is drawn left of it).
		const wipe = show.wipe === undefined ? undefined : Math.round(Math.min(Math.max(show.wipe, 0), 1) * w);
		if (show.edges) {
			pass.setPipeline(this.edgePipe);
			pass.setBindGroup(0, this.captureGroups[1]);
			pass.setVertexBuffer(0, show.edges);
			pass.draw(12 * 36);
		}
		if (show.cubes && show.cubeCount && !(wipe >= w)) {
			pass.setPipeline(this.cubePipe);
			pass.setBindGroup(0, this.captureGroups[0]);
			pass.setVertexBuffer(0, this.cube);
			pass.setVertexBuffer(1, show.cubes);
			if (wipe) pass.setScissorRect(wipe, 0, w - wipe, h);
			pass.draw(36, show.cubeCount);
		}
		pass.end();
		if (wipe === undefined ? !show.cubes : wipe > 0)
			this.volume.render(encoder, { eye, viewProj, invViewProj, screen, sunDir, scissor: wipe && [0, 0, wipe, h] });
		timer.resolve(encoder);
		device.queue.submit([encoder.finish()]);
	}

	hud() {
		const g = this.grid;
		this.app.hud([
			`budget ${this.volumeM3.toFixed(0)} m³ = ${Math.round(this.volumeM3 / g.cell ** 3)} cells of ${g.cell.toFixed(2)} m`,
			`smoke ${g.usedM3().toFixed(2)} m³ (${g.filled.length} cells)${g.sealed ? '  SEALED: ran out of space' : ''}`,
			`${this.bakeStats}   ${this.stats}`,
			`door ${this.level.doorClosed ? 'closed' : 'open'}   voxels ${['off', 'smoke', 'smoke + map'][this.voxels]}   x-ray ${this.xray}   jitter ${this.volume.jitter}   ${this.app.fps.toFixed(0)} fps`,
			`march ${marchRes(this.volume.scale)}, box ${this.volume.tight ? 'the smoke' : 'the whole grid'}   GPU ${this.app.timer.text()}`,
			'',
			keys(HELP),
		].join('\n'));
	}

	// ?capture=<shot>: capture.js takes the loop over and draws one of the video's shots.
	async capture() {
		return (await import('./capture.js')).capture(this);
	}

	// Test mode: test.js runs its steps one frame at a time.
	test(frame) {
		const waiting = this.waiting ?? [];
		this.waiting = [];
		waiting.forEach((f) => f());
		if (frame === 0) runTests(this);
	}

	// Resolves after the next frame has been drawn (tests).
	nextFrame() {
		return new Promise((ok) => (this.waiting ??= []).push(ok));
	}
}

start(SmokeScene);
