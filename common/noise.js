// The shared tileable noise volume (see noise.wgsl for its four channels).
import { shader, texture, computePipeline, bindGroup } from './gpu.js';

export async function makeNoise(device, size = 128) {
	const tex = texture(device, { size: [size, size, size], format: 'rgba8unorm', dimension: '3d', label: 'noise' });
	const pipeline = computePipeline(device, await shader(device, new URL('noise.wgsl', import.meta.url).href));
	const encoder = device.createCommandEncoder();
	const pass = encoder.beginComputePass();
	pass.setPipeline(pipeline);
	pass.setBindGroup(0, bindGroup(device, pipeline, [tex]));
	pass.dispatchWorkgroups(size / 4, size / 4, size / 4);
	pass.end();
	device.queue.submit([encoder.finish()]);
	return tex;
}
