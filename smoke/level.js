// The test map and the player (ports of common/test_level.gd and common/player.gd). No physics
// engine: the level is boxes, so collisions and the aim ray are box tests.
import { add, scale, cross, normalize } from '../common/math.js';

const WALL = 0.25;

// Room interior: x -7..-4, y 0..3, z -7..-4. Every box sits on the 0.25 m grid, so the sealed
// room is exactly 3×3×3 m inside. The door hole is in the east wall (x -4).
export const ROOM_MIN = [-7, 0, -7];
export const ROOM_MAX = [-4, 3, -4];
export const DOOR = [[-4, 0, -6], [-4 + WALL, 2, -5]];

// [min corner, max corner]
export const BOXES = [
	// Ground, below the smoke grid (its top is y = 0).
	[[-12, -0.5, -12], [12, 0, 12]],
	// Room: west, north, south walls, ceiling, east wall around the door.
	[[-7 - WALL, 0, -7 - WALL], [-7, 3, -4 + WALL]],
	[[-7, 0, -7 - WALL], [-4 + WALL, 3, -7]],
	[[-7, 0, -4], [-4 + WALL, 3, -4 + WALL]],
	[[-7 - WALL, 3, -7 - WALL], [-4 + WALL, 3 + WALL, -4 + WALL]],
	[[-4, 0, -7], [-4 + WALL, 3, -6]],
	[[-4, 0, -5], [-4 + WALL, 3, -4]],
	[[-4, 2, -6], [-4 + WALL, 3, -5]],
	// Corridor along x, 1.5 m wide, 2.5 m tall, open at both ends.
	[[-2, 0, -7 - WALL], [6, 2.5, -7]],
	[[-2, 0, -5.5], [6, 2.5, -5.5 + WALL]],
	[[-2, 2.5, -7 - WALL], [6, 2.5 + WALL, -5.5 + WALL]],
	// Divider wall across the map with a 1 m doorway at x 2..3.
	[[-8, 0, 2], [2, 3, 2 + WALL]],
	[[3, 0, 2], [8, 3, 2 + WALL]],
	// Crates.
	[[0, 0, -2], [1, 1, -1]],
	[[1.5, 0, -1.5], [2.5, 2, -0.5]],
	[[5, 0, 5], [6, 1.5, 6]],
];

// Where 1-4 throw.
export const PRESETS = {
	Digit1: [-5.5, 0.1, -5.5],  // sealed 3×3×3 room: 27 m³ fills it exactly
	Digit2: [-3.0, 0.1, 5.2],  // open yard: a hemisphere
	Digit3: [2.0, 0.1, -6.25],  // corridor: a strip
	Digit4: [2.5, 0.1, 1.2],  // next to the doorway: leaks through
};

export class Level {
	doorClosed = true;

	// What blocks: the map, plus the door while it is closed.
	solids() {
		return this.doorClosed ? [...BOXES, DOOR] : BOXES;
	}

	// The nearest box surface along a ray within `reach` metres (Godot's intersect_ray):
	// {position, normal}, or null. Rays starting inside a box ignore it.
	raycast(from, dir, reach = 100) {
		let best = null;
		for (const [lo, hi] of this.solids()) {
			let near = -Infinity, far = Infinity, axis = 0;
			for (let k = 0; k < 3; k++) {
				const t0 = (lo[k] - from[k]) / dir[k], t1 = (hi[k] - from[k]) / dir[k];
				const a = Math.min(t0, t1), b = Math.max(t0, t1);
				if (a > near) { near = a; axis = k; }
				far = Math.min(far, b);
			}
			if (near > far || near < 0 || near > reach || (best && near >= best.t)) continue;
			const normal = [0, 0, 0];
			normal[axis] = dir[axis] > 0 ? -1 : 1;
			best = { t: near, position: add(from, scale(dir, near)), normal };
		}
		return best;
	}
}

// First-person capsule (radius 0.3, 1.8 m), camera at 1.6 m. WASD, Space to jump, Shift to run,
// F to fly (no clip; Space / C up and down). It collides as its bounding box, one axis at a time,
// against the level's boxes: enough for walls, crates and the floor.
export class Player {
	static SPEED = 4.0;
	static FLY_SPEED = 6.0;
	static JUMP = 4.5;
	static GRAVITY = 9.8;
	static SENSITIVITY = 0.002;
	static RADIUS = 0.3;
	static HEIGHT = 1.8;

	pos = [4, 0, -3];
	vel = [0, 0, 0];
	yaw = Math.PI / 2;  // face the room
	pitch = 0;
	flying = false;
	onFloor = false;

	eye() {
		return add(this.pos, [0, 1.6, 0]);
	}

	// The camera's right, up and back axes (Godot: body yaw, then camera pitch).
	axes() {
		const cy = Math.cos(this.yaw), sy = Math.sin(this.yaw), cp = Math.cos(this.pitch), sp = Math.sin(this.pitch);
		const right = [cy, 0, -sy];
		const back = [cp * sy, -sp, cp * cy];
		return [right, cross(back, right), back];
	}

	forward() {
		return scale(this.axes()[2], -1);
	}

	lookAt(target) {
		const f = normalize(target.map((v, k) => v - this.eye()[k]));
		this.yaw = Math.atan2(-f[0], -f[2]);
		this.pitch = Math.asin(f[1]);
	}

	update(dt, input, boxes) {
		const P = Player;
		if (input.hit('KeyF')) this.flying = !this.flying;
		if (input.locked) {
			this.yaw -= input.dx * P.SENSITIVITY;
			this.pitch = Math.min(1.5, Math.max(-1.5, this.pitch - input.dy * P.SENSITIVITY));
		}
		const ix = input.key('KeyD') - input.key('KeyA');
		const iz = input.key('KeyS') - input.key('KeyW');
		const run = input.key('ShiftLeft') || input.key('ShiftRight') ? 2 : 1;
		if (this.flying) {
			const [right, , back] = this.axes();
			const dir = add(scale(right, ix), scale(back, iz));
			// C as well as Ctrl: Ctrl+W closes a browser tab.
			dir[1] += input.key('Space') - (input.key('KeyC') || input.key('ControlLeft'));
			this.vel = scale(normalize(dir), P.FLY_SPEED * run);
		} else {
			const cy = Math.cos(this.yaw), sy = Math.sin(this.yaw);
			const dir = scale(normalize([ix * cy + iz * sy, 0, -ix * sy + iz * cy]), P.SPEED * run);
			this.vel = [dir[0], this.vel[1] - P.GRAVITY * dt, dir[2]];
			if (this.onFloor && input.key('Space')) this.vel[1] = P.JUMP;
		}
		this.onFloor = false;
		for (const k of [1, 0, 2]) this.move(k, this.vel[k] * dt, this.flying ? [] : boxes);
	}

	// Moves along one axis and pushes back out of any box it entered.
	move(k, d, boxes) {
		const R = Player.RADIUS;
		const lo = [-R, 0, -R], hi = [R, Player.HEIGHT, R];  // the bounding box around pos
		this.pos[k] += d;
		for (const [blo, bhi] of boxes) {
			if (![0, 1, 2].every((a) => this.pos[a] + lo[a] < bhi[a] - 1e-6 && this.pos[a] + hi[a] > blo[a] + 1e-6)) continue;
			this.pos[k] = d > 0 ? blo[k] - hi[k] : bhi[k] - lo[k];
			if (k === 1) {
				if (d < 0) this.onFloor = true;
				this.vel[1] = 0;
			}
		}
	}
}
