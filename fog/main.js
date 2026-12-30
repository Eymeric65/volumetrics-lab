// Ground fog (port of ground-fog/game.gd and fog_layers.gd): a night clearing, the hero, the fluid
// sim around them and the 16 fog sheets it disturbs. Also the HUD, the reveal keys and the test
// mode (tests/test_fog.gd's checks, plus the sim itself read back from the GPU).
import { start } from '../common/app.js';
import { keys } from '../common/i18n.js';
import { shader, bindGroup, sampler, Uniforms } from '../common/gpu.js';
import { perspective, viewMatrix, multiply, invert, length, lerp3 } from '../common/math.js';
import { World, SAMPLES, grid, edges } from './world.js';
import { Hero } from './hero.js';
import { FluidSim, MAX_SPLATS, FLOATS_PER_SPLAT, AREAS } from './sim.js';
import { SHOTS, play } from './shots.js';

const LAYER_STEPS = [16, 4, 1];
const HELP = {
	fr: `{KeyW}{KeyA}{KeyS}{KeyD} se déplacer, Maj courir, Espace sauter, {KeyQ} / Ctrl foncer
Clic gauche coup de bâton, clic droit onde de choc, {Digit1} {Digit2} {Digit3} bâton petit / moyen / long
{KeyT} simulation au sol, {KeyL} plans 16 / 4 / 1, {KeyK} fil de fer, {KeyO} obstacles dans la simu, {KeyG} simu 16 / 32 m, {KeyH} cacher, Échap souris`,
	en: `{KeyW}{KeyA}{KeyS}{KeyD} move, Shift run, Space jump, {KeyQ} / Ctrl dash
LMB slash, RMB wave attack, {Digit1} {Digit2} {Digit3} tiny / medium / long stick
{KeyT} sim on the ground, {KeyL} sheets 16 / 4 / 1, {KeyK} wireframe, {KeyO} obstacles in the sim, {KeyG} sim 16 / 32 m, {KeyH} hide, Esc mouse`,
	ja: `{KeyW}{KeyA}{KeyS}{KeyD} 移動、Shift 走る、Space ジャンプ、{KeyQ} / Ctrl ダッシュ
左クリック 斬る、右クリック 衝撃波、{Digit1} {Digit2} {Digit3} 棒 短 / 中 / 長
{KeyT} 地面にシミュレーション表示、{KeyL} 板 16 / 4 / 1、{KeyK} ワイヤーフレーム、{KeyO} シミュの障害物、{KeyG} シミュ 16 / 32 m、{KeyH} 隠す、Esc マウス`,
};
const NEAR = 0.05;
const FAR = 400;
const SHEET_N = 193;  // fog.wgsl's N: 48 m at 0.25 m
const LIT = [{ arrayStride: 40, attributes: [
	{ shaderLocation: 0, offset: 0, format: 'float32x3' },
	{ shaderLocation: 1, offset: 12, format: 'float32x3' },
	{ shaderLocation: 2, offset: 24, format: 'float32x4' }] }];
const BLEND = { color: { srcFactor: 'src-alpha', dstFactor: 'one-minus-src-alpha' }, alpha: { srcFactor: 'one', dstFactor: 'one-minus-src-alpha' } };

class FogScene {
	layerCount = 16;
	spacing = 0.25;  // m between the sheets' vertices: they snap to it so they don't swim
	thickness = 0.42;  // opacity of all the sheets together, kept when some are hidden (?thickness)
	fogDepth = 0.45;  // m: ankle high (?depth)
	drift = 0;  // m/s: ?drift makes the sheets slide their pattern, each at its own speed

	constructor(app) {
		this.app = app;
		this.time = 0;
		this.simView = false;
		this.wire = false;
		this.stir = true;  // ?stir=0: the hero moves, the fog doesn't react
		const take = !app.testing && SHOTS[app.params.get('shot')];  // ?shot=<name>: a scripted take (shots.js)
		if (take) this.shot = { ...take, name: app.params.get('shot'), frames: Math.ceil(take.seconds * 24000 / 1001), frame: 0 };
		if (app.testing) {  // SwiftShader renders on the CPU: a small canvas
			app.canvas.style.width = '640px';
			app.canvas.style.height = '360px';
		}
	}

	async init() {
		const device = this.app.device;
		this.world = new World();
		this.hero = new Hero(this.world);
		this.hero.place([0, this.world.heightAt(0, 3) + 0.2, 3]);
		this.sim = new FluidSim(device);
		if ((this.app.params.get('sim') ?? this.shot?.set?.sim) == 32) this.sim.cells = AREAS[1];  // ?sim=32 starts with the 32 m sim
		await this.sim.init();
		this.sim.setObstacles(this.world.trunks, this.world.stones);
		this._switches();
		this.follow();

		this.frame = new Uniforms(device, 17, 'frame');
		const heights = buffer(device, this.world.heights, GPUBufferUsage.STORAGE);
		this.shared = [this.frame.buffer, heights, this.sim.state[0], sampler(device)];  // frame.wgsl
		const [scene, fog] = await Promise.all([shader(device, 'scene.wgsl'), shader(device, 'fog.wgsl')]);
		const opaque = { depthWrite: true, depthCompare: 'less' };
		this.skyDraw = new Draw(device, scene, 'full_vs', 'sky_fs', { depthWrite: false, depthCompare: 'always', lines: false }).bind([this.frame.buffer]);
		this.floorDraw = new Draw(device, scene, 'floor_vs', 'floor_fs', opaque).bind([...this.shared, null, null, this.sim.solid]);
		this.litDraw = new Draw(device, scene, 'lit_vs', 'lit_fs', { ...opaque, buffers: LIT }).bind([this.frame.buffer]);
		this.sheetDraw = new Draw(device, fog, 'vs', 'fs', { depthWrite: false, depthCompare: 'less', blend: BLEND });
		this.postDraw = new Draw(device, scene, 'full_vs', 'post_fs', { depth: false, lines: false, format: this.app.gpu.format });

		this.floorIndex = indexed(device, grid(SAMPLES));
		this.sheetIndex = indexed(device, grid(SHEET_N));
		const props = this.world.props;
		this.props = buffer(device, new Float32Array(props.data), GPUBufferUsage.VERTEX);
		this.propIndex = indexed(device, new Uint32Array(props.index));
		const body = this.hero.mesh();  // same topology every frame, only the vertices move
		this.body = buffer(device, new Float32Array(body.data), GPUBufferUsage.VERTEX);
		this.bodyIndex = indexed(device, new Uint32Array(body.index));
	}

	// What the video turns off, from the URL or else from the shot: ?sheets=2|4|8|16, ?stir=0,
	// ?refill=0&damping=1&vorticity=0 (the first version of the sim: nothing pushed back toward
	// rest, no confinement), ?simview=1 (T), ?stick=tiny|medium|long, ?drift=0.3 (m/s: the sheets
	// slide their pattern along), ?depth=1.2 (m: a deeper fog), ?thickness=0.7 (the opacity of all
	// the sheets together: a thicker fog). The shot also places the hero
	// and sets the camera's arm.
	_switches() {
		const { params } = this.app, set = this.shot?.set ?? {}, sim = this.sim, hero = this.hero;
		const opt = (name, normal) => params.get(name) ?? set[name] ?? normal;
		this.thickness = Number(opt('thickness', this.thickness));
		this.showLayers(Number(opt('sheets', this.layerCount)));
		this.stir = Number(opt('stir', 1)) !== 0;
		sim.refill = Number(opt('refill', sim.refill));
		sim.vorticity = Number(opt('vorticity', sim.vorticity));
		sim.damping = Number(opt('damping', sim.damping));
		this.simView = Number(opt('simview', 0)) !== 0;
		this.fogDepth = Number(opt('depth', this.fogDepth));
		this.drift = Number(opt('drift', this.drift));
		hero.setStick(opt('stick', hero.stickName));
		if (!this.shot) return;
		const [x, z] = this.shot.at;
		hero.place([x, this.world.heightAt(x, z), z]);
		hero.modelYaw = this.shot.go[0][1] * Math.PI / 180;
		Object.assign(hero, this.shot.cam);
	}

	// A cut in a shot: the fog starts again, still and full, the hero at [x, z], facing `yaw`.
	_fresh([x, z], yaw) {
		this.sim.resize(this.sim.cells);
		this._bindSim();
		this.hero.place([x, this.world.heightAt(x, z), z]);
		this.hero.modelYaw = yaw;
	}

	// Shows `count` sheets, bottom first (the reveal: 16, 4, 1), with the opacity that keeps the
	// same total thickness.
	showLayers(count) {
		this.shown = Math.min(Math.max(count, 1), this.layerCount);
		this.opacity = 1 - (1 - this.thickness) ** (1 / this.shown);
	}

	// Keeps the sheets centred on the player, snapped to their vertex spacing; the sim view (T)
	// covers the sim.
	follow() {
		const p = this.hero.pos, s = this.spacing, corner = this.sim.origin(), half = this.sim.size() / 2;
		this.center = [Math.round(p[0] / s) * s, Math.round(p[2] / s) * s];
		this.simViewCenter = [corner[0] + half, corner[1] + half];
	}

	update(dt) {
		const { input, testing } = this.app, hero = this.hero;
		this.time += dt;
		if (this.shot) {  // the shot's inputs, not the keyboard's
			hero.update(dt, play(this.shot, hero, this.shot.frame++, (at, yaw) => this._fresh(at, yaw)));
			this.sim.step(dt, hero.pos, this.stir ? hero.splats : [], this.app.timer);
			this.follow();
			return;
		}
		for (const button of input.clicks) {  // the first click captures the mouse, as in Godot
			if (!input.locked && !testing) input.lock();
			else if (button === 0) hero.slash();
			else if (button === 2) hero.wave();
		}
		if (input.dx || input.dy) hero.look(input.dx, input.dy);
		for (const [key, stick] of [['Digit1', 'tiny'], ['Digit2', 'medium'], ['Digit3', 'long']])
			if (input.hit(key)) hero.setStick(stick);
		if (input.hit('KeyQ') || input.hit('ControlLeft') || input.hit('ControlRight')) hero.dash();
		if (input.hit('KeyT')) this.simView = !this.simView;
		if (input.hit('KeyL')) this.showLayers(LAYER_STEPS[(LAYER_STEPS.indexOf(this.shown) + 1) % LAYER_STEPS.length]);
		if (input.hit('KeyK')) this.wire = !this.wire;
		if (input.hit('KeyO')) this.sim.obstaclesOn = !this.sim.obstaclesOn;
		if (input.hit('KeyG')) {
			this.sim.resize(AREAS[(AREAS.indexOf(this.sim.cells) + 1) % AREAS.length]);
			this._bindSim();
		}
		hero.update(dt, (code) => input.key(code));
		this.sim.step(dt, hero.pos, this.stir ? hero.splats : [], this.app.timer);
		this.follow();
	}

	render() {
		const { device, canvas, timer } = this.app;
		this._targets();
		const cam = this.hero.camera();
		const viewProj = multiply(perspective((this.shot?.fov ?? 70) * Math.PI / 180, canvas.width / canvas.height, NEAR, FAR), viewMatrix(cam.pos, cam.right, cam.up, cam.back));
		const f = this.frame, corner = this.sim.origin();
		f.data.set(viewProj, 0);
		f.data.set(invert(viewProj), 16);
		f.set(8, [...cam.pos, this.time]);
		f.set(9, [corner[0], corner[1], this.sim.size(), this.sim.cell]);
		f.set(10, [this.center[0], this.center[1], this.opacity, 1]);
		f.set(11, [+this.simView, +this.wire, NEAR, FAR]);
		f.set(12, [canvas.width, canvas.height, 1, this.shown]);
		this.world.wisps.forEach((w, i) => f.set(13 + i, [...w, 0]));
		f.set(16, [this.drift, this.fogDepth, 0, 0]);
		f.upload();
		device.queue.writeBuffer(this.body, 0, new Float32Array(this.hero.mesh().data));

		const w = +this.wire;
		const encoder = device.createCommandEncoder();
		let pass = encoder.beginRenderPass({
			colorAttachments: [{ view: this.hdrView, loadOp: 'clear', storeOp: 'store', clearValue: [0, 0, 0, 1] }],
			depthStencilAttachment: { view: this.depthView, depthLoadOp: 'clear', depthClearValue: 1, depthStoreOp: 'store' },
			timestampWrites: timer.pass('opaque'),
		});
		this.skyDraw.use(pass, false);
		pass.draw(3);
		this.floorDraw.use(pass, this.wire);
		drawIndexed(pass, this.floorIndex[w]);
		this.litDraw.use(pass, this.wire);
		pass.setVertexBuffer(0, this.props);
		drawIndexed(pass, this.propIndex[w]);
		pass.setVertexBuffer(0, this.body);
		drawIndexed(pass, this.bodyIndex[w]);
		pass.end();

		// The sheets test against the opaque depth and read it for their soft edge.
		pass = encoder.beginRenderPass({
			colorAttachments: [{ view: this.hdrView, loadOp: 'load', storeOp: 'store' }],
			depthStencilAttachment: { view: this.depthView, depthReadOnly: true },
			timestampWrites: timer.pass('fog'),
		});
		// SwiftShader takes ~0.4 s for the sheets: in test mode they are drawn every 15th frame
		// (and while reading back, for the screenshot); the sim and the hero still run every frame.
		this.renders = (this.renders ?? 0) + 1;
		this.sheetsDrawn = !this.app.testing || this.renders % 15 === 0 || this._t?.reading;
		if (this.sheetsDrawn) {
			this.sheetDraw.use(pass, this.wire);
			drawIndexed(pass, this.sheetIndex[w], this.shown);
		}
		pass.end();

		pass = encoder.beginRenderPass({
			colorAttachments: [{ view: this.app.output(), loadOp: 'clear', storeOp: 'store' }],
			timestampWrites: timer.pass('post'),
		});
		this.postDraw.use(pass, false);
		pass.draw(3);
		pass.end();
		timer.resolve(encoder);
		device.queue.submit([encoder.finish()]);
	}

	// The draws that read the sim's textures, after G rebuilt them.
	_bindSim() {
		this.shared[2] = this.sim.state[0];
		this.floorDraw.bind([...this.shared, null, null, this.sim.solid]);
		if (this.depth) this.sheetDraw.bind([...this.shared, this.depth]);
	}

	// The HDR colour and the depth at the canvas size; the draws that read them are rebound.
	_targets() {
		const { device, canvas } = this.app;
		if (this.hdr?.width === canvas.width && this.hdr?.height === canvas.height) return;
		this.hdr?.destroy();
		this.depth?.destroy();
		const usage = GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING;
		this.hdr = device.createTexture({ size: [canvas.width, canvas.height], format: 'rgba16float', usage });
		this.depth = device.createTexture({ size: [canvas.width, canvas.height], format: 'depth32float', usage });
		this.hdrView = this.hdr.createView();
		this.depthView = this.depth.createView();
		this.sheetDraw.bind([...this.shared, this.depth]);
		this.postDraw.bind([this.frame.buffer, null, null, null, null, this.hdr]);
	}

	hud() {
		const h = this.hero, s = this.sim;
		this.app.hud(`${Math.round(this.app.fps)} fps   stick ${h.stickName} (${h.stickLength.toFixed(1)} m)   ${this.shown} sheets   ` +
			`sim ${s.cells}² × ${s.cell.toFixed(3)} m   ${h.splats.length} splats   ` +
			`obstacles ${s.obstaclesOn ? s.obstacleCount : 'off'}\n${this.app.timer.text()}\n${keys(HELP)}`);
	}

	// tests/test_fog.gd's schedule (frames at 60 fps), then the sim's state read back.
	test(frame) {
		const { test } = this.app, hero = this.hero;
		const t = this._t ??= { stir: {}, ring: false, dash: 0 };
		if (frame > 230) return;  // waiting for the read-back
		if (frame === 20) {  // G there and back: the textures are rebuilt and every draw rebound
			for (let i = 0; i < AREAS.length; i++) {
				this.sim.resize(AREAS[(AREAS.indexOf(this.sim.cells) + 1) % AREAS.length]);
				this._bindSim();
			}
		} else if (frame === 60) {
			const p = hero.pos, g = this.world.heightAt(p[0], p[2]);
			test.check(hero.onFloor, 'hero stands on the ground');
			test.check(Math.abs(p[1] - g) < 0.15, `feet on the wavy floor (${p[1].toFixed(2)} vs ${g.toFixed(2)})`);
			hero.setStick('long');
			hero.slash();
		} else if (frame === 100) {
			hero.setStick('tiny');
			hero.slash();
		} else if (frame === 140) {
			hero.setStick('medium');
			hero.wave();
		} else if (frame === 200) {
			t.dashFrom = [...hero.pos];
			hero.dash();
		} else if (frame === 215) {
			t.dashTo = [...hero.pos];
		} else if (frame === 230) {
			const stir = Object.entries(t.stir).map(([k, v]) => `${k} ${v.toFixed(1)}`).join(', ');
			test.check((t.stir.long ?? 0) > 3 * (t.stir.tiny ?? 0), `long stick stirs more than tiny (${stir})`);
			test.check((t.stir.long ?? 0) > 0, 'the long slash reaches the fog');
			test.check(t.ring, 'wave attack makes a ring');
			test.check(t.dash > 15, `dash pushes the fog at ${t.dash.toFixed(1)} m/s`);
			t.reading = true;
			this._checkSim(t).then(() => {
				this._checkMapping();
				this._checkSheets();
				this.hud();
				const finish = () => this.sheetsDrawn ? test.done() : requestAnimationFrame(finish);  // a screenshot with the fog
				finish();
			});
			return;
		}
		if (hero.attack === 'slash')
			for (const s of hero.splats.slice(1)) t.stir[hero.stickName] = (t.stir[hero.stickName] ?? 0) + length(s.vel);  // [0] is the body
		if (hero.splats.some((s) => s.ring && s.ring[0] > 0)) t.ring = true;
		t.dash = Math.max(t.dash, length(hero.splats[0].vel));
	}

	// The sim on the GPU: cleared and moving along the dash, under the hero, untouched far away.
	async _checkSim(t) {
		const { device, test } = this.app, sim = this.sim, n = sim.cells;
		const read = device.createBuffer({ size: n * n * 8, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ });
		const encoder = device.createCommandEncoder();
		encoder.copyTextureToBuffer({ texture: sim.state[0] }, { buffer: read, bytesPerRow: n * 8 }, [n, n]);
		device.queue.submit([encoder.finish()]);
		const origin = [...sim.originCell];
		await read.mapAsync(GPUMapMode.READ);
		const half = new Uint16Array(read.getMappedRange());
		const cellAt = (i, j) => [0, 1, 2, 3].map((c) => f16(half[(j * n + i) * 4 + c]));
		const at = (p) => cellAt(Math.floor(p[0] / sim.cell) - origin[0], Math.floor(p[2] / sim.cell) - origin[1]);
		test.check(half.every((h) => (h & 0x7c00) !== 0x7c00), 'sim state is finite');
		let density = 0, speed = 0;
		for (let k = 0; k <= 8; k++) {
			const s = at(lerp3(t.dashFrom, t.dashTo, k / 8));
			density += s[2] / 9;
			speed = Math.max(speed, Math.hypot(s[0], s[1]));
		}
		test.check(length([t.dashTo[0] - t.dashFrom[0], 0, t.dashTo[2] - t.dashFrom[2]]) > 2.5, 'the dash covered ground');
		test.check(density < 0.6, `fog cleared along the dash (mean density ${density.toFixed(2)})`);
		test.check(speed > 0.3, `the air still moves along the dash (${speed.toFixed(2)} m/s)`);
		let far = 0, farSpeed = 0;
		for (const [ci, cj] of [[0, 0], [n - 12, 0], [0, n - 12], [n - 12, n - 12]])  // the corners, ~10 m away
			for (let j = cj; j < cj + 12; j++)
				for (let i = ci; i < ci + 12; i++) {
					const s = cellAt(i, j);
					far += s[2] / (4 * 144);
					farSpeed = Math.max(farSpeed, Math.hypot(s[0], s[1]));
				}
		test.check(Math.abs(far - 1) < 0.05 && farSpeed < 0.5, `far field still (density ${far.toFixed(3)}, speed ${farSpeed.toFixed(2)} m/s)`);
		await this._checkObstacles(cellAt, origin);
		read.unmap();
	}

	// The trunks and stones in the sim: solid cells where the CPU puts them, still and full inside,
	// and no flow into them from the cells beside.
	async _checkObstacles(cellAt, origin) {
		const { device, test } = this.app, sim = this.sim, n = sim.cells;
		const read = device.createBuffer({ size: n * n * 4, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ });
		const encoder = device.createCommandEncoder();
		encoder.copyTextureToBuffer({ texture: sim.solid }, { buffer: read, bytesPerRow: n * 4 }, [n, n]);
		device.queue.submit([encoder.finish()]);
		await read.mapAsync(GPUMapMode.READ);
		const dist = new Float32Array(read.getMappedRange()).slice();
		read.unmap();
		const solid = (i, j) => i >= 0 && j >= 0 && i < n && j < n && dist[j * n + i] < 0;
		const inGrid = this.world.stones.filter((st) => {
			const i = Math.floor(st.x / sim.cell) - origin[0], j = Math.floor(st.z / sim.cell) - origin[1];
			return i >= 4 && j >= 4 && i < n - 4 && j < n - 4;
		});
		const hit = inGrid.filter((st) => solid(Math.floor(st.x / sim.cell) - origin[0], Math.floor(st.z / sim.cell) - origin[1]));
		test.check(inGrid.length > 0 && hit.length === inGrid.length, `the stones in the sim are solid (${hit.length} / ${inGrid.length}, ${sim.obstacleCount} obstacles sent)`);
		let cells = 0, still = 0, full = 0, inward = 0, beside = 0;
		for (let j = 0; j < n; j++)
			for (let i = 0; i < n; i++) {
				const s = cellAt(i, j);
				if (solid(i, j)) {
					cells++;
					if (Math.hypot(s[0], s[1]) < 1e-3) still++;
					if (Math.abs(s[2] - 1) < 1e-2) full++;
					continue;
				}
				const into = Math.max(solid(i + 1, j) ? s[0] : 0, solid(i - 1, j) ? -s[0] : 0, solid(i, j + 1) ? s[1] : 0, solid(i, j - 1) ? -s[1] : 0);
				if (solid(i + 1, j) || solid(i - 1, j) || solid(i, j + 1) || solid(i, j - 1)) beside++;
				inward = Math.max(inward, into);
			}
		test.check(cells > 0 && still === cells && full === cells, `obstacle cells still and full of fog (${still}, ${full} of ${cells})`);
		test.check(beside > 0 && inward < 1e-3, `no flow into the obstacles (${beside} cells beside them, at most ${inward.toFixed(4)} m/s inward)`);
	}

	_checkMapping() {
		const { test } = this.app, sim = this.sim, saved = sim.originCell;
		const near = (a, b) => Math.abs(a[0] - b[0]) < 1e-6 && Math.abs(a[1] - b[1]) < 1e-6;
		sim.originCell = [-64, -64];
		test.check(near(sim.toGrid([0, 0, 0]), [63.5, 63.5]), 'world 0 between cells 63 and 64');
		test.check(near(sim.toGrid([-8 + 0.0625, 0, -8 + 0.0625]), [0, 0]), "cell 0's centre");
		test.check(sim.pack(this.hero.splats, this.hero.splats.length).byteLength === MAX_SPLATS * FLOATS_PER_SPLAT * 4, 'splat buffer size');
		this.follow();
		const corner = sim.origin(), half = sim.size() / 2;
		test.check(near(this.simViewCenter, [corner[0] + half, corner[1] + half]), 'the ground view covers the sim');
		sim.originCell = saved;
		this.follow();
	}

	_checkSheets() {
		for (const n of [this.layerCount, 4, 1]) {
			this.showLayers(n);
			this.app.test.check(Math.abs(1 - (1 - this.opacity) ** n - this.thickness) < 1e-4, `${n} sheets keep the fog's thickness`);
		}
		this.showLayers(this.layerCount);
	}
}

// A render pipeline in both topologies (K draws every mesh as lines: WebGPU has no line polygon
// mode), each with its own bind group (layouts are 'auto').
class Draw {
	constructor(device, module, vs, fs, { buffers = [], blend, depth = true, depthWrite, depthCompare, lines = true, format = 'rgba16float' }) {
		this.device = device;
		this.pipes = (lines ? ['triangle-list', 'line-list'] : ['triangle-list']).map((topology) => device.createRenderPipeline({
			layout: 'auto',
			vertex: { module, entryPoint: vs, buffers },
			fragment: { module, entryPoint: fs, targets: [{ format, blend }] },
			primitive: { topology },
			depthStencil: depth ? { format: 'depth32float', depthWriteEnabled: depthWrite, depthCompare } : undefined,
		}));
	}
	bind(entries) {
		this.groups = this.pipes.map((p) => bindGroup(this.device, p, entries));
		return this;
	}
	use(pass, wire) {
		const i = wire ? this.pipes.length - 1 : 0;
		pass.setPipeline(this.pipes[i]);
		pass.setBindGroup(0, this.groups[i]);
	}
}

function buffer(device, data, usage) {
	const b = device.createBuffer({ size: data.byteLength, usage: usage | GPUBufferUsage.COPY_DST });
	device.queue.writeBuffer(b, 0, data);
	return b;
}

// Triangles and their edges (the wireframe), as index buffers.
function indexed(device, triangles) {
	return [triangles, edges(triangles)].map((index) => ({ buffer: buffer(device, index, GPUBufferUsage.INDEX), count: index.length }));
}

function drawIndexed(pass, { buffer, count }, instances = 1) {
	pass.setIndexBuffer(buffer, 'uint32');
	pass.drawIndexed(count, instances);
}

function f16(h) {
	const e = (h >> 10) & 31, m = h & 1023, s = h & 0x8000 ? -1 : 1;
	return s * (e === 0 ? m * 2 ** -24 : (1 + m / 1024) * 2 ** (e - 15));
}

start(FogScene);
