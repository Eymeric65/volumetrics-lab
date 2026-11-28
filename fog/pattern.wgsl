// The fog's pattern where the flow hasn't moved it, in the sim's cells: the sim relaxes its
// pattern channel toward it and the sheets use it past the sim's border.
fn hash(i: vec2f) -> f32 {
	return fract(sin(dot(i, vec2f(127.1, 311.7))) * 43758.5453);
}

fn value_noise(x: vec2f) -> f32 {
	let i = floor(x);
	var f = x - i;
	f = f * f * (3.0 - 2.0 * f);
	return mix(mix(hash(i), hash(i + vec2f(1, 0)), f.x), mix(hash(i + vec2f(0, 1)), hash(i + vec2f(1, 1)), f.x), f.y);
}

fn world_noise(world_cell: vec2f) -> f32 {
	return (value_noise(world_cell / 14.0) * 2.0 + value_noise(world_cell / 6.0)) / 3.0;
}
