// The shots of the video about this smoke (?capture=<shot>, rendered by tests/capture.mjs): the
// stages it was built in, each as a clip. A shot is the scene with a rule for the fill, a stage of
// the march, a camera path and a few things to show or hide, played on a clock stepped one frame
// at a time: nothing here reads the wall clock, so a slow machine draws the same frames.
//
//   ?capture=final            the page waits: window.capture.frame(i) draws frame i and posts it
//   ?capture=final&play       the same shot live on the canvas, to look at it
import { fitCanvas } from '../common/gpu.js';
import { add, sub, scale, normalize, lookAxes } from '../common/math.js';
import { PRESETS } from './level.js';
import { Grenade } from './main.js';

const DEG = Math.PI / 180;
const YARD = PRESETS.Digit2, CORRIDOR = PRESETS.Digit3;
const STAGES = ['final', 'flat', 'absorption', 'lit', 'shadow'];  // volume.stage, smoke.wgsl's u.stage

// A camera on a circle round `target`: `az` degrees from +z toward +x, `el` above the horizon.
const orbit = (target, dist, az, el, fov) => ({ target, fov,
	eye: add(target, scale([Math.sin(az * DEG) * Math.cos(el * DEG), Math.sin(el * DEG), Math.cos(az * DEG) * Math.cos(el * DEG)], dist)) });

// The cameras, from the clip's time in seconds. Shots that are cut against each other share one.
const yard = (t) => orbit([-3, 1.0, 5.2], 7.9 - 0.06 * t, 22 - 1.5 * t, 8, 40);
const above = (t) => orbit([-3, 0.6, 5.2], 9.2 - 0.06 * t, 4 - 1.5 * t, 56, 40);  // the cubes: their footprint shows
const half = (t) => orbit([-3, 1.0, 5.2], 10.5 - 0.06 * t, 22 - 1.5 * t, 10, 40);  // each half of a split screen
const wide = (t) => orbit([-1.3, 1.3, 5.4], 9.9 - 0.05 * t, 5 - 1.0 * t, 9, 45);
const corridor = () => ({ eye: [8.3, 1.6, -6.55], target: [2, 1.25, -6.15], fov: 75 });  // a player looking into it
const walk = (t) => {  // a player strafing round the smoke
	const az = (-35 + 14 * t) * DEG;
	return { eye: [-3 + 4.8 * Math.sin(az), 1.6, 5.2 + 4.8 * Math.cos(az)], target: [-3, 1.1, 5.2], fov: 75 };
};

// A machine gun's burst through that smoke, from the camera: 16 bullets in 1.4 s, climbing and
// spreading as the recoil does. Each is a hole from the eye to far behind the smoke.
const BURST = Array.from({ length: 16 }, (_, i) => ({ t: 0.6 + i * 0.09,
	to: [-3.15 + (0.25 + i * 0.045) * Math.sin(i * 2.4), 0.3 + 0.036 * i + 0.07 * Math.sin(i * 1.7), 5.2] }));
const MATCH = { sources: [{ seed: [-3.2, 0.1, 5.2], rule: 'lumps', size: 2.15 }], grenade: false, seconds: 12, world: 0.55,
	noiseFreq: 0.75, noiseDepth: 1.6, puff: [2.0, 0.15, 0.2, 0], sun: [0.3, 0.32, 0.36], street: [-2.05, 0.25, 0.85, 1],
	ambient: { sky: [0.17, 0.24, 0.36], ground: [0.165, 0.137, 0.088], height: 1.25, fill: 0.034 },
	sunYaw: 185, sunElevation: 47, grow: 1.65, growCurve: 'ease', wind: [0.04, -0.016, 0.085, 1], camera: () => ({ eye: [-3, 0.671, 8.28], target: [-3, 0.671, 5.2], fov: 73.74 }) };

// at: where the grenade lands. volume: m³. rule: the fill's (fill_worker.js; none: the fast march).
// sources: several smokes instead, [{seed, rule, volume or size}]. stage: what the march computes.
// cubes: the cells as cubes instead of the smoke, one for every n cells per axis. wipe: [from, to]
// seconds, the drawn smoke replaces the cubes from the left. settled: the clip starts on a grown
// smoke. stutter: pictures per second. scale, tight: the march's resolution and box (volume.js).
// edges: the march box's. chroma: a green screen, no level. seconds: the clip's length.
export const SHOTS = {
	greenscreen: { at: CORRIDOR, camera: corridor, seconds: 8, chroma: true, grenade: false },
	diamond: { rule: 'graph', volume: 12, cubes: 2, camera: above, seconds: 7.5 },
	sphere: { volume: 12, cubes: 2, camera: above, seconds: 7.5 },
	shapes: { sources: [{ seed: [-5.9, 0.1, 5.4], rule: 'cone', size: 1.8 }, { seed: [-1.5, 0.1, 5.4], rule: 'heart', size: 2 },
		{ seed: [3, 0.1, 5.4], rule: 'cube', size: 1.4 }], camera: wide, seconds: 8 },
	wipe: { volume: 12, cubes: 2, stage: 'flat', settled: true, wipe: [3, 4.2], camera: above, seconds: 7 },
	flat: { stage: 'flat', camera: yard, seconds: 7.5 },
	absorption: { stage: 'absorption', camera: yard, seconds: 7.5 },
	lit: { stage: 'lit', camera: yard, seconds: 7.5 },
	final: { camera: yard, seconds: 10 },
	'10fps': { settled: true, stutter: 10, camera: walk, seconds: 6 },
	'res-full': { scale: 1, camera: half, seconds: 7 },
	'res-half': { scale: 2, camera: half, seconds: 7 },
	'box-grid': { volume: 13, tight: false, camera: half, seconds: 7 },  // smaller: its box fits the half frame
	'box-smoke': { volume: 13, tight: true, edges: true, camera: half, seconds: 7 },
	corridor: { at: CORRIDOR, camera: corridor, seconds: 8 },
	// The smoke of a take recorded in CS2 (Dust 2, thrown on open ground), to lay over that take's
	// empty street: its camera, its sun, its size and its speed, at 0.55 of the game's scale so the
	// dome fits the yard. Twice, on black and on white: the pair gives the matte.
	'match-black': { ...MATCH, chroma: 2 },
	'match-white': { ...MATCH, chroma: 3 },
	// Its shadow on the ground, white where the sun gets through (the picture is tonemapped: undo it).
	'match-shadow': { ...MATCH, chroma: 2, stage: 'shadow', tight: false, scale: 1 },
	// The same smoke, grown, shot through.
	'negev-black': { ...MATCH, chroma: 2, settled: true, seconds: 4.5, bullets: BURST },
	'negev-white': { ...MATCH, chroma: 3, settled: true, seconds: 4.5, bullets: BURST },
	'negev-shadow': { ...MATCH, chroma: 2, stage: 'shadow', tight: false, scale: 1, settled: true, seconds: 4.5, bullets: BURST },
};

const THROW = 1;  // seconds of empty scene before the grenade leaves
const SETTLE = 4;  // seconds a `settled` shot runs before its first frame

export async function capture(scene) {
	const { app, grid, volume } = scene;
	const { canvas, device, params } = app;
	const shot = SHOTS[params.get('capture')];
	if (!shot) {
		window.capture = { error: `no shot "${params.get('capture')}": ${Object.keys(SHOTS).join(', ')}` };
		console.error(window.capture.error);
		return;
	}
	const fps = Number(params.get('fps') ?? 24000 / 1001);
	if (app.capturing) {
		canvas.width = Number(params.get('w') ?? 1920);
		canvas.height = Number(params.get('h') ?? 1080);
	}
	const show = scene.show = { chroma: shot.chroma, grenades: [], grenadeSize: 0.12 };
	scene.xray = !!shot.chroma;
	if (shot.sunYaw !== undefined) scene.sunYaw = shot.sunYaw * DEG;
	show.sunElevation = shot.sunElevation;
	if (shot.world) {
		volume.world = shot.world;
		volume.noiseFreq = shot.noiseFreq;
		volume.noiseDepth = shot.noiseDepth;
		volume.sun = shot.sun;
		volume.puff = shot.puff;
		volume.street = shot.street;
		volume.wind = shot.wind;
		volume.growCurve = shot.growCurve;
		volume.ambient = shot.ambient;
		grid.edgeRange *= shot.world;
	}
	volume.stage = Math.max(STAGES.indexOf(shot.stage), 0);
	volume.setScale(shot.scale ?? (shot.stage === 'flat' ? 1 : 2));  // flat: a hard edge, one ray per pixel
	volume.tight = shot.tight ?? true;
	volume.lifetime = Infinity;

	// The fill, done before the first frame: the smoke only waits for its grenade.
	const sources = shot.sources ?? [{ seed: shot.at ?? YARD, volume: shot.volume ?? 27, rule: shot.rule }];
	grid.sources = sources;
	await new Promise((ok) => {
		grid.onReady = ok;
		grid.requestFill(sources[0].seed, 0);
	});
	const buffer = (data) => {
		const b = device.createBuffer({ size: data.byteLength, usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST });
		device.queue.writeBuffer(b, 0, data);
		return b;
	};
	const arrivals = [];  // of the cubes, in fill order: the first n are the ones the growth has reached
	if (shot.cubes) {
		// One cube per block of n × n × n cells, there when the block's first cell is; yellow where the
		// fill started, red where it ended.
		const n = shot.cubes, data = [];
		for (const i of grid.filled) {
			const c = grid.coords(i);
			if (c.some((v) => (v - 1) % n)) continue;
			const a = grid.arrival[i];
			data.push(...c.map((v, k) => grid.origin[k] + (v + n / 2) * grid.cell), grid.cell * n * 0.92, ...hsv(0.13 * (1 - a / grid.maxArrival), 0.75, 1), 1);
			arrivals.push(a);
		}
		show.cubes = buffer(new Float32Array(data));
	}
	let edges = null;
	if (shot.edges) {
		// The march box as twelve thin boxes (its floor is under the ground: drawn just above it).
		const [lo, hi] = volume.marchBox().map((p) => [p[0], Math.max(p[1], 0.02), p[2]]);
		const r = 0.015, boxes = [];
		for (let k = 0; k < 3; k++) for (const a of [0, 1]) for (const b of [0, 1]) {
			const p = [0, 0, 0], q = [0, 0, 0], ka = (k + 1) % 3, kb = (k + 2) % 3;
			p[k] = lo[k] - r;
			q[k] = hi[k] + r;
			p[ka] = (a ? hi : lo)[ka] - r;
			q[ka] = p[ka] + 2 * r;
			p[kb] = (b ? hi : lo)[kb] - r;
			q[kb] = p[kb] + 2 * r;
			boxes.push([p, q]);
		}
		edges = scene.boxesBuffer(boxes);  // shown once the smoke is there
	}

	// --- The clock: `now` is the simulation's, the clip's first frame at `offset`.
	const offset = shot.settled ? SETTLE : 0;
	const throwAt = shot.settled ? 0 : THROW;
	let now = 0, thrown = false, started = false;
	const view = (clip) => {
		const c = shot.camera(clip);
		return { eye: c.eye, axes: lookAxes(c.eye, c.target), fov: c.fov };
	};
	const advance = (to) => {
		const dt = Math.max(to - now, 0);
		now = to;
		show.grenades.forEach((g) => { g.t += dt; });
		if (!thrown && now >= throwAt) {
			// From the camera's right hand, as the player throws; together they land together.
			thrown = true;
			const { eye, axes: [right, up, back] } = view(Math.max(now - offset, 0));
			const hand = add(add(add(eye, scale(back, -0.4)), scale(right, 0.25)), scale(up, -0.2));
			const arc = Math.max(...sources.map((s) => new Grenade(hand, s.seed).arc));
			show.grenades = sources.map((s) => Object.assign(new Grenade(hand, s.seed, null, arc), { t: now - throwAt }));
		}
		if (thrown && !started && show.grenades.every((g) => !g.pos())) {
			started = true;
			volume.start();
			if (shot.grow) volume.growTime = shot.grow;
			show.edges = edges;
		}
		for (const b of shot.bullets ?? []) {
			if (!b.fired && now - offset >= b.t) {
				b.fired = true;
				const { eye } = view(0);
				const dir = normalize(sub(b.to, eye));
				volume.addHole(eye, add(eye, scale(dir, 9)), 0.3 * (shot.world ?? 1), 2);
			}
		}
		volume.update(dt);
	};
	const draw = (clip) => {
		scene.camera = view(clip);
		if (shot.cubes) {
			const x = Math.min(volume.age / volume.growTime, 1);
			const reach = started ? (1 - (1 - x) ** 3) * (grid.maxArrival + 1) : -1;
			let n = 0;
			while (n < arrivals.length && arrivals[n] <= reach) n++;
			show.cubeCount = n;
		}
		if (shot.wipe) show.wipe = (clip - shot.wipe[0]) / (shot.wipe[1] - shot.wipe[0]);
		const flying = show.grenades;
		if (shot.grenade === false) show.grenades = [];  // it flies and lands, unseen
		scene.render();
		show.grenades = flying;
		app.timer.read();
	};
	const step = shot.stutter ? 1 / shot.stutter : 1 / fps;
	for (let t = 0; t < offset - 1e-9; t += step) {
		advance(t);
		draw(0);
		if (app.capturing) await device.queue.onSubmittedWorkDone();
	}

	if (!app.capturing) {  // ?play: the wall clock, then again
		const t0 = performance.now();
		const tick = () => {
			const clip = (performance.now() - t0) / 1000;
			if (clip > shot.seconds) return location.reload();
			fitCanvas(canvas);
			advance(offset + clip);
			draw(clip);
			requestAnimationFrame(tick);
		};
		requestAnimationFrame(tick);
		return;
	}

	// Frame i of the clip, drawn and posted to the server as raw pixels. Frames come in order.
	const adapter = app.gpu.device.adapterInfo ?? {};
	let drawn = -1, picture = null;
	window.capture = {
		frames: Math.round(shot.seconds * fps), fps, w: canvas.width, h: canvas.height,
		bgra: app.gpu.format.startsWith('bgra'), gpu: `${adapter.vendor} ${adapter.architecture}`,
		cells: grid.filled.length, maxArrival: grid.maxArrival, box: grid.box,
		async frame(i, post = true) {
			// A stuttering shot only draws a new picture every 1 / stutter seconds.
			const clip = shot.stutter ? Math.floor(i / fps * shot.stutter + 1e-6) / shot.stutter : i / fps;
			const fresh = clip > drawn;
			if (fresh) {
				advance(offset + clip);
				draw(clip);
				drawn = clip;
			}
			if (!post) return device.queue.onSubmittedWorkDone();
			if (fresh || !picture) picture = (await app.readFrame()).bytes;
			await fetch(`/capture-frame?pane=${params.get('pane') ?? 0}`, { method: 'POST', body: picture });
		},
	};
}

const hsv = (h, s, v) => [5, 3, 1].map((n) => {
	const k = (n + h * 6) % 6;
	return v - v * s * Math.max(0, Math.min(k, 4 - k, 1));
});
