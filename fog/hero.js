// Third-person hero with a stick (port of ground-fog/hero.gd). Walk / run / dash / jump, a slash
// (a low sweep) and a wave attack (overhead, slammed into the ground: an outward ring). Each step
// `splats` lists what stirs the fog: the body's path and the stick's swept points, weighted by
// how deep they are in the fog layer, plus the wave rings.
// Godot's CharacterBody3D and SpringArm3D become a few lines: gravity, snapping to the height
// field, pushing out of the trunks and stones, and an arm shortened by the ground.
import { add, sub, scale, length, lerp, clamp, smoothstep } from '../common/math.js';
import { Mesh, capsule, box, cylinder, rotX, rotY } from './world.js';

export const STICKS = { tiny: 0.6, medium: 1.3, long: 2.4 };
const SHOULDER = [0.3, 1.3, -0.1];
const REST = [-0.3, -0.5];  // stick pose: yaw, pitch (radians, in the model's frame)
const STICK_SAMPLES = 5;
const MAX_STICK_SPEED = 20;
const RADIUS = 0.35;

export class Hero {
	walkSpeed = 3.5;
	runSpeed = 7;
	dashSpeed = 16;
	dashTime = 0.2;
	jumpSpeed = 4.5;
	stirHeight = 1;  // m: the stick stirs the fog from up to this high over the ground
	bodyPush = 1.6;  // the air shoved aside moves faster than the body
	mouseSensitivity = 0.003;
	arm = 4.5;  // m: the camera's distance
	eye = 1.6;  // m over the feet: what the camera looks at
	steer = null;  // a shot's own direction: world space, up to 1 long (an analog stick), instead of the keys
	aim = null;  // a shot's own point for the camera to look at, instead of the hero

	constructor(world) {
		this.world = world;
		this.pos = [0, 0, 0];
		this.vel = [0, 0, 0];
		this.onFloor = false;
		this.yaw = 0;  // camera
		this.pitch = -0.35;
		this.modelYaw = 0;
		this.pose = REST;
		this.attack = '';
		this.attackTime = 0;
		this.splats = [];
		this._dashLeft = -1;  // > 0 while dashing, then counts down the cooldown
		this._dashDir = [0, 0, 0];
		this._prevFeet = [0, 0, 0];
		this._prevStick = [];
		this._bursts = [];  // wave rings: center, age, reach
		this._slammed = false;
		this.setStick('medium');
	}

	// Moves the hero without stirring the fog on the way.
	place(at) {
		this.pos = [...at];
		this._prevFeet = [...at];
		this._prevStick = [];
	}

	setStick(name) {
		this.stickName = name;
		this.stickLength = STICKS[name];
		this._prevStick = [];
	}

	slash() {
		if (this.attack === '') {
			this.attack = 'slash';
			this.attackTime = 0;
		}
	}

	wave() {
		if (this.attack === '') {
			this.attack = 'wave';
			this.attackTime = 0;
			this._slammed = false;
		}
	}

	dash() {
		if (this._dashLeft > -0.4) return;  // cooldown
		this._dashDir = rotY([0, 0, -1], this.modelYaw);
		this._dashLeft = this.dashTime;
	}

	look(dx, dy) {
		this.yaw -= dx * this.mouseSensitivity;
		this.pitch = clamp(this.pitch - dy * this.mouseSensitivity, -1.3, 0.5);
	}

	// One physics step; `key(code)` tells whether a key is held.
	update(dt, key) {
		this._move(dt, key);
		this._animateStick(dt);
		this._collectSplats(dt);
	}

	_move(dt, key) {
		const input = [+key('KeyD') - +key('KeyA'), 0, +key('KeyS') - +key('KeyW')];
		let dir = rotY(input, this.yaw);
		dir = length(dir) > 0 ? scale(dir, 1 / length(dir)) : dir;
		if (this.steer) dir = this.steer;
		const speed = key('ShiftLeft') || key('ShiftRight') ? this.runSpeed : this.walkSpeed;
		this._dashLeft -= dt;
		let target = scale(dir, speed);
		if (this._dashLeft > 0) target = scale(this._dashDir, this.dashSpeed);
		const v = this.vel;
		v[0] = target[0];
		v[2] = target[2];
		v[1] = this.onFloor ? -0.1 : v[1] - 9.8 * dt;
		if (this.onFloor && key('Space')) v[1] = this.jumpSpeed;
		this._slide(dt);
		const face = this.attack === '' || this.steer ? dir : rotY([0, 0, -1], this.yaw);  // a shot strikes where it heads
		if (length(face) > 0.1) {
			const want = Math.atan2(-face[0], -face[2]);
			const turn = Math.atan2(Math.sin(want - this.modelYaw), Math.cos(want - this.modelYaw));  // lerp_angle
			this.modelYaw += turn * (1 - Math.exp(-14 * dt));
		}
	}

	// move_and_slide on this level: slide along the props, land on the floor, stick to it going
	// downhill (Godot's floor snap, 0.1 m).
	_slide(dt) {
		const p = this.pos, v = this.vel;
		p[0] += v[0] * dt;
		p[2] += v[2] * dt;
		this.world.pushOut(p, RADIUS);
		p[0] = clamp(p[0], -30, 30);
		p[2] = clamp(p[2], -30, 30);
		p[1] += v[1] * dt;
		const g = this.world.heightAt(p[0], p[2]);
		if (p[1] <= g || (this.onFloor && v[1] <= 0 && p[1] - g < 0.1)) {
			p[1] = g;
			v[1] = Math.max(v[1], 0);
			this.onFloor = true;
		} else {
			this.onFloor = false;
		}
	}

	// Keyframed poses (time, yaw, pitch); the stick's pitch puts its tip just above the ground.
	_animateStick(dt) {
		const L = this.stickLength;
		const low = -clamp(Math.asin(clamp((SHOULDER[1] - 0.3) / L, 0, 1)), 0.35, 1.1);
		const groundHit = -clamp(Math.asin(clamp(SHOULDER[1] / L, 0, 1)), 0.4, 1.2);
		let keys = [];
		if (this.attack === 'slash')
			keys = [[0, REST], [0.1, [1.8, low]], [0.3, [-1.8, low]], [0.45, REST]];
		else if (this.attack === 'wave')
			keys = [[0, REST], [0.22, [0, 1.4]], [0.34, [0, groundHit]], [0.6, [0, groundHit]], [0.8, REST]];
		let pose = REST;
		if (this.attack !== '') {
			this.attackTime += dt;
			pose = poseAt(keys, this.attackTime);
			if (this.attack === 'wave' && !this._slammed && this.attackTime >= 0.34) {
				this._slammed = true;
				this._bursts.push({ center: this.stickPoint(1), age: 0, reach: 2.5 + 2.2 * L });
			}
			if (this.attackTime >= keys[keys.length - 1][0]) this.attack = '';
		}
		this.pose = pose;
	}

	// A point in the hand's frame (the stick along its -Z) to world: hand rotation (Godot's YXZ
	// Euler), then the shoulder, then the model's yaw.
	hand(q) {
		const inModel = add(SHOULDER, rotY(rotX(q, this.pose[1]), this.pose[0]));
		return add(this.pos, rotY(inModel, this.modelYaw));
	}

	stickPoint(along) {
		return this.hand([0, 0, -this.stickLength * along]);
	}

	_collectSplats(dt) {
		const splats = [];
		const feet = [...this.pos];
		const bodyVel = [this.vel[0], 0, this.vel[2]];
		const speed = length(bodyVel);
		splats.push({ a: this._prevFeet, b: feet, vel: scale(bodyVel, this.bodyPush), radius: 0.6 + 0.05 * speed });
		this._prevFeet = feet;

		const points = [];
		for (let i = 0; i < STICK_SAMPLES; i++) points.push(this.stickPoint(lerp(0.3, 1, i / (STICK_SAMPLES - 1))));
		if (this._prevStick.length === STICK_SAMPLES)
			points.forEach((p, i) => {
				const depth = 1 - (p[1] - this.world.heightAt(p[0], p[2])) / this.stirHeight;
				if (depth <= 0) return;
				let v = scale(sub(p, this._prevStick[i]), 1 / dt);
				v[1] = 0;
				const s = length(v);
				if (s > MAX_STICK_SPEED) v = scale(v, MAX_STICK_SPEED / s);
				v = scale(v, Math.min(depth, 1));
				splats.push({ a: this._prevStick[i], b: p, vel: v, radius: 0.3 });
			});
		this._prevStick = points;

		for (const burst of this._bursts) {
			burst.age += dt;
			const x = burst.age / 0.5;
			splats.push({ a: burst.center, b: burst.center, vel: [0, 0, 0], radius: 0.6 + 0.4 * this.stickLength,
				ring: [12 * (1 - x), lerp(0.3, burst.reach, 1 - (1 - x) ** 2), 0.8] });
		}
		this._bursts = this._bursts.filter((b) => b.age < 0.5);
		this.splats = splats;
	}

	// The spring-arm camera: right, up, back axes and position. The arm is shortened where the
	// ground would come between the hero and the camera (the props are ignored).
	camera() {
		const pivot = add(this.aim ?? this.pos, [0, this.eye, 0]);
		const turn = (v) => rotY(rotX(v, this.pitch), this.yaw);
		const back = turn([0, 0, 1]);
		let arm = this.arm;
		for (let i = 1; i <= 24; i++) {
			const q = add(pivot, scale(back, this.arm * i / 24));
			if (q[1] < this.world.heightAt(q[0], q[2]) + 0.15) {
				arm = Math.max(this.arm * (i - 1) / 24, 0.3);
				break;
			}
		}
		return { pos: add(pivot, scale(back, arm)), right: turn([1, 0, 0]), up: turn([0, 1, 0]), back };
	}

	// The capsule, the nose that shows where the hero faces, and the stick, in world space.
	mesh() {
		const m = new Mesh(), skin = [0.55, 0.32, 0.2];
		const model = (p) => add(this.pos, rotY(p, this.modelYaw));
		const turn = (n) => rotY(n, this.modelYaw);
		m.add(capsule(0.35, 1.8), skin, (p) => model(add(p, [0, 0.9, 0])), turn);
		m.add(box(0.2, 0.12, 0.3), skin, (p) => model(add(p, [0, 1.55, -0.35])), turn);
		// the cylinder's +Y along the hand's -Z, thin end at the tip
		const L = this.stickLength;
		m.add(cylinder(0.025, 0.035, L), [0.35, 0.24, 0.12], (p) => this.hand([p[0], p[2], -p[1] - L / 2]),
			(n) => sub(this.hand([n[0], n[2], -n[1]]), this.hand([0, 0, 0])));
		return m;
	}
}

function poseAt(keys, t) {
	for (let i = 0; i < keys.length - 1; i++) {
		const [t0, a] = keys[i], [t1, b] = keys[i + 1];
		if (t <= t1) {
			const k = smoothstep(t0, t1, t);
			return [lerp(a[0], b[0], k), lerp(a[1], b[1], k)];
		}
	}
	return keys[keys.length - 1][1];
}
