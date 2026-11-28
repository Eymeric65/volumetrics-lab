// The air and the clouds, as two froxel grids fitted to the camera's frustum every frame, filled
// by compute shaders:
//
//   air    (shaders/air.wgsl)     coarse: the sky changes slowly across the screen
//   clouds (shaders/clouds.wgsl)  fine: puffs need the detail; the air grid is folded in while
//                                 integrating, so the composite reads one grid
//
// Both grids share their depth range: from where the ray enters the atmosphere's sphere to where
// it can leave it, so the slices hug the planet whether the camera is in orbit or on the ground.
import { shader, texture, sampler, bindGroup, computePipeline, Uniforms } from '../common/gpu.js';
import { clamp, length } from '../common/math.js';

// Sizes to cycle through while running (R: clouds, T: air). A cloud size holds four RGBA16F
// volumes: 640×360×192 is 1.4 GB of VRAM.
export const AIR_PRESETS = [[64, 36, 32], [128, 72, 64], [256, 144, 64]];
export const CLOUD_PRESETS = [[192, 108, 128], [320, 180, 128], [480, 270, 160], [640, 360, 192]];
const TRANSMITTANCE_SIZE = [256, 64];
const MS_SIZE = [32, 32];
export const PARAMS_ROWS = 18;  // common.wgsl's Params

export class Volumes {
	constructor(device, noise) {
		this.device = device;
		this.noise = noise;
		// Earth's air, rescaled: about twice its vertical optical depth over 3 m
		this.groundRadius = 40;
		this.topRadius = 56;
		this.sunIntensity = 6;
		this.rayleigh = [0.022, 0.05, 0.12];  // scattering per metre at the ground
		this.rayleighHeight = 3;
		this.mie = 0.012;
		this.mieAbsorption = 0.0013;
		this.mieHeight = 1;
		this.mieG = 0.8;
		this.ozone = [0.0065, 0.0188, 0.00085];
		this.ozoneHeight = 8;
		this.ozoneWidth = 3.5;
		this.groundAlbedo = [0.3, 0.3, 0.3];
		this.cloudBottom = 46.5;  // radius
		this.cloudTop = 50.5;
		this.coverage = 0.5;
		this.cloudExtinction = 1.6;  // per metre at full density
		this.detailErosion = 0.35;
		this.windSpeed = 0.012;  // rad / s around the axis
		this.sunStep = 0.35;  // first step of the march toward the sun
		this.cloudAmbient = [0.05, 0.07, 0.11];
		this.history = 0.9;  // weight of last frame's cloud froxels (0: no temporal filter)

		this.airSize = AIR_PRESETS[0];
		this.cloudSize = CLOUD_PRESETS[2];
		this.sunDir = [1, 0, 0];
		this.airOn = true;
		this.cloudsOn = true;
		this.octavesOn = true;
		this.windAngle = 0;
		this.windPaused = false;
		this.range = { near: 0, far: 1, exponent: 1 };
		this.params = new Uniforms(device, PARAMS_ROWS, 'params');
		this.frame = 0;
		this.prev = null;  // last frame's camera rows, for the reprojection
		this.ping = 0;  // which froxel texture is written this frame
		this.lutsDirty = true;
	}

	async init() {
		const d = this.device;
		const [luts, air, clouds] = await Promise.all(['luts', 'air', 'clouds'].map((n) => shader(d, `shaders/${n}.wgsl`)));
		this.pipelines = {
			transmittance: computePipeline(d, luts, 'transmittance'),
			ms: computePipeline(d, luts, 'multiple_scattering_table'),
			air: computePipeline(d, air),
			light: computePipeline(d, clouds, 'light'),
			integrate: computePipeline(d, clouds, 'integrate'),
		};
		this.clamp = sampler(d);
		this.repeat = sampler(d, { repeat: true });
		this.transmittanceLut = texture(d, { size: TRANSMITTANCE_SIZE, label: 'transmittance' });
		this.msLut = texture(d, { size: MS_SIZE, label: 'multiple scattering' });
		const p = this.params.buffer;
		this.lutGroups = [
			bindGroup(d, this.pipelines.transmittance, [p, this.transmittanceLut]),
			bindGroup(d, this.pipelines.ms, [p, null, this.transmittanceLut, this.msLut, this.clamp]),
		];
		this.#createGrids();
	}

	// Swap the grids' resolutions: new textures and bind groups; the old ones are dropped.
	setSizes(air, clouds) {
		this.airSize = air;
		this.cloudSize = clouds;
		this.#createGrids();
	}

	#createGrids() {
		const d = this.device;
		for (const t of Object.values(this.grids ?? {})) t.destroy();
		const vol = (size, label) => texture(d, { size, dimension: '3d', label });
		const g = this.grids = {
			airS: vol(this.airSize, 'air scatter'), airT: vol(this.airSize, 'air transmittance'),
			froxels0: vol(this.cloudSize, 'froxels 0'), froxels1: vol(this.cloudSize, 'froxels 1'),
			outS: vol(this.cloudSize, 'scatter'), outT: vol(this.cloudSize, 'transmittance'),
		};
		const p = this.params.buffer;
		const { air, light, integrate } = this.pipelines;
		this.airGroup = bindGroup(d, air, [p, this.transmittanceLut, this.msLut, this.noise, this.clamp, this.repeat, g.airS, g.airT]);
		// [i] writes froxels i and reads the other as history; integrate reads froxels i
		this.lightGroups = [0, 1].map((i) => bindGroup(d, light,
			[p, this.transmittanceLut, null, this.noise, this.clamp, this.repeat, g[`froxels${i}`], g[`froxels${1 - i}`]]));
		this.integrateGroups = [0, 1].map((i) => bindGroup(d, integrate,
			[p, null, null, null, this.clamp, null, null, null, g.airS, g.airT, g[`froxels${i}`], g.outS, g.outT]));
		this.prev = null;  // new, empty grids: no history to blend
	}

	// The grids' depth range along each ray, fitted to the atmosphere's sphere.
	#fitRange(camPos) {
		const dist = length(camPos);
		const near = Math.max(dist - this.topRadius, 0);
		this.range = { near, far: dist + this.topRadius, exponent: 1 + 1.5 * (1 - clamp(near / this.topRadius, 0, 1)) };
	}

	// Params for this frame. cam: { pos, right, up, back, tanX, tanY }.
	update(dt, cam) {
		if (!this.windPaused) this.windAngle += this.windSpeed * dt;
		this.#fitRange(cam.pos);
		const { near, far, exponent } = this.range;
		const u = this.params;
		const fwd = cam.back.map((x) => -x);
		const camRows = [[...cam.pos, cam.tanX], [...cam.right, cam.tanY], [...cam.up, near], [...fwd, far]];
		const rows = [
			[...this.rayleigh, this.rayleighHeight],
			[this.mie, this.mieAbsorption, this.mieHeight, this.mieG],
			[...this.ozone, this.ozoneHeight],
			[this.groundRadius, this.topRadius, this.ozoneWidth, this.sunIntensity],
			[...this.sunDir, this.airOn ? 1 : 0],
			...camRows,
			[this.cloudBottom, this.cloudTop, this.coverage, this.cloudsOn ? this.cloudExtinction : 0],
			[this.windAngle, this.sunStep, this.detailErosion, exponent],
			[...this.cloudAmbient, this.octavesOn ? 1 : 0],
			[...this.groundAlbedo, performance.now() / 1000],
			...(this.prev ? this.prev.rows : camRows),
			[this.prev ? this.prev.exponent : exponent, this.frame, this.prev ? this.history : 0, this.airSize[2]],
		];
		rows.forEach((r, i) => u.set(i, r));
		u.upload();
		this.prev = { rows: camRows, exponent };
		this.frame++;
	}

	// Records the compute passes: the tables when dirty, the air, the cloud froxels, the integration.
	encode(encoder, timer) {
		const pass = (label, pipeline, group, x, y, z = 1) => {
			const p = encoder.beginComputePass({ label, timestampWrites: timer.pass(label) });
			p.setPipeline(pipeline);
			p.setBindGroup(0, group);
			p.dispatchWorkgroups(Math.ceil(x / 8), Math.ceil(y / 8), z);
			p.end();
		};
		if (this.lutsDirty) {
			pass('tables', this.pipelines.transmittance, this.lutGroups[0], ...TRANSMITTANCE_SIZE);
			pass('ms table', this.pipelines.ms, this.lutGroups[1], ...MS_SIZE);
			this.lutsDirty = false;
		}
		const [cx, cy, cz] = this.cloudSize;
		pass('air', this.pipelines.air, this.airGroup, this.airSize[0], this.airSize[1]);
		pass('cloud froxels', this.pipelines.light, this.lightGroups[this.ping], cx, cy, cz);
		pass('integrate', this.pipelines.integrate, this.integrateGroups[this.ping], cx, cy);
		this.output = { scatter: this.grids.outS, transmittance: this.grids.outT };
		this.ping = 1 - this.ping;
	}
}
