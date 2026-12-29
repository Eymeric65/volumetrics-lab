// Records a shot of the fog (fog/shots.js) for the video: the page is stepped one frame at a time
// in Chrome on the real GPU, each frame's pixels are read back and piped to ffmpeg as ProRes 422 HQ,
// 23.976 fps, Rec.709, no sound. No frame can drop: nothing moves between two steps.
// No dependencies: Node's http and WebSocket, Chrome's DevTools protocol, ffmpeg.
//
//   node tests/record.mjs <shot> [out.mov] [--size 3840x2160] [--frames n] [--query "refill=0.05"] [--hash] [--headed]
//
//   node tests/record.mjs final ~/Movies/final.mov        the whole shot, 4K
//   node tests/record.mjs final --frames 48 --hash         no file: a hash per frame, to compare two runs
//   node tests/record.mjs v1 look.mov --size 960x540       a quick look
//
// Chrome is `google-chrome`, or $CHROME (on a Mac, the binary inside the .app).
import { createServer } from 'node:http';
import { createHash } from 'node:crypto';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { spawn } from 'node:child_process';
import { extname, join, resolve } from 'node:path';
import { tmpdir } from 'node:os';

const root = resolve(import.meta.dirname, '..');
const args = process.argv.slice(2);
const VALUED = ['size', 'frames', 'query'];
const flag = (name) => {
	const i = args.indexOf(`--${name}`);
	return i < 0 ? undefined : VALUED.includes(name) ? args[i + 1] : true;
};
const plain = args.filter((a, i) => !a.startsWith('--') && !VALUED.includes(args[i - 1]?.slice(2)));
const [shot, out = `${shot}.mov`] = plain;
if (!shot) {
	console.error('usage: node tests/record.mjs <shot> [out.mov] [--size 3840x2160] [--frames n] [--query q] [--hash] [--headed]');
	process.exit(2);
}
const [W, H] = (flag('size') ?? '3840x2160').split('x').map(Number);
const FPS = '24000/1001';

// --- The repo over http, and where the page posts its frames.

const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.wgsl': 'text/plain', '.css': 'text/css', '.json': 'application/json' };
let posted = null;  // the pixels of the last frame
const server = createServer(async (req, res) => {
	if (req.method === 'POST') {
		const chunks = [];
		for await (const c of req) chunks.push(c);
		posted = Buffer.concat(chunks);
		res.writeHead(204).end();
		return;
	}
	const path = join(root, decodeURIComponent(new URL(req.url, 'http://x').pathname));
	try {
		const body = await readFile(path.endsWith('/') ? join(path, 'index.html') : path);
		res.writeHead(200, { 'content-type': TYPES[extname(path)] ?? 'text/html' });
		res.end(body);
	} catch {
		res.writeHead(404).end();
	}
}).listen(0);
const port = server.address().port;

// --- Chrome on the real GPU (Metal on a Mac, Vulkan on Linux); nothing may slow a hidden page down.

const profile = await mkdtemp(join(tmpdir(), 'vl-record-'));
const mac = process.platform === 'darwin';
const chrome = spawn(process.env.CHROME ?? 'google-chrome', [...(flag('headed') ? [] : ['--headless=new']),
	'--remote-debugging-port=0', `--user-data-dir=${profile}`, '--enable-unsafe-webgpu', '--ignore-gpu-blocklist',
	...(mac ? ['--use-angle=metal'] : ['--enable-features=Vulkan', '--use-angle=vulkan']),
	'--disable-background-timer-throttling', '--disable-renderer-backgrounding', '--disable-backgrounding-occluded-windows',
	'--window-size=1280,720', '--no-first-run', '--no-default-browser-check', 'about:blank'], { stdio: ['ignore', 'ignore', 'pipe'] });
const wsUrl = await new Promise((ok, fail) => {
	let err = '';
	chrome.on('error', (e) => fail(new Error(`no Chrome (${e.message}): set $CHROME`)));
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
	} else if (m.method === 'Runtime.consoleAPICalled' && m.params.type === 'error') {  // WGSL, validation, a lost device
		console.error('page: ' + m.params.args.map((a) => a.value ?? a.description ?? '').join(' '));
		failed = true;
	}
});
const send = (method, params = {}, sessionId) => new Promise((ok, fail) => {
	pending.set(++id, (m) => (m.error ? fail(new Error(`${method}: ${m.error.message}`)) : ok(m.result)));
	ws.send(JSON.stringify({ id, method, params, sessionId }));
});
const quit = async (code) => {
	ws.close();
	chrome.kill();
	server.close();
	await rm(profile, { recursive: true, force: true }).catch(() => {});
	process.exit(code);
};

const { targetId } = await send('Target.createTarget', { url: 'about:blank' });
const { sessionId } = await send('Target.attachToTarget', { targetId, flatten: true });
await send('Runtime.enable', {}, sessionId);
const evaluate = async (expression) => {
	const r = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true }, sessionId);
	if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text);
	return r.result.value;
};
const query = new URLSearchParams(flag('query') ?? '');
for (const [k, v] of [['shot', shot], ['w', W], ['h', H]]) query.set(k, v);
await send('Page.navigate', { url: `http://localhost:${port}/fog/?${query}` }, sessionId);
let info;
for (let i = 0; i < 300 && !info && !failed; i++) {
	await new Promise((ok) => setTimeout(ok, 100));
	info = await evaluate('window.__shot && JSON.parse(JSON.stringify(window.__shot))').catch(() => null);
}
if (!info) {
	console.error(`${shot}: the page never got ready (is it one of fog/shots.js's?)`);
	await quit(1);
}
if (/swiftshader|llvmpipe/i.test(info.gpu) || !info.gpu) console.error(`warning: not a real GPU? adapter "${info.gpu}"`);
const frames = Math.min(Number(flag('frames') ?? info.frames), info.frames);

// --- The frames, one at a time, into ffmpeg.

let ff = null, encoded = null;
if (!flag('hash')) {
	ff = spawn('ffmpeg', ['-y', '-loglevel', 'error', '-f', 'rawvideo', '-pix_fmt', info.bgra ? 'bgra' : 'rgba', '-s', `${W}x${H}`, '-framerate', FPS, '-i', '-',
		'-vf', 'scale=out_color_matrix=bt709:out_range=tv,format=yuv422p10le,setparams=color_primaries=bt709:color_trc=bt709:colorspace=bt709:range=tv',
		'-c:v', 'prores_ks', '-profile:v', '3', '-vendor', 'apl0', '-color_primaries', 'bt709', '-color_trc', 'bt709',
		'-colorspace', 'bt709', '-color_range', 'tv', '-an', '-r', FPS, resolve(out)], { stdio: ['pipe', 'inherit', 'inherit'] });
	encoded = new Promise((ok) => ff.on('close', ok));
	ff.stdin.on('error', () => { failed = true; });
}
const t0 = Date.now();
for (let i = 0; i < frames && !failed; i++) {
	await evaluate(`__shot.step().then(() => __shot.read()).then((bytes) => fetch('/frame', { method: 'POST', body: bytes })).then(() => 0)`);
	if (posted.length !== W * H * 4) {
		console.error(`frame ${i}: ${posted.length} bytes, not ${W} x ${H} x 4`);
		failed = true;
		break;
	}
	if (i < 3) {  // the first frames are really pictures: not one flat colour
		let lo = 255, hi = 0;
		for (let k = 0; k < posted.length; k += 4 * 97) {
			const v = posted[k + 1];  // green
			lo = Math.min(lo, v);
			hi = Math.max(hi, v);
		}
		if (hi - lo < 16) {
			console.error(`frame ${i} is blank (green ${lo}..${hi})`);
			failed = true;
			break;
		}
		if (i === 0) console.log(`${shot}  ${W}x${H}, ${frames} frames, GPU ${info.gpu}; frame 0 green ${lo}..${hi}`);
	}
	if (flag('hash')) console.log(`${i} ${createHash('sha1').update(posted).digest('hex')}`);
	else {
		if (!ff.stdin.write(posted)) await new Promise((ok) => ff.stdin.once('drain', ok));
		if (i % 24 === 0 && process.stdout.isTTY) process.stdout.write(`\r${shot}  ${i}/${frames}`);
	}
}
if (ff) {
	ff.stdin.end();
	if (await encoded) failed = true;
	const took = (Date.now() - t0) / 1000;
	console.log(`${process.stdout.isTTY ? '\r' : ''}${shot}  ${frames} frames, ${(frames / info.fps).toFixed(2)} s  (${took.toFixed(0)} s to record, ${(frames / took).toFixed(1)} fps)  -> ${resolve(out)}`);
}
await quit(failed ? 1 : 0);
