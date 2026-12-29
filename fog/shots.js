// The video's takes of the fog (?shot=<name>, recorded by tests/record.mjs): what each one turns
// off (main.js's switches), where the hero starts, the camera's arm, and the inputs as functions of
// the time, so a take is the same on every run. Angles in degrees, 0 looking down -Z, turning left
// as they grow (the hero's yaw); a heading equal to the camera's yaw walks away from the camera.
//   go      heading, [seconds, degrees] keys, straight lines between them (a steady turn is an arc)
//   speed   m/s, [seconds, m/s] keys: 0 stands, up to 3.5 walks, up to 7 runs
//   legs    writes go and speed for a calm walk: walk, stop, turn on the spot (see below)
//   yaw, pitch   the camera, [seconds, degrees] keys, eased
//   follow, side   instead of yaw: the camera stays behind the hero (or `side` degrees around
//           it), catching up with its turns at `follow` per second
//   fov     degrees, 70 if not given
//   reach   the camera's arm when it changes, [seconds, m] keys, eased
//   aim     the camera looks at the point [x, z], not at the hero: it doesn't move
//   cues    [seconds, what]: dash, slash, wave, a stick (tiny, medium, long), or fresh with
//           [x, z] (a cut in the take: the fog starts again, still and full, the hero there,
//           facing its heading)
import { smoothstep } from '../common/math.js';
import { rotY } from './world.js';
import { STICKS } from './hero.js';

const DEG = Math.PI / 180;
const FRAME = 1001 / 24000;  // s, common/app.js's SHOT_STEP

// How long the hero takes from one leg's pace and heading to the next's.
const RAMP = 0.25;

// A walk as legs [until, heading, m/s], one after the other: each is held to its end, the next
// reached in RAMP seconds. A leg at 0 m/s stands (the hero keeps facing the way it came); a short
// one at 0.6 m/s turns it on the spot.
function legs(...list) {
	const go = [], speed = [];
	let from = 0;
	for (const [until, heading, pace] of list) {
		go.push([from, heading], [until, heading]);
		speed.push([from, pace], [until, pace]);
		from = until + RAMP;
	}
	return { go, speed };
}

// The first version of the sim: nothing is pushed back toward rest (the fog isn't refilled, the air
// isn't slowed) and the swirls aren't kept up.
const FIRST = { refill: 0, damping: 1, vorticity: 0, stick: 'long', sim: 32 };

// The drift given to the fog that doesn't react (still, nothing), m/s: the demo's own fog stands
// still until something stirs it, and from above that reads as a painted floor.
const DRIFT = 0.3;

// A camera that doesn't move: high over the clearing's middle, three quarters down, the stones at
// the top of the picture, in the 32 m sim: its border is out of the picture.
const HIGH = { cam: { arm: 9, eye: 0.5 }, fov: 50, aim: [0, 0.4], yaw: [[0, 0]], pitch: [[0, -46]] };

// The calm take of the finished fog (final, simview): a slow walk in from the left, a swing, a
// swing from another side, a walk up the picture, a wave attack; the fog is left alone after each.
const CALM = {
	at: [-7.5, 1.2],
	...legs([2.8, 270, 3], [6.6, 270, 0], [7.1, 150, 0.6], [10.4, 150, 0], [11.8, 45, 3], [20, 45, 0]),
	cues: [[3.6, 'slash'], [7.6, 'slash'], [12.8, 'wave']],
};

// The sheets' take, the same for 2, 4, 8 and 16: the hero is a small figure walking between the far
// stones, and the camera, turning slowly, comes down into the fog in three steps: over it, level
// with its top (6 to 8 s), just under it (11 to 15.5 s), then inside (18.5 s). Few sheets are flat panes with clear
// air between them, many are a mist. The fog is 1.2 m deep here, not 0.45: room for the camera.
const sheets = (count) => ({
	seconds: 20, set: { sheets: count, stir: 0, stick: 'long', sim: 32, depth: 1.2 }, at: [-4, -6.5], cam: { arm: 10, eye: 0.3 }, fov: 50,
	aim: [0, -3], yaw: [[0, -20], [20, -8]], pitch: [[0, -16], [1.5, -16], [6, -6.3], [8, -6.3], [11, -4.6], [15.5, -4.6], [18.5, -2.6]],
	...legs([2, 270, 0], [5.4, 270, 2.2], [9, 270, 0], [12.4, 90, 2.2], [16, 90, 0], [19, 270, 2.2], [20, 270, 0]),
	cues: [[7, 'slash'], [14, 'slash']],
});

export const SHOTS = {
	// A fog that doesn't react, only drifts: a slow walk across the clearing, a stop, two swings,
	// and on; seen from behind and above.
	still: {
		seconds: 20, set: { stir: 0, stick: 'long', drift: DRIFT }, at: [1.5, 6], cam: { arm: 6.5, eye: 1.2 }, fov: 60,
		...legs([3.4, 10, 2.4], [9.5, 10, 0], [13.5, 110, 2.2], [20, 110, 0]),
		follow: 1.5, side: 35, pitch: [[0, -26]],
		cues: [[4.4, 'slash'], [6.8, 'slash'], [15, 'slash']],
	},
	'sheets-2': sheets(2),
	'sheets-4': sheets(4),
	'sheets-8': sheets(8),
	'sheets-16': sheets(16),
	// Stands and swings the stick, walks a few metres, swings again: the fog drifts on, untouched.
	nothing: {
		...HIGH, seconds: 20, set: { stir: 0, stick: 'long', sim: 32, drift: DRIFT }, at: [1.5, 1],
		...legs([7, 300, 0], [9, 90, 2.5], [14.2, 90, 0], [15.4, 330, 2.5], [20, 330, 0]),
		cues: [[1, 'slash'], [3.2, 'slash'], [5.4, 'slash'], [10.2, 'slash'], [12.4, 'slash'], [16.6, 'slash']],
	},
	// The first version of the sim: one swing, and what it opens stays open; a walk, another.
	v1: {
		...HIGH, seconds: 20, set: FIRST, at: [-3, 0.5],
		...legs([5, 300, 0], [7.4, 270, 2.5], [12, 270, 0], [13.8, 30, 2.5], [20, 30, 0]),
		cues: [[1, 'slash'], [8.4, 'slash'], [15, 'slash']],
	},
	// What was wrong with it: four swings blow the fog away, the hero steps back and waits, it
	// doesn't come back; then (a cut at 10 s, fresh fog) a swing on a slow straight walk: the fog
	// slides away, no curl.
	fails: {
		...HIGH, seconds: 20, set: FIRST, at: [0, 0], cam: { arm: 11, eye: 0.5 },
		...legs([1.2, 0, 0], [1.6, 90, 0.6], [2.4, 90, 0], [2.8, 180, 0.6], [3.6, 180, 0], [4, 270, 0.6], [4.9, 270, 0], [5.8, 90, 2.5], [10, 270, 0], [13, 270, 2.5], [20, 270, 0]),
		cues: [[0.6, 'slash'], [1.8, 'slash'], [3, 'slash'], [4.2, 'slash'], [10, 'fresh', [-6, 0.5]], [11.6, 'slash'], [14.6, 'slash']],
	},
	// The fog as it is now.
	final: { ...HIGH, ...CALM, seconds: 20, set: { stick: 'long', sim: 32 } },
	// As an action game frames it: behind and above, the hero low in the picture, the long stick.
	// The picture's middle half holds the hero and what its stick reaches.
	'final-side': {
		seconds: 20, set: { stick: 'long', sim: 32 }, at: [-5.5, 1.2], cam: { arm: 5.4, eye: 1.5 }, fov: 55,
		...legs([1.8, 270, 3], [5.6, 270, 0], [7.2, 250, 3], [11.2, 250, 0], [11.7, 200, 0.6], [20, 200, 0]),
		follow: 1.5, pitch: [[0, -44]],
		cues: [[2.6, 'slash'], [8.2, 'slash'], [12.4, 'wave']],
	},
	// The same sim (16 m, 128 cells a side), drawn on the ground (T).
	simview: {
		...HIGH, ...CALM, seconds: 20, set: { simview: 1, stick: 'long' }, cam: { arm: 12.5, eye: 0.5 }, fov: 70, pitch: [[0, -62]],
	},
};

// The value at t along [seconds, value] keys, held before the first and after the last.
function along(keys, t, eased) {
	if (t <= keys[0][0]) return keys[0][1];
	for (let i = 0; i < keys.length - 1; i++) {
		const [t0, a] = keys[i], [t1, b] = keys[i + 1];
		if (t <= t1) return a + (b - a) * (eased ? smoothstep(t0, t1, t) : (t - t0) / (t1 - t0));
	}
	return keys[keys.length - 1][1];
}

// A shot's frame onto the hero: the camera, the direction, the cues (`fresh` is the scene's to
// do: it gets the place and the heading). Returns the keys held (Shift).
export function play(shot, hero, frame, fresh) {
	const t = frame * FRAME;
	if (shot.follow) {  // behind the hero, catching up with its turns
		const want = along(shot.go, t) * DEG + (shot.side ?? 0) * DEG;
		hero.yaw = frame ? hero.yaw + (want - hero.yaw) * (1 - Math.exp(-shot.follow * FRAME)) : want;
	} else hero.yaw = along(shot.yaw, t, true) * DEG;
	hero.pitch = along(shot.pitch, t, true) * DEG;
	if (shot.reach) hero.arm = along(shot.reach, t, true);
	if (shot.aim) {
		const [x, z] = shot.aim;
		hero.aim = [x, hero.world.heightAt(x, z), z];
	}
	const speed = along(shot.speed, t), run = speed > hero.walkSpeed;
	hero.steer = rotY([0, 0, -speed / (run ? hero.runSpeed : hero.walkSpeed)], along(shot.go, t) * DEG);
	for (const [at, what, where] of shot.cues ?? [])
		if (Math.round(at / FRAME) === frame) what in STICKS ? hero.setStick(what) : what === 'fresh' ? fresh(where, along(shot.go, t) * DEG) : hero[what]();
	return (code) => code === 'ShiftLeft' && run;
}
