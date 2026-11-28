// The view, for the ground and the composite (the froxel grids read Params instead).
struct Frame {
	view_proj: mat4x4f,
	inv_proj: mat4x4f,
	inv_view: mat4x4f,
	grid: vec4f,     // the cloud grid's size, w: grids ready (0 / 1)
	overlay: vec4f,  // size of the grid whose cells to outline (0: none)
	misc: vec4f,     // x exposure
}

@group(0) @binding(13) var<uniform> F: Frame;
