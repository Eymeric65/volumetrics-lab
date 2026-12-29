// The video's takes of the fog (?shot=<name>, recorded by tests/record.mjs): what each one turns
// off (main.js's switches), where the hero starts, the camera's arm, and the inputs as functions of
// the time, so a take is the same on every run. Angles in degrees, 0 looking down -Z, turning left
// as they grow (the hero's yaw); a heading equal to the camera's yaw walks away from the camera.
//   go      heading, [seconds, degrees] keys, straight lines between them (a steady turn is an arc)
//   speed   m/s, [seconds, m/s] keys: 0 stands, up to 3.5 walks, up to 7 runs
//   yaw, pitch   the camera, [seconds, degrees] keys, eased
//   follow, side   instead of yaw: the camera stays behind the hero (or `side` degrees around
//           it), catching up with its turns at `follow` per second
//   fov     degrees, 70 if not given
//   reach   the camera's arm when it changes, [seconds, m] keys, eased
//   aim     the camera looks at the point [x, z], not at the hero: it doesn't move
//   cues    [seconds, what]: dash, slash, wave, a stick (tiny, medium, long), or fresh with
//           [x, z] (a cut in the take: the fog starts again, still and full, the hero there)
import { smoothstep } from '../common/math.js';
import { rotY } from './world.js';
import { STICKS } from './hero.js';

const DEG = Math.PI / 180;
const FRAME = 1001 / 24000;  // s, common/app.js's SHOT_STEP

// Every `gap` seconds from `from` to `to`.
const every = (what, from, to, gap) => Array.from({ length: Math.floor((to - from) / gap) + 1 }, (_, i) => [from + i * gap, what]);

// The first version of the sim: nothing is pushed back toward rest (the fog isn't refilled, the air
// isn't slowed) and the swirls aren't kept up.
const FIRST = { refill: 0, damping: 1, vorticity: 0, stick: 'long', sim: 32 };

// A camera that doesn't move: high over the clearing's middle, three quarters down, the stones at
// the top of the picture. The hero runs 2.4 m around the middle (a lap in 2.15 s at 7 m/s,
// 167 degrees per second), in the 32 m sim: its border is out of the picture.
const HIGH = { cam: { arm: 7.5, eye: 0.5 }, fov: 50, aim: [0, 0.6], yaw: [[0, 0]], pitch: [[0, -44]], at: [2.4, 0] };

// The sheets' take, the same for 2, 4, 8 and 16: a walk along the stones, seen low from the side.
const sheets = (count) => ({
	seconds: 12, set: { sheets: count, stir: 0 }, at: [7.1, 0], cam: { arm: 3.2, eye: 1 }, fov: 60,
	go: [[0, 0], [12, 290]], speed: [[0, 3]],
	follow: 6, side: -90, pitch: [[0, -6]],
});

export const SHOTS = {
	// A fog that doesn't react: a run around the clearing, seen from behind and above.
	still: {
		seconds: 14, set: { stir: 0 }, at: [4.5, 0], cam: { arm: 4.2 }, fov: 60,
		go: [[0, 0], [14, 980]], speed: [[0, 5.5]],
		follow: 3, pitch: [[0, -30]],
	},
	'sheets-2': sheets(2),
	'sheets-4': sheets(4),
	'sheets-8': sheets(8),
	'sheets-16': sheets(16),
	// Runs a circle and swings the stick: the fog doesn't move.
	nothing: {
		...HIGH, seconds: 14, set: { stir: 0, stick: 'long', sim: 32 },
		go: [[0, 0], [14, 2340]], speed: [[0, 7]],
		cues: every('slash', 0.4, 13.5, 0.7),
	},
	// The first version of the sim: what the hero opens stays open.
	v1: {
		...HIGH, seconds: 14, set: FIRST,
		go: [[0, 0], [14, 2340]], speed: [[0, 7]],
		cues: every('slash', 0.4, 13.5, 0.7),
	},
	// What was wrong with it: blown fog that doesn't come back while the hero runs on further off,
	// then (a cut at 8 s, fresh fog) slashes on a straight walk: the fog slides, no curl.
	fails: {
		...HIGH, seconds: 16, set: FIRST,
		go: [[0, 0], [4.31, 720], [4.76, 720], [8, 1261], [8.01, -90], [10, -90], [10.5, 90], [12.5, 90], [13, 270], [15, 270], [15.5, 450]],
		speed: [[0, 7], [8, 7], [8.01, 3.5]],
		cues: [...every('slash', 0.4, 4.2, 0.7), [8, 'fresh', [-3.6, 1.2]], ...every('slash', 8.2, 15.8, 0.6)],
	},
	// The fog as it is now: two laps slashing and dashing, a turning combo in the middle, a wave
	// attack, two more laps, and a last, wider wave.
	final: {
		...HIGH, seconds: 16, set: { stick: 'long', sim: 32 },
		go: [[0, 0], [4.31, 720], [4.43, 810], [4.85, 810], [7.05, 1114], [8.74, 1114], [8.86, 1204], [13.17, 1924], [13.29, 2014], [13.65, 2014], [16, 2340]],
		speed: [[0, 7], [4.77, 7], [4.85, 0.6], [7.1, 0.6], [7.2, 0], [8.35, 0], [8.4, 7], [13.6, 7], [13.68, 0.6]],
		cues: [...every('slash', 0.3, 2.1, 0.6), [2.4, 'dash'], [3.477, 'dash'], [3.9, 'slash'], ...every('slash', 4.95, 6.9, 0.65), [7.4, 'medium'], [7.5, 'wave'],
			[8.5, 'long'], ...every('slash', 9, 10.2, 0.6), [10.6, 'dash'], [11.677, 'dash'], [12.2, 'slash'], [12.8, 'slash'], [13.8, 'wave'], [14.9, 'slash'], [15.5, 'slash']],
	},
	// As an action game frames it: behind and above, the hero low in the picture, the long stick.
	'final-side': {
		seconds: 14, set: { stick: 'long' }, at: [4.5, 0], cam: { arm: 4.2, eye: 2.2 }, fov: 60,
		go: [[0, 0], [14, 624]], speed: [[0, 3.5]],
		follow: 3, pitch: [[0, -32]],
		cues: every('slash', 0.3, 13.6, 0.6),
	},
	// The same sim (16 m, 128 cells a side), drawn on the ground (T).
	simview: {
		...HIGH, seconds: 14, set: { simview: 1, stick: 'long' }, cam: { arm: 12.5, eye: 0.5 }, fov: 70, pitch: [[0, -62]],
		go: [[0, 0], [14, 2340]], speed: [[0, 7]],
		cues: [...every('slash', 0.4, 4, 0.6), [4.6, 'dash'], [5.677, 'dash'], [7, 'wave'], ...every('slash', 8.5, 11.5, 0.6), [12.3, 'wave']],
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
// do). Returns the keys held (Shift).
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
		if (Math.round(at / FRAME) === frame) what in STICKS ? hero.setStick(what) : what === 'fresh' ? fresh(where) : hero[what]();
	return (code) => code === 'ShiftLeft' && run;
}
