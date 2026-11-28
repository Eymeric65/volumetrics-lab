// Runs a scene: WebGPU setup, the frame loop, the HUD, H to hide it (?clean: hidden from the start),
// the language switcher (common/i18n.js), and the test mode used by tests/run.mjs (?test).
//
// A scene is a class: constructor(app), async init(), update(dt), render(), and in test mode
// test(frame), called every frame until it calls app.test.done(). A scene draws its final image
// into app.output() (a view of the canvas's texture).
//
// Test mode renders offscreen: headless Chrome's CPU WebGPU (SwiftShader) loses the device as soon
// as a page draws to its canvas. The last frame is copied to a 2D canvas on top for the
// screenshot, and only one frame is in flight (offscreen, nothing else paces the loop).
import { initGPU, fitCanvas, Timer } from './gpu.js';
import { Input } from './input.js';
import { t, switcher, onLang } from './i18n.js';

const NO_ADAPTER = {
	fr: 'Pas d\'adaptateur WebGPU.',
	en: 'No WebGPU adapter.',
	ja: 'WebGPU アダプターが見つかりません。',
};
const NO_WEBGPU = {
	fr: 'Ce navigateur n\'a pas WebGPU (Chrome, Edge, Safari 26+ ou un Firefox récent).',
	en: 'This browser has no WebGPU (Chrome, Edge, Safari 26+ or a recent Firefox).',
	ja: 'このブラウザには WebGPU がありません（Chrome、Edge、Safari 26 以降、または最新の Firefox）。',
};
const BACK = { fr: 'Labo', en: 'Lab', ja: 'ラボ' };

export async function start(Scene) {
	const canvas = document.querySelector('canvas');
	const hudEl = document.querySelector('#hud');
	const params = new URLSearchParams(location.search);
	const test = new Test();
	corner(params.has('clean'));
	let gpu;
	try {
		gpu = await initGPU(canvas);
	} catch (e) {
		const message = !navigator.gpu ? t(NO_WEBGPU) : e.message === 'No WebGPU adapter.' ? t(NO_ADAPTER) : e.message;
		const div = document.createElement('div');
		div.id = 'error';
		div.textContent = message;
		document.body.append(div);
		console.log('FAIL ' + e.message);
		test.done();
		return;
	}
	fitCanvas(canvas);
	const app = {
		gpu, canvas, params, test,
		device: gpu.device,
		input: new Input(canvas),
		timer: new Timer(gpu),
		testing: params.has('test'),
		fps: 0,
		hud: (text) => { if (hudEl.textContent !== text) hudEl.textContent = text; },
		output: () => app.testing ? offscreen(gpu).createView() : gpu.context.getCurrentTexture().createView(),
	};
	if (app.testing) test.beforeDone = () => showOffscreen(gpu);
	if (params.has('clean')) hudEl.classList.add('hidden');  // for covers and clean captures (H brings it back)
	const scene = new Scene(app);
	await scene.init();
	let last = performance.now();
	let frame = 0;
	let hudTimer = 0;
	const tick = (now) => {
		const real = Math.min((now - last) / 1000, 0.1);
		last = now;
		app.fps = app.fps * 0.95 + (real > 0 ? 1 / real : 0) * 0.05;
		fitCanvas(canvas);
		const input = app.input;
		if (input.hit('KeyH')) hudEl.classList.toggle('hidden');
		const dt = app.testing ? 1 / 60 : Math.min(real, 1 / 20);
		scene.update(dt);
		scene.render();
		app.timer.read();
		hudTimer -= real;
		if (hudTimer <= 0 && !hudEl.classList.contains('hidden')) {
			hudTimer = 0.1;
			scene.hud?.();
		}
		input.reset();
		frame++;
		if (app.testing) {
			scene.test?.(frame - 1);
			if (test.finished) return;
			gpu.device.queue.onSubmittedWorkDone().then(() => requestAnimationFrame(tick));
			return;
		}
		requestAnimationFrame(tick);
	};
	requestAnimationFrame(tick);
}

class Test {
	constructor() {
		this.failures = 0;
		this.finished = false;
	}
	check(ok, what) {
		console.log((ok ? 'ok   ' : 'FAIL ') + what);
		if (!ok) this.failures++;
	}
	async done() {
		if (this.finished) return;
		this.finished = true;
		await this.beforeDone?.();
		console.log(this.failures ? `${this.failures} FAILED` : 'ALL PASSED');
		console.log('TEST DONE');
	}
}

// Top right: the way back to the lab and the language switcher (none with ?clean).
function corner(clean) {
	const back = document.querySelector('#back');
	if (clean) {
		back?.remove();
		return;
	}
	const box = document.createElement('div');
	box.id = 'corner';
	document.body.append(box);
	box.append(switcher());
	if (back) {
		box.append(back);
		const label = back.querySelector('[data-label]');
		const draw = () => { if (label) label.textContent = t(BACK); };
		draw();
		onLang(draw);
	}
}

// Test mode's render target: the canvas's size and format, readable.
let target = null;
function offscreen(gpu) {
	const { canvas, device, format } = gpu;
	if (!target || target.width !== canvas.width || target.height !== canvas.height) {
		target?.destroy();
		target = device.createTexture({
			size: [canvas.width, canvas.height], format,
			usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.COPY_SRC | GPUTextureUsage.TEXTURE_BINDING,
		});
	}
	return target;
}

// The offscreen frame into a 2D canvas over the WebGPU one, for the runner's screenshot.
async function showOffscreen(gpu) {
	if (!target) return;
	const { device, format } = gpu;
	const w = target.width, h = target.height;
	const bytesPerRow = Math.ceil(w * 4 / 256) * 256;
	const buf = device.createBuffer({ size: bytesPerRow * h, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ });
	const enc = device.createCommandEncoder();
	enc.copyTextureToBuffer({ texture: target }, { buffer: buf, bytesPerRow }, [w, h]);
	device.queue.submit([enc.finish()]);
	await buf.mapAsync(GPUMapMode.READ);
	const src = new Uint8Array(buf.getMappedRange());
	const img = new ImageData(w, h);
	const bgra = format.startsWith('bgra');
	for (let y = 0; y < h; y++) {
		for (let x = 0; x < w; x++) {
			const i = y * bytesPerRow + x * 4, o = (y * w + x) * 4;
			img.data[o] = src[i + (bgra ? 2 : 0)];
			img.data[o + 1] = src[i + 1];
			img.data[o + 2] = src[i + (bgra ? 0 : 2)];
			img.data[o + 3] = 255;
		}
	}
	const c2d = document.createElement('canvas');
	c2d.width = w;
	c2d.height = h;
	c2d.style.cssText = 'position:fixed;inset:0;width:100vw;height:100vh';
	c2d.getContext('2d').putImageData(img, 0, 0);
	document.querySelector('canvas').after(c2d);
}
