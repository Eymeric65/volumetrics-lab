// Renders the clips of the video about the smoke: the shots of smoke/capture.js, stepped frame by
// frame in headless Chrome (on the GPU) and encoded by ffmpeg as ProRes 422 HQ, Rec.709, no sound.
// No dependencies: Node's http and WebSocket, Chrome's DevTools protocol, ffmpeg.
//
//   node tests/capture.mjs <clip | all> [--out dir] [--height 2160] [--still 0.5,3,7] [--swiftshader]
//
//   node tests/capture.mjs 29                 29_final.mov (a clip by its number or its name)
//   node tests/capture.mjs 15 --still 6       15_three_shapes@6.00.png instead: one frame, to check a look
//
// A page draws a frame when asked (window.capture.frame(i)) and posts its pixels back here. A
// split screen is two pages with the same camera, each one half of the frame.
import { CHROME } from './chrome.mjs';
import { createServer } from 'node:http';
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import { spawn } from 'node:child_process';
import { extname, join, resolve } from 'node:path';
import { tmpdir } from 'node:os';

// The clips: the page's shots (?capture=...), side by side when there are two.
const CLIPS = {
	'04_my_smoke_greenscreen': ['greenscreen'],
	'12_cubes_diamond': ['diamond'],
	'14_cubes_sphere': ['sphere'],
	'15_three_shapes': ['shapes'],
	'18_cubes_to_drawn': ['wipe'],
	'20_flat': ['flat'],
	'23_absorption': ['absorption'],
	'26_lit_no_noise': ['lit'],
	'29_final': ['final'],
	'34_10fps': ['10fps'],
	'36_full_vs_quarter': ['res-full', 'res-half'],
	'38_grid_vs_box': ['box-grid', 'box-smoke'],
	'39_final_corridor': ['corridor'],
	'42_match_black': ['match-black'],
	'42_match_white': ['match-white'],
	'42_match_shadow': ['match-shadow'],
	'43_negev_black': ['negev-black'],
	'43_negev_white': ['negev-white'],
	'43_negev_shadow': ['negev-shadow'],
};
const FPS = '24000/1001', FPS_N = 24000 / 1001;

const root = resolve(import.meta.dirname, '..');
const args = process.argv.slice(2);
const flag = (name, fallback) => {
	const i = args.indexOf(`--${name}`);
	return i < 0 ? fallback : name === 'swiftshader' ? true : args[i + 1];
};
const which = args[0];
const names = Object.keys(CLIPS).filter((n) => which === 'all' || n === which || n.split('_')[0] === which);
if (!names.length) {
	console.error(`usage: node tests/capture.mjs <clip | all> [--out dir] [--height 2160] [--still t,t] [--swiftshader]\nclips: ${Object.keys(CLIPS).join(', ')}`);
	process.exit(2);
}
const outDir = resolve(flag('out', 'out'));
const H = Number(flag('height', 2160)), W = Math.round(H * 16 / 9);
const stills = flag('still')?.split(',').map(Number);
await mkdir(outDir, { recursive: true });

// --- The repo over http, and where the pages post their frames.

const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.wgsl': 'text/plain', '.css': 'text/css', '.json': 'application/json' };
const posted = new Map();  // pane -> the pixels of its last frame
const server = createServer(async (req, res) => {
	const url = new URL(req.url, 'http://x');
	if (req.method === 'POST') {
		const chunks = [];
		for await (const c of req) chunks.push(c);
		posted.set(Number(url.searchParams.get('pane')), Buffer.concat(chunks));
		res.writeHead(204).end();
		return;
	}
	const path = join(root, decodeURIComponent(url.pathname));
	try {
		const body = await readFile(path.endsWith('/') ? join(path, 'index.html') : path);
		res.writeHead(200, { 'content-type': TYPES[extname(path)] ?? 'text/html' });
		res.end(body);
	} catch {
		res.writeHead(404).end();
	}
}).listen(0);
const port = server.address().port;

const profile = await mkdtemp(join(tmpdir(), 'vl-capture-'));
const mac = process.platform === 'darwin';
const chrome = spawn(CHROME, ['--headless=new', '--remote-debugging-port=0', `--user-data-dir=${profile}`,
	'--enable-unsafe-webgpu', ...(flag('swiftshader') ? ['--use-webgpu-adapter=swiftshader']
		: mac ? ['--use-angle=metal', '--ignore-gpu-blocklist']  // the real GPU, headless: Metal on a Mac, Vulkan on Linux
		: ['--enable-features=Vulkan', '--use-angle=vulkan', '--ignore-gpu-blocklist']),
	'--no-first-run', '--no-default-browser-check', 'about:blank'], { stdio: ['ignore', 'ignore', 'pipe'] });
const wsUrl = await new Promise((ok, fail) => {
	let err = '';
	chrome.stderr.on('data', (d) => {
		err += d;
		const m = err.match(/DevTools listening on (ws:\S+)/);
		if (m) ok(m[1]);
	});
	setTimeout(() => fail(new Error('chrome did not start:\n' + err)), 15000);
});
const ws = new WebSocket(wsUrl);
await new Promise((ok) => ws.addEventListener('open', ok));
let id = 0, failed = false;
const pending = new Map();
ws.addEventListener('message', (e) => {
	const m = JSON.parse(e.data);
	if (m.id && pending.has(m.id)) {
		pending.get(m.id)(m);
		pending.delete(m.id);
	} else if (m.method === 'Runtime.exceptionThrown') {
		console.error('page: ' + (m.params.exceptionDetails.exception?.description ?? m.params.exceptionDetails.text));
		failed = true;
	} else if (m.method === 'Runtime.consoleAPICalled' && ['error', 'warning'].includes(m.params.type)) {
		console.error('page: ' + m.params.args.map((a) => a.value ?? a.description ?? '').join(' '));
		if (m.params.type === 'error') failed = true;
	}
});
const send = (method, params = {}, sessionId) => new Promise((ok, fail) => {
	pending.set(++id, (m) => (m.error ? fail(new Error(`${method}: ${m.error.message}`)) : ok(m.result)));
	ws.send(JSON.stringify({ id, method, params, sessionId }));
});

// A page on one shot, ready to draw: {info, frame(i, post)}.
async function openPane(shot, pane, w) {
	const { targetId } = await send('Target.createTarget', { url: 'about:blank' });
	const { sessionId } = await send('Target.attachToTarget', { targetId, flatten: true });
	await send('Runtime.enable', {}, sessionId);
	const evaluate = async (expression) => {
		const r = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true }, sessionId);
		if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text);
		return r.result.value;
	};
	await send('Page.navigate', { url: `http://localhost:${port}/smoke/?` + new URLSearchParams({ capture: shot, pane, w, h: H, fps: FPS_N }) }, sessionId);
	let info;
	for (let i = 0; i < 600 && !info && !failed; i++) {
		await new Promise((ok) => setTimeout(ok, 100));
		info = await evaluate('window.capture && JSON.parse(JSON.stringify(window.capture))').catch(() => null);
	}
	if (!info || info.error) throw new Error(`${shot}: ${info?.error ?? 'the page never got ready'}`);
	return { info, frame: (i, post) => evaluate(`capture.frame(${i}, ${post})`), close: () => send('Target.closeTarget', { targetId }) };
}

// --- One clip at a time.

const t00 = Date.now();
for (const name of names) {
	const shots = CLIPS[name];
	const w = W / shots.length;
	const panes = await Promise.all(shots.map((s, k) => openPane(s, k, w)));
	const { frames, bgra, gpu, fps } = panes[0].info;
	// The frame: the panes side by side, a hard line between them (2 px at 1080p).
	const line = Math.round(H / 1080) * 2;
	const compose = () => {
		if (panes.length === 1) return posted.get(0);
		const out = Buffer.alloc(W * H * 4);
		for (let y = 0; y < H; y++) panes.forEach((_, k) => posted.get(k).copy(out, (y * W + k * w) * 4, y * w * 4, (y + 1) * w * 4));
		for (let y = 0; y < H; y++) for (let k = 1; k < panes.length; k++) out.fill(255, (y * W + k * w - line / 2) * 4, (y * W + k * w + line / 2) * 4);
		return out;
	};
	const ffmpeg = (to, extra) => {
		const ff = spawn('ffmpeg', ['-y', '-loglevel', 'error', '-f', 'rawvideo', '-pix_fmt', bgra ? 'bgra' : 'rgba', '-s', `${W}x${H}`,
			'-framerate', FPS, '-i', '-', ...extra, to], { stdio: ['pipe', 'inherit', 'inherit'] });
		return { ff, done: new Promise((ok) => ff.on('close', ok)) };
	};
	const write = async (ff, buf) => {
		if (!ff.stdin.write(buf)) await new Promise((ok) => ff.stdin.once('drain', ok));
	};
	const t0 = Date.now();
	if (stills) {
		const wanted = stills.map((t) => Math.round(t * fps));
		for (let i = 0; i <= Math.max(...wanted) && !failed; i++) {
			const post = wanted.includes(i);
			await Promise.all(panes.map((p) => p.frame(i, post)));
			if (!post) continue;
			const file = join(outDir, `${name}@${(i / fps).toFixed(2)}.png`);
			const { ff, done } = ffmpeg(file, ['-frames:v', '1']);
			await write(ff, compose());
			ff.stdin.end();
			if (await done) failed = true;
			console.log(`${name}  ${(i / fps).toFixed(2)} s  -> ${file}`);
		}
	} else {
		const file = join(outDir, `${name}.mov`);
		const { ff, done } = ffmpeg(file, ['-vf', 'scale=out_color_matrix=bt709:out_range=tv,format=yuv422p10le,setparams=color_primaries=bt709:color_trc=bt709:colorspace=bt709:range=tv',
			'-c:v', 'prores_ks', '-profile:v', '3', '-vendor', 'apl0', '-color_primaries', 'bt709', '-color_trc', 'bt709',
			'-colorspace', 'bt709', '-color_range', 'tv', '-an', '-r', FPS]);
		for (let i = 0; i < frames && !failed; i++) {
			await Promise.all(panes.map((p) => p.frame(i, true)));
			await write(ff, compose());
			if (i % 24 === 0) process.stdout.write(`\r${name}  ${i}/${frames}`);
		}
		ff.stdin.end();
		if (await done) failed = true;
		console.log(`\r${name}  ${frames} frames, ${(frames / fps).toFixed(2)} s, ${W}x${H}, GPU ${gpu}  (${((Date.now() - t0) / 1000).toFixed(0)} s to render)  -> ${file}`);
	}
	await Promise.all(panes.map((p) => p.close()));
	if (failed) break;
}
if (names.length > 1) console.log(`${((Date.now() - t00) / 1000).toFixed(0)} s in all`);
ws.close();
chrome.kill();
server.close();
await rm(profile, { recursive: true, force: true }).catch(() => {});
process.exit(failed ? 1 : 0);
