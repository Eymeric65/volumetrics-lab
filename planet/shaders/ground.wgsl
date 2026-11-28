// The moon's ground, lit by hand: the sun through the air (the transmittance table, so the
// light turns orange along the terminator), the clouds' shadows, a little sky light. Written to
// an HDR target; the atmosphere over it comes from the composite.
#include "common.wgsl"
#include "frame.wgsl"

@group(0) @binding(1) var transmittance_lut: texture_2d<f32>;
@group(0) @binding(3) var noise: texture_3d<f32>;
@group(0) @binding(4) var linear_clamp: sampler;
@group(0) @binding(5) var linear_repeat: sampler;

struct Varyings {
	@builtin(position) clip: vec4f,
	@location(0) world: vec3f,
	@location(1) normal: vec3f,
	@location(2) color: vec3f,
}

@vertex
fn vs(@location(0) pos: vec3f, @location(1) normal: vec3f, @location(2) color: vec3f) -> Varyings {
	var v: Varyings;
	v.clip = F.view_proj * vec4f(pos, 1.0);
	v.world = pos;
	v.normal = normal;
	v.color = color;
	return v;
}

@fragment
fn fs(v: Varyings) -> @location(0) vec4f {
	let albedo = pow(v.color, vec3f(2.2));
	let n = normalize(v.normal);
	let r = length(v.world);
	let up = v.world / r;
	let mu = dot(up, P.sun.xyz);
	let sun = P.planet.w * select(vec3f(1.0), sun_transmittance_to(transmittance_lut, linear_clamp, v.world, P.sun.xyz), F.grid.w > 0.0);
	let ndl = max(dot(n, P.sun.xyz), 0.0);
	let wrap = max(dot(n, P.sun.xyz) * 0.5 + 0.5, 0.0);  // soft, toy-like
	let day = smoothstep(-0.3, 0.4, mu);
	let light = sun * mix(ndl, wrap * wrap, 0.25) * cloud_shadow(noise, linear_repeat, v.world) / PI
		+ P.ambient.rgb * 0.8 * P.planet.w * day * (0.5 + 0.5 * dot(n, up))
		+ vec3f(0.012, 0.014, 0.03);  // night: a hint of starlight
	return vec4f(albedo * light, 1.0);
}
