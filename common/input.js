// Keyboard and mouse state, read once per frame. Keys by KeyboardEvent.code ('KeyW', 'Space'...).
export class Input {
	constructor(canvas) {
		this.down = new Set();
		this.pressed = new Set();  // went down since the last frame
		this.buttons = 0;  // bit 0 left, 1 right, 2 middle
		this.dx = 0;
		this.dy = 0;
		this.wheel = 0;
		this.clicks = [];  // buttons clicked since the last frame
		this.canvas = canvas;
		addEventListener('keydown', (e) => {
			if (e.repeat) return;
			this.down.add(e.code);
			this.pressed.add(e.code);
			if (['Space', 'ArrowUp', 'ArrowDown', 'Tab'].includes(e.code)) e.preventDefault();
		});
		addEventListener('keyup', (e) => this.down.delete(e.code));
		addEventListener('blur', () => this.down.clear());
		canvas.addEventListener('contextmenu', (e) => e.preventDefault());
		canvas.addEventListener('mousedown', (e) => {
			this.buttons |= 1 << e.button;
			this.clicks.push(e.button);
		});
		addEventListener('mouseup', (e) => { this.buttons &= ~(1 << e.button); });
		addEventListener('mousemove', (e) => {
			if (this.buttons || this.locked) { this.dx += e.movementX; this.dy += e.movementY; }
		});
		canvas.addEventListener('wheel', (e) => { this.wheel += Math.sign(e.deltaY); e.preventDefault(); }, { passive: false });
	}
	get locked() {
		return document.pointerLockElement === this.canvas;
	}
	lock() {
		this.canvas.requestPointerLock?.();
	}
	key(code) {
		return this.down.has(code);
	}
	hit(code) {
		return this.pressed.has(code);
	}
	// call at the end of each frame
	reset() {
		this.pressed.clear();
		this.clicks = [];
		this.dx = this.dy = this.wheel = 0;
	}
}
