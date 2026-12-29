// The video's takes of the fog (?shot=<name>, recorded by tests/record.mjs): what each one turns
// off (main.js's switches), where the hero starts, the camera's arm, and the inputs as functions of
// the time, so a take is the same on every run. Angles in degrees, 0 looking down -Z, turning left
// as they grow (the hero's yaw); a heading equal to the camera's yaw walks away from the camera.
//   go      heading, [seconds, degrees] keys, straight lines between them (a steady turn is an arc)
//   speed   m/s, [seconds, m/s] keys: 0 stands, up to 3.5 walks, up to 7 runs
//   yaw, pitch   the camera, [seconds, degrees] keys, eased
//   reach   the camera's arm when it changes, [seconds, m] keys, eased
//   aim, share   the camera looks at the point [x, z] mixed with the hero's position by `share`
//           ([seconds, 0..1] keys, eased; 1 is the hero): a camera that stays over the clearing
//   cues    [seconds, what]: dash, slash, wave, a stick (tiny, medium, long), or fresh (a cut in
//           the take: the fog starts again, still and full)
import { lerp3, smoothstep } from '../common/math.js';
import { rotY } from './world.js';
import { STICKS } from './hero.js';

const DEG = Math.PI / 180;
const FRAME = 1001 / 24000;  // s, common/app.js's SHOT_STEP

// Every `gap` seconds from `from` to `to`.
const every = (what, from, to, gap) => Array.from({ length: Math.floor((to - from) / gap) + 1 }, (_, i) => [from + i * gap, what]);

// The sheets' take, the same for 2, 4, 8 and 16: a slow walk seen low, from the side.
const sheets = (count) => ({
	seconds: 12, set: { sheets: count, stir: 0 }, at: [-3.2, 1.6], cam: { arm: 2.8, eye: 0.8 },
	go: [[0, -100], [12, -60]], speed: [[0, 0.8]],
	yaw: [[0, -60], [12, -10]], pitch: [[0, -7]],
});

// The first version of the sim: nothing is pushed back toward rest (the fog isn't refilled, the air
// isn't slowed) and the swirls aren't kept up.
const FIRST = { refill: 0, damping: 1, vorticity: 0 };

// Most takes turn around the clearing's middle, 3.3 m away: 121.5 degrees per second at a run,
// and two dashes half a turn apart bring the hero back onto the circle.
export const SHOTS = {
	// A stagnant fog: a calm walk around the clearing, nothing reacts.
	still: {
		seconds: 20, set: { stir: 0 }, at: [4, 0],
		go: [[0, 0], [20, 430]], speed: [[0, 1.5]],
		yaw: [[0, -30], [20, 300]], pitch: [[0, -17], [20, -22]],
	},
	'sheets-2': sheets(2),
	'sheets-4': sheets(4),
	'sheets-8': sheets(8),
	'sheets-16': sheets(16),
	// Runs in circles and swings the stick: the fog doesn't move.
	nothing: {
		seconds: 20, set: { stir: 0 }, at: [3.3, 0], cam: { arm: 6 }, aim: [0, 0], share: [[0, 0.55]],
		go: [[0, 0], [8.5, 1033], [11.5, 1033], [12, 853], [19, 3], [20, 3]],
		speed: [[0, 0], [0.3, 7], [8.2, 7], [8.5, 0], [11.7, 0], [12, 7], [18.7, 7], [19, 0]],
		yaw: [[0, 20], [20, 75]], pitch: [[0, -25]],
		cues: [...every('slash', 1.5, 7.5, 1.5), [9.2, 'slash'], [10, 'slash'], [10.8, 'slash'], ...every('slash', 13, 18, 1.25), [19.3, 'slash']],
	},
	// The first version of the sim: the fog opens and stays open, no curls.
	v1: {
		seconds: 20, set: FIRST, at: [3.3, 0], cam: { arm: 5.5 }, aim: [0, 0], share: [[0, 0.4]],
		go: [[0, 0], [1.5, 0], [6, 547], [8.5, 547], [12.5, 1033], [15, 1033], [18, 1397], [20, 1397]],
		speed: [[0, 0], [1.2, 0], [1.5, 7], [5.7, 7], [6, 0], [8.2, 0], [8.5, 7], [12.2, 7], [12.5, 0], [14.7, 0], [15, 7], [17.7, 7], [18, 0]],
		yaw: [[0, 30], [20, 100]], pitch: [[0, -28]],
		cues: [[3, 'dash'], [4.48, 'dash'], [6.6, 'slash'], [7.4, 'slash'], [9.5, 'dash'], [10.98, 'dash'], [13, 'long'], [13.2, 'slash'], [14, 'slash'], [18.5, 'slash'], [19.2, 'slash']],
	},
	// What was wrong with it: blown fog that never comes back, then a slash that leaves no curl.
	fails: {
		seconds: 25, set: FIRST, at: [3.3, 0], cam: { arm: 6.5 }, aim: [0, 0], share: [[0, 0.3], [12.5, 0.3], [12.52, 1]],
		go: [[0, 0], [1, 0], [5.5, 547]],
		speed: [[0, 0], [1, 0], [1.3, 7], [5.2, 7], [5.5, 0]],
		yaw: [[0, 60], [12.5, 100], [12.52, 20], [15.5, 20], [17, 95], [19, 95], [20.5, 170], [25, 175]],
		pitch: [[0, -33], [12.5, -33], [12.52, -40]], reach: [[0, 6.5], [12.5, 6.5], [12.52, 3.8]],
		cues: [[2.5, 'dash'], [3.98, 'dash'], [12.5, 'fresh'], [12.5, 'long'], [14, 'slash'], [17.5, 'slash'], [21, 'slash']],
	},
	// The fog as it is now: walk, run, dash, slash, wave attack.
	final: {
		seconds: 30, at: [3.3, 0], cam: { arm: 5 }, aim: [0, 0], share: [[0, 1], [3.5, 1], [5.5, 0.4], [20.5, 0.4], [23, 1]],
		go: [[0, 0], [4, 152], [8.5, 699], [14.5, 699], [19, 1246], [21.5, 1246], [24, 1398]],
		speed: [[0, 2.2], [3.8, 2.2], [4, 7], [8.2, 7], [8.5, 0], [14.2, 0], [14.5, 7], [18.7, 7], [19, 0], [21.5, 0], [21.8, 3.5], [23.7, 3.5], [24, 0]],
		yaw: [[0, -25], [4, 127], [8.5, 150], [12, 230], [14.5, 250], [19, 400], [21.5, 501], [24, 653], [30, 690]],
		pitch: [[0, -18], [4, -24], [8.5, -28], [21.5, -28], [24, -24], [30, -30]], reach: [[0, 5], [24, 5], [30, 6.5]],
		cues: [[5, 'dash'], [6.48, 'dash'], [9, 'slash'], [9.8, 'slash'], [10.5, 'long'], [10.8, 'slash'], [11.6, 'slash'], [12.6, 'wave'],
			[15.5, 'slash'], [16.3, 'slash'], [17, 'dash'], [18.48, 'dash'], [19.3, 'medium'], [19.6, 'slash'], [20.4, 'slash'],
			[24.3, 'long'], [24.8, 'wave'], [27.4, 'wave']],
	},
	// As an action game frames it: behind and above, the hero low in the picture, the long stick.
	'final-side': {
		seconds: 20, set: { stick: 'long' }, at: [2.5, -0.4], cam: { arm: 5, eye: 2.5 },
		go: [[0, 10], [20, 470]], speed: [[0, 1]],
		yaw: [[0, 10], [20, 470]], pitch: [[0, -24]],
		cues: every('slash', 0.8, 19.2, 1.15),
	},
	// The same sim, drawn on the ground (T).
	simview: {
		seconds: 15, set: { simview: 1 }, at: [3.3, 0], cam: { arm: 7.5 }, aim: [0, 0], share: [[0, 0.4]],
		go: [[0, 0], [5, 607], [9, 607], [13, 1093], [15, 1093]],
		speed: [[0, 0], [0.3, 7], [4.7, 7], [5, 0], [8.7, 0], [9, 7], [12.7, 7], [13, 0]],
		yaw: [[0, 40], [15, 100]], pitch: [[0, -48]],
		cues: [[1.5, 'dash'], [2.98, 'dash'], [5.6, 'slash'], [6.4, 'slash'], [7.3, 'wave'], [10, 'dash'], [11.48, 'dash'], [13.5, 'wave']],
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
	hero.yaw = along(shot.yaw, t, true) * DEG;
	hero.pitch = along(shot.pitch, t, true) * DEG;
	if (shot.reach) hero.arm = along(shot.reach, t, true);
	if (shot.aim) {
		const [x, z] = shot.aim;
		hero.aim = lerp3([x, hero.world.heightAt(x, z), z], hero.pos, along(shot.share, t, true));
	}
	const speed = along(shot.speed, t), run = speed > hero.walkSpeed;
	hero.steer = rotY([0, 0, -speed / (run ? hero.runSpeed : hero.walkSpeed)], along(shot.go, t) * DEG);
	for (const [at, what] of shot.cues ?? [])
		if (Math.round(at / FRAME) === frame) what in STICKS ? hero.setStick(what) : what === 'fresh' ? fresh() : hero[what]();
	return (code) => code === 'ShiftLeft' && run;
}
