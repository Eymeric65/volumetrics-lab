// Which Chrome to run headless: $CHROME, else the first one found on this machine (Linux has
// `google-chrome` on the path; a Mac has the app, or the Chromium a Playwright install left).
import { existsSync, readdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

function playwright() {
	const dir = join(homedir(), 'Library/Caches/ms-playwright');
	if (!existsSync(dir)) return [];
	return readdirSync(dir).filter((d) => /^chromium-\d+$/.test(d)).sort().reverse().flatMap((d) =>
		readdirSync(join(dir, d)).map((sub) => join(dir, d, sub, 'Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing')));
}

export const CHROME = process.env.CHROME ?? [
	'/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
	'/Applications/Chromium.app/Contents/MacOS/Chromium',
	...playwright(),
].find(existsSync) ?? 'google-chrome';
