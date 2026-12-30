// The ground fog's sheets (port of ground-fog/fog_layer.gdshader), one instance each. No volume: a
// flat plane lifted to `layer` of the fog's depth over the ground, scaled by the fluid sim's
// density (cleared fog sinks to the ground, pushed fog piles up). Every sheet reads the same
// pattern (the sim carries it along its flow) against a threshold that rises with the sheet:
// together they are slices of one volume, not separate cards.
#include "frame.wgsl"
#include "pattern.wgsl"

@group(0) @binding(4) var depth_tex: texture_depth_2d;  // the opaque pass's

const N = 193u;  // vertices per side: 48 m at 0.25 m
const SPACING = 0.25;
const DRIFT = vec2f(0.8, 0.6);  // the way the sheets drift, when a shot makes them (frame.take.x)
const FOG_COLOR = vec3f(0.6, 0.68, 0.78);
const PATCH_LOW = 0.12;  // the fog's height in its thin patches: the ground shows through them
const SOFTNESS = 0.55;  // width of each sheet's threshold: wide hides the sheet edges
const SOFT_EDGE = 0.15;  // m: fade where the sheet meets the ground or a prop
const FADE_START = 16.0;
const FADE_END = 23.0;

fn sim(xz: vec2f) -> vec4f {
	let still = vec4f(0.0, 0.0, 1.0, world_noise(xz / frame.sim.w - 0.5));
	if (frame.fog.w == 0.0) {
		return still;
	}
	let uv = (xz - frame.sim.xy) / frame.sim.z;
	let edge = min(min(uv.x, uv.y), min(1.0 - uv.x, 1.0 - uv.y));
	return mix(still, textureSampleLevel(sim_tex, smp, uv, 0.0), smoothstep(0.0, 0.1, edge));  // blends into still fog
}

struct Sheet {
	@builtin(position) pos: vec4f,
	@location(0) world: vec3f,
	@location(1) layer: f32,  // 0 bottom .. 1 top
}

@vertex
fn vs(@builtin(vertex_index) i: u32, @builtin(instance_index) sheet: u32) -> Sheet {
	let layer = (f32(sheet) + 0.5) / frame.screen.w;
	let xz = (vec2f(f32(i % N), f32(i / N)) - 0.5 * f32(N - 1u)) * SPACING + frame.fog.xy;
	let s = sim(xz);
	let t = frame.cam.w;
	let depth = frame.take.y;  // m: ankle high (0.45)
	var lift = layer * depth * clamp(s.z, 0.0, 1.6);
	lift += 0.15 * depth * layer * sin(t * 0.7 + xz.x * 0.6) * cos(t * 0.5 + xz.y * 0.5);
	let world = vec3f(xz.x, ground(xz) + 0.02 + lift, xz.y);
	return Sheet(frame.view_proj * vec4f(world, 1.0), world, layer);
}

@fragment
fn fs(v: Sheet) -> @location(0) vec4f {
	let s = sim(v.world.xz);
	var n = s.w;
	if (frame.take.x > 0.0) {  // the sheets slide the pattern along, the top ones now ahead, now behind
		let t = frame.cam.w;
		n = sim(v.world.xz - DRIFT * frame.take.x * (t + 1.5 * (v.layer - 0.5) * sin(0.4 * t))).w;
	}
	let cover = s.z * mix(PATCH_LOW, 1.5, smoothstep(0.25, 0.75, n));  // the fog's local height, 0..1.5: wisps and thin patches
	var alpha = frame.fog.z * smoothstep(v.layer - SOFTNESS, v.layer + SOFTNESS * 0.5, cover);

	let here = view_distance(v.pos.z);
	let behind = view_distance(textureLoad(depth_tex, vec2i(v.pos.xy), 0)) - here;  // scene distance minus this sheet's
	alpha *= clamp(behind / SOFT_EDGE, 0.0, 1.0);
	alpha *= clamp(here / 0.6, 0.0, 1.0);  // not right in front of the camera
	let fade = 1.0 - smoothstep(FADE_START, FADE_END, length(v.world.xz - frame.fog.xy));
	alpha *= fade;
	if (frame.flags.y > 0.0) {  // wireframe: the lines would vanish at one sheet's opacity
		alpha = 0.4 * fade;
	}
	return vec4f(srgb(FOG_COLOR) * (0.75 + 0.35 * v.layer) * (0.85 + 0.3 * n), alpha);
}
