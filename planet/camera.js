// From orbit down to the grass. The wheel only changes the altitude; the view only turns when you
// turn it (RMB drag). `tilt` is the look's angle above the local horizon: -90° looks straight
// down at the planet, 0 along the ground.
// State: where it is (`dir`, unit) and which way is forward along the ground (`fwd`, tangent);
// moving rotates both, so there are no poles.
import { normalize, cross, dot, sub, scale, add, rotate, clamp } from '../common/math.js';

export class OrbitCamera {
	constructor(planet) {
		this.planet = planet;
		this.dir = normalize([0.3, 0.45, 1]);
		this.fwd = [0, 1, 0];
		this.altitude = 120;
		this.tilt = -Math.PI / 2;
		this.fov = Math.PI / 3;
		this.minAltitude = 0.4;
		this.maxAltitude = 320;
		this.#orthonormalize();
	}

	update(dt, input) {
		for (let i = 0; i < Math.abs(input.wheel); i++)
			this.altitude = clamp(this.altitude * (input.wheel > 0 ? 1.12 : 1 / 1.12), this.minAltitude, this.maxAltitude);
		if (input.buttons & 1) {  // drag the globe
			const k = 0.004 * clamp(this.altitude / 60, 0.03, 1.5);
			this.move(input.dy * k, -input.dx * k);
		} else if (input.buttons & 2) {  // look around
			this.fwd = rotate(this.fwd, this.dir, -input.dx * 0.004);
			this.tilt = clamp(this.tilt - input.dy * 0.003, -Math.PI / 2, 1.4);
		}
		const f = (input.key('KeyW') || input.key('ArrowUp') ? 1 : 0) - (input.key('KeyS') || input.key('ArrowDown') ? 1 : 0);
		const r = (input.key('KeyD') || input.key('ArrowRight') ? 1 : 0) - (input.key('KeyA') || input.key('ArrowLeft') ? 1 : 0);
		if (f || r) {
			const speed = clamp(this.altitude * 0.4, 2, 60) / this.planet.radius;  // rad / s
			this.move(f * speed * dt, r * speed * dt);
		}
		this.#orthonormalize();
	}

	// Along the ground: `forward` and `right` in radians around the centre.
	move(forward, right) {
		const side = normalize(cross(this.fwd, this.dir));  // the camera's right
		for (const [axis, angle] of [[side, -forward], [this.fwd, right]]) {
			this.dir = rotate(this.dir, axis, angle);
			this.fwd = rotate(this.fwd, axis, angle);
		}
		this.#orthonormalize();
	}

	#orthonormalize() {
		this.dir = normalize(this.dir);
		this.fwd = normalize(sub(this.fwd, scale(this.dir, dot(this.fwd, this.dir))));
	}

	// Position and axes (right, up, back), the tilt independent of `right`: never degenerate.
	pose() {
		const pos = scale(this.dir, this.planet.heightAt(this.dir) + this.altitude);
		const look = add(scale(this.fwd, Math.cos(this.tilt)), scale(this.dir, Math.sin(this.tilt)));
		const right = normalize(cross(this.fwd, this.dir));
		const back = scale(look, -1);
		return { pos, right, up: cross(back, right), back };
	}
}
