// French, English, Japanese. The language is ?lang=, else the visitor's last choice, else French
// (the videos are in French). Texts are { fr, en, ja } objects; t() picks one.
//
// Keys are read by KeyboardEvent.code, the key's place on the keyboard, not its letter: WASD is
// ZQSD on a French AZERTY. So help texts name keys by code, {KeyW}, and keys() writes the letter
// the visitor's keyboard has there (navigator.keyboard's layout map, Chrome and Edge; elsewhere
// the QWERTY letter).

export const LANGS = { fr: 'FR', en: 'EN', ja: '日本語' };
const DEFAULT = 'fr';
const STORE = 'volumetrics-lab.lang';

let current = pick();
const listeners = new Set();

function pick() {
	const asked = new URLSearchParams(location.search).get('lang');
	if (asked in LANGS) return asked;
	try {
		const saved = localStorage.getItem(STORE);
		if (saved in LANGS) return saved;
	} catch { /* storage blocked: the default */ }
	return DEFAULT;
}

export function lang() {
	return current;
}

export function setLang(l) {
	if (!(l in LANGS) || l === current) return;
	current = l;
	try { localStorage.setItem(STORE, l); } catch { /* not kept, fine */ }
	document.documentElement.lang = l;
	const url = new URL(location.href);  // a shared link keeps the language
	url.searchParams.set('lang', l);
	history.replaceState(null, '', url);
	listeners.forEach((f) => f(l));
}

export function onLang(f) {
	listeners.add(f);
}

// The text in the current language (English when a translation is missing).
export function t(texts) {
	return typeof texts === 'string' ? texts : texts[current] ?? texts.en;
}

// ---- keys ----

let layout = null;
navigator.keyboard?.getLayoutMap?.().then((m) => { layout = m; }).catch(() => {});

export function keyName(code) {
	const digit = code.match(/^Digit(\d)$/);
	if (digit) return digit[1];  // the number, though AZERTY prints & é " ' on those keys
	const k = layout?.get(code);
	if (k) return k.toUpperCase();
	const m = code.match(/^(?:Key|Digit)(.)$/);
	if (m) return m[1];
	return { BracketLeft: '[', BracketRight: ']', Minus: '-', Equal: '=' }[code] ?? code;
}

// '{KeyW}{KeyA}{KeyS}{KeyD} move' -> 'ZQSD move' on AZERTY.
export function keys(text) {
	return t(text).replace(/\{(\w+)\}/g, (_, code) => keyName(code));
}

// ---- switcher ----

// FR / EN / 日本語 buttons, the current one pressed.
export function switcher() {
	const nav = document.createElement('nav');
	nav.className = 'langs';
	nav.setAttribute('aria-label', 'Language');
	const draw = () => {
		nav.replaceChildren(...Object.entries(LANGS).map(([code, label]) => {
			const b = document.createElement('button');
			b.type = 'button';
			b.lang = code;
			b.textContent = label;
			b.setAttribute('aria-pressed', code === current);
			b.addEventListener('click', () => { b.blur(); setLang(code); });  // no focus left for Space to press
			return b;
		}));
	};
	draw();
	onLang(draw);
	return nav;
}

// Fills every [data-i18n="key"] with texts[key] (HTML), now and on every change.
export function translatePage(texts, title) {
	const apply = () => {
		document.documentElement.lang = current;
		for (const el of document.querySelectorAll('[data-i18n]')) {
			const text = texts[el.dataset.i18n];
			if (text) el.innerHTML = t(text);
		}
		for (const el of document.querySelectorAll('[data-i18n-alt]')) {
			const text = texts[el.dataset.i18nAlt];
			if (text) el.alt = t(text);
		}
		if (title) document.title = t(title);
	};
	apply();
	onLang(apply);
}
