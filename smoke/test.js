// Test mode (node tests/run.mjs smoke): the checks of tests/test_smoke_fill.gd and
// test_smoke_scene.gd, then a smoke thrown in the yard, drawn and read back.
import { ROOM_MIN, ROOM_MAX, DOOR, PRESETS, PRESET_VIA, TUNNEL_EXIT } from './level.js';

export async function runTests(scene) {
	const { test, device } = scene.app;
	const { grid, level, volume, player } = scene;
	// One frame drawn and finished on the GPU per step (main.js draws nothing while one is in flight).
	const frames = async (n) => {
		for (let i = 0; i < n; i++) {
			await scene.nextFrame();
			await device.queue.onSubmittedWorkDone();
		}
	};
	const fill = (label, seed, m3, shape = null) => {
		const t = performance.now();
		grid.fillNow(seed, m3, shape);
		console.log(`${label}: ${grid.filled.length} cells = ${grid.usedM3().toFixed(2)} m3, max arrival ${grid.maxArrival.toFixed(2)} m, sealed ${grid.sealed}, ${(performance.now() - t).toFixed(0)} ms`);
	};
	const centers = () => [...grid.filled].map((i) => grid.cellCenter(grid.coords(i)));
	const outside = ([lo, hi]) => centers().filter((p) => p.some((v, k) => v < lo[k] || v > hi[k])).length;
	// Size of the smoke's bounding box, in metres.
	const extent = () => {
		const cs = [...grid.filled].map((i) => grid.coords(i));
		return [0, 1, 2].map((k) => (Math.max(...cs.map((c) => c[k])) - Math.min(...cs.map((c) => c[k])) + 1) * grid.cell);
	};
	const solidCount = () => grid.solid.reduce((a, b) => a + b, 0);
	try {
		console.log(scene.bakeStats);
		// --- test_smoke_fill.gd
		const room = [ROOM_MIN, ROOM_MAX];
		const roomCenter = [-5.5, 0.1, -5.5];
		fill('sealed room, 27 m3', roomCenter, 27);
		test.check(grid.filled.length === 27000, 'fills 27000 cells (3x3x3 m / 0.1^3)');
		test.check(outside(room) === 0, 'no smoke outside the room');

		fill('sealed room, 60 m3', roomCenter, 60);
		test.check(grid.filled.length === 27000 && grid.sealed, "stops at the room's 27000 cells, sealed");

		level.doorClosed = false;
		grid.bakeBounds(DOOR, level.solids());
		fill('open door, 27 m3', roomCenter, 27);
		test.check(grid.filled.length === 27000, 'spends the whole budget');
		test.check(outside(room) > 0, 'leaks out through the door');
		level.doorClosed = true;
		grid.bakeBounds(DOOR, level.solids());
		fill('door closed again, 60 m3', roomCenter, 60);
		test.check(grid.filled.length === 27000 && grid.sealed, 'sealed again');

		const yard = [-3, 0.1, 5.2];
		fill('yard, 27 m3', yard, 27);
		const [blo, bhi] = grid.box;
		const inBox = centers().every((p) => p.every((v, k) => v > blo[k] && v < bhi[k]));
		const boxM3 = bhi.reduce((a, v, k) => a * (v - blo[k]), 1);
		console.log(`  smoke box ${boxM3.toFixed(1)} m3 of the grid's ${grid.size().reduce((a, b) => a * b).toFixed(0)} m3`);
		test.check(inBox && Math.abs(boxM3 - extent().reduce((a, b) => a * b)) < 1e-6, 'the smoke box holds every smoke cell, tightly');
		const ext = extent();
		const r = Math.cbrt(27 * 3 / (2 * Math.PI));
		console.log(`  extent ${ext.map((v) => v.toFixed(2))}, hemisphere radius ${r.toFixed(2)} m`);
		test.check(Math.abs(ext[0] / 2 - r) < 0.25 && Math.abs(ext[2] / 2 - r) < 0.25, 'about a hemisphere wide');
		test.check(Math.abs(ext[1] - r) < 0.3, 'about a hemisphere tall');
		// Round, not a polyhedron: no smoke cell sticks out much past the hemisphere's radius.
		const far = Math.max(...centers().map((p) => Math.hypot(...p.map((v, k) => v - yard[k]))));
		console.log(`  farthest cell ${far.toFixed(2)} m = ${(far / r).toFixed(3)} r`);
		test.check(far / r < 1.06, 'round: farthest cell within 6 % of the radius');

		// 1.5 x 2.5 m section: 20 m3 is ~5.3 m of corridor, it holds 8.
		fill('corridor, 20 m3', [2, 0.1, -6.25], 20);
		test.check(outside([[-2, 0, -7], [6, 2.5, -5.5]]) === 0, 'stays in the corridor');
		test.check(extent()[0] > 4.5, 'runs along it (> 4.5 m)');

		// The bunker: the 1 m³ chamber, the one-cell tunnel (14 cells south, 20 east, one shared at
		// the turn), and everything else blooms past the block's east face (x -4).
		fill('bunker, 27 m3', PRESETS.Digit5, 27);
		const cs = centers();
		const chamber = cs.filter((p) => p[0] > -6.5 && p[0] < -5.5 && p[2] > -3 && p[2] < -2 && p[1] < 1).length;
		const tunnel = cs.filter((p) => p[0] > -6 && p[0] < -4 && p[2] > -2 && p[2] < -0.6 && p[1] < 0.1).length;
		const east = cs.filter((p) => p[0] > -4).length;
		const exit = grid.arrival[grid.index([-0.05, 0, 0].map((d, k) => Math.floor((TUNNEL_EXIT[k] + d - grid.origin[k]) / grid.cell)))];  // the last tunnel cell
		// The bloom: every cell outside the chamber and the tunnel. Some of it wraps round the block.
		const bloom = [...grid.filled].filter((i) => {
			const p = grid.cellCenter(grid.coords(i));
			const inChamber = p[0] > -6.5 && p[0] < -5.5 && p[2] > -3 && p[2] < -2 && p[1] < 1;
			const inTunnel = p[0] > -6 && p[0] < -4 && p[2] > -2 && p[2] < -0.6 && p[1] < 0.1;
			return !inChamber && !inTunnel;
		});
		const early = bloom.filter((i) => grid.arrival[i] < exit).length;
		console.log(`  chamber ${chamber}, tunnel ${tunnel}, bloom ${bloom.length} cells (${east} east of the block), arrival at the tunnel's exit ${exit.toFixed(2)} m, max ${grid.maxArrival.toFixed(2)} m`);
		test.check(chamber === 1000, 'bunker: fills the 1 m³ chamber');
		test.check(tunnel === 33, 'bunker: fills the tunnel, one cell wide, round the turn');
		test.check(exit > 3.5, 'bunker: the smoke reaches the exit the long way, through the tunnel');
		test.check(bloom.length === 27000 - 1033 && early === 0, 'bunker: no leak, all the rest came out of the tunnel');
		test.check(east > 15000, 'bunker: most of it blooms in front of the exit');

		// Shaped smokes: the budget goes to the cells the shape reaches first, standing on the floor.
		fill('cube in the yard, 27 m3', yard, 27, 'cube');
		test.check(grid.filled.length === 27000 && !grid.sealed && extent().every((v) => Math.abs(v - 3) < 1e-6), 'cube: 27 m³ is exactly a 3 m cube');
		fill('cube in the room, 60 m3', roomCenter, 60, 'cube');
		test.check(grid.filled.length === 27000 && grid.sealed && outside(room) === 0, 'cube: sealed in the room, as the round smoke is');
		fill('cone in the yard, 27 m3', yard, 27, 'cone');
		const coneSize = Math.cbrt(27 * 12 / Math.PI);
		const slab = (lo, hi) => centers().filter((p) => p[1] > lo && p[1] < hi);
		console.log(`  extent ${extent().map((v) => v.toFixed(2))}, base and height ${coneSize.toFixed(2)} m`);
		test.check(grid.filled.length === 27000 && !grid.sealed, 'cone: spends its 27 m³');
		test.check(extent().every((v) => Math.abs(v - coneSize) < 0.25), 'cone: as wide as it is tall');
		test.check(slab(coneSize - 0.3, 99).length < 30 && slab(0, 0.1).length > 1500, 'cone: a wide base, a point at the top');
		fill('heart in the yard, 27 m3', yard, 27, 'heart');
		const top = (x0, x1) => Math.max(...centers().filter((p) => p[0] - yard[0] > x0 && p[0] - yard[0] < x1).map((p) => p[1]));
		console.log(`  extent ${extent().map((v) => v.toFixed(2))}, top ${top(-0.1, 0.1).toFixed(2)} m at the notch, ${top(-1.2, -0.8).toFixed(2)} and ${top(0.8, 1.2).toFixed(2)} m on the lobes, ${slab(0, 0.3).length} cells in the tip`);
		test.check(grid.filled.length === 27000 && !grid.sealed, 'heart: spends its 27 m³');
		test.check(top(-1.2, -0.8) > top(-0.1, 0.1) + 0.3 && top(0.8, 1.2) > top(-0.1, 0.1) + 0.3, 'heart: two lobes over a notch');
		test.check(slab(0, 0.3).length < 60 && grid.arrival[grid.filled[0]] < 2 * grid.cell, 'heart: it stands on its tip and grows from it');
		fill('heart in the yard, 1 m3', yard, 1, 'heart');
		test.check(grid.filled.length === 1000, 'heart: a 1 m³ one still fills');
		// A shape the map is in the way of still spends its budget: out of the bunker, through the tunnel.
		for (const shape of ['cube', 'cone', 'heart']) {
			fill(`${shape} in the bunker, 27 m3`, PRESETS.Digit5, 27, shape);
			const cs = centers();
			const chamber = cs.filter((p) => p[0] > -6.5 && p[0] < -5.5 && p[2] > -3 && p[2] < -2 && p[1] < 1).length;
			const tunnel = cs.filter((p) => p[0] > -6 && p[0] < -4 && p[2] > -2 && p[2] < -0.6 && p[1] < 0.1).length;
			const east = cs.filter((p) => p[0] > -4).length;
			console.log(`  chamber ${chamber}, tunnel ${tunnel}, ${cs.length - chamber - tunnel} cells beyond (${east} east of the block), extent ${extent().map((v) => v.toFixed(2))}`);
			test.check(grid.filled.length === 27000 && !grid.sealed, `${shape} in the bunker: spends the whole budget`);
			test.check(chamber === 1000 && tunnel === 33, `${shape} in the bunker: fills the chamber and the tunnel`);
			test.check(east > 15000, `${shape} in the bunker: it forms again in front of the exit, not round the chamber`);
		}

		// --- test_smoke_scene.gd: every preset, the worker, a shot, an HE, the door, the voxel views.
		for (const p of Object.values(PRESETS)) {
			grid.fillNow(p, scene.volumeM3);
			console.log(`preset ${p}: ${grid.usedM3().toFixed(2)} m3, fill ${grid.fillMs.toFixed(0)} ms`);
		}
		scene.throwAt(PRESETS.Digit1);
		scene.throwAt(PRESETS.Digit2);  // queued behind the first
		await frames(1);
		volume.addHole([-2, 1, 5.2], [-4, 1, 5.2], 0.3, 2);
		volume.addHole([-3, 0, 5.2], [-3, 0, 5.2], 4.5, 4);
		const solids = solidCount();
		scene.toggleDoor();
		const open = solidCount();
		scene.toggleDoor();
		test.check(open < solids && solidCount() === solids, `door: ${solids - open} cells open, the same map once closed`);
		scene.voxels = 2;
		scene.refreshVoxels();
		console.log(`voxel view: ${scene.voxelCount} cubes`);
		test.check(scene.voxelCount > grid.filled.length, 'voxel view shows the smoke and the map');
		scene.setVolume(60);  // replaces the queued yard fill: the yard at 60 m3
		for (let i = 0; grid.busy() && i < 600; i++) await frames(1);
		console.log(`worker fills done (${scene.readyCount} fills), last: ${scene.stats}, ${grid.usedM3().toFixed(2)} m3`);
		test.check(!grid.busy() && Math.abs(grid.usedM3() - 60) < 1e-6, 'worker: the last request wins, the yard at 60 m3');

		// A thrown grenade into the bunker: the smoke starts when it lands, not when the fill is done.
		const starts = [];
		const start = volume.start;
		volume.start = function () {
			starts.push(scene.grenade === null);
			start.call(this);
		};
		scene.throwGrenade(PRESETS.Digit5, PRESET_VIA.Digit5);
		let flight = 0;
		for (let i = 0; (scene.grenade || grid.busy()) && i < 600; i++) {
			await frames(1);
			if (scene.grenade) flight++;
		}
		volume.start = start;
		console.log(`thrown grenade: ${flight} frames in flight, smoke started ${starts.length} time(s), grow time ${volume.growTime.toFixed(2)} s, visible ${volume.visible}, ${grid.filled.length} cells, box max x ${grid.box?.[1][0].toFixed(2)}`);
		test.check(flight > 1 && starts.length === 1 && starts[0], 'throw: the grenade flies, and the smoke starts once, on landing');
		test.check(volume.visible && grid.filled.length === Math.round(scene.volumeM3 / grid.cell ** 3) && grid.box[1][0] > -3, 'throw: the bunker smoke, bloomed past the tunnel');

		// --- A smoke in the yard, grown, a bullet shot through its middle.
		scene.voxels = 0;
		scene.volumeM3 = 27;
		scene.throwAt(PRESETS.Digit2);
		for (let i = 0; grid.busy() && i < 600; i++) await frames(1);
		volume.age = volume.growTime;  // skip the 1.5 s of growth (90 slow frames)
		player.flying = true;
		player.pos = [1, 0.2, 9];
		player.lookAt([-3, 0.9, 5.2]);
		// The same view at each march resolution, through the smoke's box and through the whole grid.
		const covers = {};
		for (const [scale, tight] of [[2, true], [1, true], [4, true], [1, false]]) {
			volume.setScale(scale);
			volume.tight = tight;
			scene.shoot();  // a fresh hole each time: the last one closes after 1 s
			await frames(8);
			const alpha = await readAlpha(device, volume.color);
			const at = (x, y) => alpha.data[Math.floor(y * alpha.h) * alpha.w + Math.floor(x * alpha.w)];
			const cover = alpha.data.filter((a) => a > 0.5).length / alpha.data.length;
			const label = `march 1/${scale}, ${tight ? 'smoke box' : 'whole grid'}`;
			covers[label] = cover;
			console.log(`${label}: ${alpha.w}x${alpha.h}, centre alpha ${at(0.5, 0.5).toFixed(2)}, below it ${at(0.5, 0.6).toFixed(2)}, top ${at(0.5, 0.02).toFixed(2)}, ${(cover * 100).toFixed(1)} % of the screen`);
			test.check(at(0.5, 0.6) > 0.9, `${label}: the smoke is opaque`);
			test.check(at(0.5, 0.5) < 0.5, `${label}: the bullet hole is see-through`);
			test.check(at(0.5, 0.02) === 0, `${label}: no smoke in the sky`);
			test.check(cover > 0.05 && cover < 0.7, `${label}: the smoke covers part of the view`);
		}
		// The smoke's box cuts nothing off: the same smoke as marching the whole grid.
		const gap = Math.abs(covers['march 1/1, smoke box'] - covers['march 1/1, whole grid']);
		test.check(gap < 0.005, `the smoke box draws what the whole grid does (cover differs by ${(gap * 100).toFixed(2)} %)`);
		volume.setScale(2);
		volume.tight = true;
		await frames(4);
		// TEMP view of the bunker (?shape=heart: that shape in the yard instead, &bunker: in the bunker)
		volume.holes = [];
		scene.volumeM3 = 27;
		const shape = new URLSearchParams(location.search).get('shape');
		if (shape) {
			scene.shape = shape;
			const bunker = new URLSearchParams(location.search).has('bunker');
			scene.throwAt(bunker ? PRESETS.Digit5 : PRESETS.Digit2);
			for (let i = 0; grid.busy() && i < 600; i++) await frames(1);
			volume.age = volume.growTime;
			player.pos = bunker ? [3.5, 2.5, -1.2] : [-3, 2.2, 12];
			player.lookAt(bunker ? [-4, 1.5, -1.2] : [-3, 2.2, 5.2]);
			await frames(8);
			scene.hud();
			test.done();
			return;
		}
		scene.throwAt(PRESETS.Digit5);
		for (let i = 0; grid.busy() && i < 600; i++) await frames(1);
		volume.age = volume.growTime * (Number(new URLSearchParams(location.search).get('grow') ?? 1));
		scene.xray = new URLSearchParams(location.search).has('xray');
		player.pos = [1.5, 0.6, 3.6];
		player.lookAt([-4.6, 0.4, -1.2]);
		await frames(6);
		volume.age = volume.growTime * (Number(new URLSearchParams(location.search).get('grow') ?? 1));
		volume.clock = 0; await frames(1);
		scene.hud();
	} catch (e) {
		test.check(false, 'exception ' + (e.stack ?? e));
	}
	test.done();
}

// Reads a texture back: {w, h, row (bytes), bytes}.
async function read(device, tex, texel) {
	const w = tex.width, h = tex.height, row = Math.ceil(w * texel / 256) * 256;
	const buf = device.createBuffer({ size: row * h, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ });
	const enc = device.createCommandEncoder();
	enc.copyTextureToBuffer({ texture: tex }, { buffer: buf, bytesPerRow: row }, [w, h]);
	device.queue.submit([enc.finish()]);
	await buf.mapAsync(GPUMapMode.READ);
	const bytes = new Uint8Array(buf.getMappedRange()).slice();
	buf.destroy();
	return { w, h, row, bytes };
}

// The march target's alpha channel, read back (rgba16float).
async function readAlpha(device, tex) {
	const { w, h, row, bytes } = await read(device, tex, 8);
	const halves = new Uint16Array(bytes.buffer);
	const half = (v) => {
		const e = (v >> 10) & 31, m = v & 1023;
		return (e ? (1 + m / 1024) * 2 ** (e - 15) : m / 1024 * 2 ** -14) * (v >> 15 ? -1 : 1);
	};
	const data = new Float32Array(w * h);
	for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) data[y * w + x] = half(halves[y * row / 2 + x * 4 + 3]);
	return { w, h, data };
}
