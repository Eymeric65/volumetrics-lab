// Runs a scene in headless Chrome (WebGPU) and prints its console: the scene's own checks in
// test mode, WGSL compile errors, exceptions. No dependencies: Node's http and WebSocket, and
// Chrome's DevTools protocol.
//
//   node tests/run.mjs <scene dir> [out.png] [query]     e.g. node tests/run.mjs planet shot.png "shot=orbit"
//   node tests/run.mjs tests/nogpu                       the site in a Chrome without WebGPU (WEBGPU=off: any page)
//
// The page is opened with ?test (plus the query). A scene in test mode logs "ok ..." / "FAIL ..."
// lines and ends with "TEST DONE"; the run exits 1 on any FAIL, error or timeout.
import { createServer } from 'node:http';
import { readFile, writeFile, mkdtemp, rm } from 'node:fs/promises';
import { spawn } from 'node:child_process';
import { join, extname, resolve } from 'node:path';
import { tmpdir } from 'node:os';

const root = resolve(import.meta.dirname, '..');
const [scene = 'planet', shot, query = ''] = process.argv.slice(2);
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.wgsl': 'text/plain', '.css': 'text/css', '.json': 'application/json', '.svg': 'image/svg+xml', '.webp': 'image/webp', '.woff2': 'font/woff2' };
// Without WebGPU: navigator.gpu is still there but gives no adapter, as in Chrome on Linux without its flag.
const noWebGPU = process.env.WEBGPU === 'off' || scene.replace(/\/$/, '') === 'tests/nogpu';

const server = createServer(async (req, res) => {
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

const profile = await mkdtemp(join(tmpdir(), 'vl-chrome-'));
const chrome = spawn('google-chrome', ['--headless=new', '--remote-debugging-port=0', `--user-data-dir=${profile}`,
	...(noWebGPU ? ['--disable-gpu'] : ['--enable-unsafe-webgpu', '--use-webgpu-adapter=swiftshader']),  // CPU WebGPU: headless, no GPU stress
	 '--window-size=1280,720',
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
let id = 0;
const pending = new Map();
const listeners = [];
ws.addEventListener('message', (e) => {
	const m = JSON.parse(e.data);
	if (m.id && pending.has(m.id)) {
		pending.get(m.id)(m);
		pending.delete(m.id);
	} else listeners.forEach((f) => f(m));
});
const send = (method, params = {}, sessionId) => new Promise((ok) => {
	pending.set(++id, ok);
	ws.send(JSON.stringify({ id, method, params, sessionId }));
});

const { result: { targetId } } = await send('Target.createTarget', { url: 'about:blank' });
const { result: { sessionId } } = await send('Target.attachToTarget', { targetId, flatten: true });
await send('Runtime.enable', {}, sessionId);
await send('Log.enable', {}, sessionId);
await send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 720, deviceScaleFactor: 1, mobile: false }, sessionId);

let failed = false;
const done = new Promise((ok) => {
	listeners.push((m) => {
		if (m.sessionId !== sessionId) return;
		let text = null;
		if (m.method === 'Runtime.consoleAPICalled') text = m.params.args.map((a) => a.value ?? a.description ?? '').join(' ');
		else if (m.method === 'Runtime.exceptionThrown') { text = 'EXCEPTION ' + (m.params.exceptionDetails.exception?.description ?? m.params.exceptionDetails.text); failed = true; }
		else if (m.method === 'Log.entryAdded' && m.params.entry.level === 'error') { text = 'ERROR ' + m.params.entry.text; failed = true; }
		if (text === null) return;
		console.log(text);
		if (/^FAIL|WGSL|GPUValidationError|Uncaught/.test(text)) failed = true;
		if (text.includes('TEST DONE')) ok();
	});
});
await send('Page.navigate', { url: `http://localhost:${port}/${scene}/?test${query ? '&' + query : ''}` }, sessionId);
const timeout = new Promise((ok) => setTimeout(() => { console.log('FAIL timeout'); failed = true; ok(); }, 120000));
await Promise.race([done, timeout]);
if (shot) {
	const { result } = await send('Page.captureScreenshot', { format: 'png' }, sessionId);
	await writeFile(shot, Buffer.from(result.data, 'base64'));
	console.log('screenshot ' + shot);
}
ws.close();
chrome.kill();
server.close();
await rm(profile, { recursive: true, force: true }).catch(() => {});
process.exit(failed ? 1 : 0);
