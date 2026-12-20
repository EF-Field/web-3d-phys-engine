// Group 3 of every pipeline shaded by the scene lighting (renderer SHADING_FRAME_BIND_GROUP_LAYOUT_ID):
// the material families' shaders and the instanced glTF batches. A shader may leave declared
// bindings unused (an effect shader takes no rim, so it never reads scene_depth).

// Group 3: per-frame globals — the scene depth (cleared to the far plane where nothing was
// drawn): the depth prepass's characters during the opaque walk, the whole opaque scene from
// the transparent walk on (renderer/passes/SceneDepthResolvePass.ts) — the scene lighting block
// and the material debug view.
@group(3) @binding(0) var scene_depth: texture_depth_2d;
@group(3) @binding(1) var<uniform> scene_lighting: SceneLighting;
@group(3) @binding(2) var<uniform> material_debug: MaterialDebugView;
// The character light rig (renderer/sceneLights.ts). The buffer is allocated at its capacity
// and only the first scene_lighting.env_params.w entries hold this frame's lights, so the
// count comes from the uniform rather than from arrayLength. The scenery's lights follow them,
// scene_lighting.frame_params.w of them.
@group(3) @binding(3) var<storage, read> punctual_lights: array<PunctualLight>;
// The key light's shadow maps, one layer each: the character self-shadow
// (lighting/character_shadow.wgsl) and the scene shadow (lighting/scene_shadow.wgsl). Depth from
// the key light, read through a non-filtering sampler — the character filter gathers raw depths
// to measure the blockers' distance, which a comparison sampler would hide.
@group(3) @binding(4) var key_light_shadow_maps: texture_depth_2d_array;
@group(3) @binding(5) var key_light_shadow_sampler: sampler;
// The baked environment (renderer/passes/EnvironmentBakePass.ts): the IBL cubemap standing in
// for `_CharMaxCubemap`, its trilinear sampler, and the probe's spherical harmonics
@group(3) @binding(6) var env_map: texture_cube<f32>;
@group(3) @binding(7) var env_sampler: sampler;
@group(3) @binding(8) var<storage, read> environment_sh: EnvironmentSH;
// Scene color as it stood before the distortion objects draw (_SceneColorTexture,
// copied once per frame after the transparent walk), and the linear clamp sampler the effects
// read it with. Only the distortion shaders (VFXRefract, VFXRadialBlur) sample it.
@group(3) @binding(9) var scene_color_copy: texture_2d<f32>;
@group(3) @binding(10) var scene_color_sampler: sampler;
// The character rain textures (renderer/sceneWeather.ts), one layer each: 0 cloth drops,
// 1 cloth streaks, 2 face drip, 3 face droplet; read through sampler_LinearRepeat
@group(3) @binding(11) var character_rain_textures: texture_2d_array<f32>;
@group(3) @binding(12) var character_rain_sampler: sampler;
// The character snow texture: xy normal, z coverage threshold, w how much the snow darkens
// dark cloth
@group(3) @binding(13) var character_snow_texture: texture_2d<f32>;
