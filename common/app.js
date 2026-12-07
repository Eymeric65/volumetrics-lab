// Runs a scene: WebGPU setup, the frame loop, the HUD, H to hide it (?clean: hidden from the start),
// and the test mode used by tests/run.mjs (?test). The way back and the languages are the lab's
// header, <cq-bar> from eymeric.me's kit (common/i18n.js answers its language clicks).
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
import { t, onLang, NO_WEBGPU } from './i18n.js';

export async function start(Scene) {
	const canvas = document.querySelector('canvas');
	const hudEl = document.querySelector('#hud');
	const params = new URLSearchParams(location.search);
	const test = new Test();
	if (params.has('clean') || params.has('test')) document.querySelector('cq-bar')?.remove();  // covers, captures
	let gpu;
	try {
		gpu = await initGPU(canvas);
	} catch (e) {
		showError(e);
		if (params.has('test')) {  // a scene's test can't run without a device
			test.check(false, e.message);
			test.done();
		}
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

// No WebGPU (or no device): eymeric.me's kit draws the panel (<cq-notice>: why, the way back to
// the lab, the article). This page only says which piece it is and what went wrong. Its text
// content is what shows when the kit didn't load.
function showError(e) {
	const missing = !navigator.gpu || e.message === 'No WebGPU adapter.';
	const notice = document.createElement('cq-notice');
	notice.setAttribute('slug', document.querySelector('cq-bar')?.getAttribute('slug') ?? '');
	if (missing) notice.setAttribute('needs', 'webgpu');
	else notice.setAttribute('detail', e.message);
	const draw = () => {
		if (missing) notice.innerHTML = `<p>${t(NO_WEBGPU)}</p>`;
		else notice.textContent = e.message;
	};
	draw();
	onLang(draw);
	document.body.append(notice);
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
