// Core uniform structures for all shaders
// This fragment contains the fundamental uniform structures

// Time-related uniforms
struct TimeUniforms {
    time: f32,
    delta_time: f32,
    frame_count: u32,
    padding: u32,
}

// MVP matrix uniforms
struct MVPUniforms {
    mvp_matrix: mat4x4<f32>,           // Model * View * Projection
    model_matrix: mat4x4<f32>,         // Model transformation
    view_matrix: mat4x4<f32>,          // View transformation  
    projection_matrix: mat4x4<f32>,    // Projection transformation
    normal_matrix: mat4x4<f32>,        // adjoint of model_matrix
    camera_pos: vec3<f32>,             // Camera position
    camera_forward: vec3<f32>,         // Camera forward direction
    // Distance from the camera to its target (FrameData's camera.target) along camera_forward
    camera_target_distance: f32,
    camera_up: vec3<f32>,              // Camera up direction
    camera_right: vec3<f32>,           // Camera right direction
    // The draw's weather (RenderData.environmentEffect): rain, wet below the waterline, wet all
    // over, snow, each 0..1 — the per-draw unity_Float4x5_Param2.x, unpacked
    environment_effect: vec4<f32>,
    // x: the waterline's world height (unity_Float4x5_Param2.y); yzw unused
    environment_waterline: vec4<f32>,
}

// Per-frame scene lighting of the shading frame group (renderer/sceneSettings.ts
// packSceneLighting): the key light, the environment's level and rotation, the character shadow
// map's camera and the frame's shading clock. The environment itself (cubemap and probe) is not
// here: it is baked into the frame group's bindings 6-8 (renderer/passes/EnvironmentBakePass.ts).
struct SceneLighting {
    // xyz: L, toward the key light (unit); w unused
    light_dir: vec4<f32>,
    // rgb: key light color x intensity (Lc); w: the ambient intensity the probe path yields — the
    // scene probe's peak irradiance x _EnvironmentGlobalParams0.x in the authored scenes, the level
    // the baked environment is scaled to here (sceneSettings.ambientIntensity)
    light_color: vec4<f32>,
    // xy: cos / sin of the environment's rotation about the up axis (sceneEnvironment.yaw);
    // z the scene exposure the post pass multiplies in (sceneSettings.exposure), for a material
    // that must come out as authored regardless; w the number of lights the punctual light
    // buffer holds (renderer/sceneLights.ts)
    env_params: vec4<f32>,
    // The character shadow map's light camera (passes/CharacterShadowPass.ts), zero-to-one depth
    light_view_proj: mat4x4<f32>,
    // x: one shadow-map texel in uv; y unused; z: strength; w: 1 when the map holds this
    // frame's casters
    shadow_params: vec4<f32>,
    // The lookup's offsets in world units before its slope scaling: x along the normal, y
    // toward the light; zw unused
    shadow_params2: vec4<f32>,
    // x: the frame offset of dithered coverage — the TAA frame index while TAA accumulates
    // (_TaaFrameInfo.z), 0 otherwise so the pattern holds still; y: the character
    // rain textures' triplanar tiling (_CharacterParams10.z, renderer/sceneWeather.ts); z: world
    // units per metre (sceneSettings.worldUnitsPerMetre); w unused
    frame_params: vec4<f32>,
    // The scene shadow map's light camera (passes/SceneShadowPass.ts), zero-to-one depth
    scene_light_view_proj: mat4x4<f32>,
    // x: one shadow-map texel in uv; y: 1 when the characters' map holds this frame's casters,
    // read for their shadow on the scene; z: strength; w: 1 when the scene is shadowed
    scene_shadow_params: vec4<f32>,
    // The lookup's offsets in world units before its slope scaling: x along the normal, y
    // toward the light; zw unused
    scene_shadow_params2: vec4<f32>,
    // Character directional light overrides:
    // x: ramp_bias (-0.4 default = HGRP_RAMP_BIAS, replaced by m_RampBias when active),
    // y: specular_multiplier (1.0 default = _CharacterParams13.w),
    // z: shadow_multiplier (0.8 default = _CharacterParams0.z, replaced by m_Contrast when active),
    // w: lighting_multiplier (0.9 default = _CharacterParams0.y, replaced by m_Intensity when active)
    char_light_params: vec4<f32>,
    // rgb: AutoTintColor(shadowTintColor) for cloth/hair/eye (_CharacterParams2);
    // w: charShadowTintControl (0 = probe Auto, 1 = CustomTintColor from ignoreSceneShadow)
    char_shadow_tint: vec4<f32>,
    // rgb: skin key light color x intensity (_CharacterParams4, falls back to light_color.rgb);
    // w: m_FaceSDFBias (_CharacterParams16.w)
    char_skin_light_color: vec4<f32>,
    // rgb: AutoTintColor(skinShadowTintColor) for skin (_CharacterParams3);
    // w: m_RimFaceSuppression (_CharacterParams16.z)
    char_skin_shadow_tint: vec4<f32>,
    // Character rim light overrides:
    // rgb: charAutoRimColor x charAutoRimIntensity (0 when off); w: charAutoRimWidth
    char_rim_color_width: vec4<f32>,
    // xy: GetCharAutoRimVector(rimAngle).xy = (sin(2πa - π), cos(2πa - π));
    // z: charAutoRimAlbedo (0..1); w: charAutoRimMode (0 world-horizontal, 1 camera-relative)
    char_rim_params: vec4<f32>,
    // rgb: charFaceRimColor x charFaceRimIntensity (0 when off);
    // w: GetCharFaceRimVector(faceRimAngle).z = -cos(πa)
    char_face_rim_color_dir: vec4<f32>,
    // x: eyeBaseLight, y: eyeHighlight, z: eyeScatterLight,
    // w: selfShadowRealisticMode (0 = CameraVirtualLight, 1 = SceneLight)
    char_eye_params: vec4<f32>,
}

// The baked environment probe (renderer/passes/EnvironmentBakePass.ts, passes/environment_bake.wgsl
// cs_sh): L1 spherical harmonics per channel in Unity's SHAr/SHAg/SHAb layout — dot(sh, (N, 1))
// is a white Lambertian surface's reflected radiance — and x of `peak` the probe path's
// irradiance along the dominant direction, which the shading normalizes the level against.
struct EnvironmentSH {
    r: vec4<f32>,
    g: vec4<f32>,
    b: vec4<f32>,
    peak: vec4<f32>,
}

// One point or spot light of the punctual light buffer, as renderer/sceneLights.ts packs it.
struct PunctualLight {
    // xyz: world position; w: range, beyond which the light is skipped
    position_range: vec4<f32>,
    // rgb: linear color x intensity; w: 1 / (cos inner - cos outer) of a spot light, 0 for a
    // point light
    color_spot_scale: vec4<f32>,
    // xyz: the direction a spot light shines; w: cos of its outer angle
    spot_dir_cos_outer: vec4<f32>,
    // What the family that takes the light reads of it beyond the light itself
    // (MaterialFamily.lights): its own layout, written by its packShading
    shading0: vec4<f32>,
    shading1: vec4<f32>,
}

// Material debug view (renderer/sceneSettings.ts packMaterialDebugView): x = texture slot id
// (index in the HGRP_TEXTURE_SLOTS registry, -1 = off), y = channel mode
// (core/hgrp_debug.wgsl). The generated per-permutation hgrp_debug_view switches on x.
struct MaterialDebugView {
    view: vec4<f32>,
}

// Standard PBR material uniforms
struct MaterialUniforms {
    albedo: vec4<f32>,
    metallic: f32,
    roughness: f32,
    emissive: vec4<f32>,
    emissive_intensity: f32,
}

// PMX-specific material uniforms
struct PMXMaterialUniforms {
    diffuse: vec4<f32>,
    specular: vec3<f32>,
    shininess: f32,
    ambient: vec3<f32>,
    edge_color: vec4<f32>,
    edge_size: f32,
    alpha: f32,
    toon_flag: f32,
    env_flag: f32,
    sphere_mode: f32,
    padding: f32,
}

// Field order must match PMX_SHADING_PARAM_SCHEMA in ShadingParamsManager.ts —
// the buffer is packed in schema order.
struct PMXShadingParams {
    light_dir: vec3<f32>,
    ambient_strength: f32,
    emission_intensity: f32,
    diffuse_floor: f32,
    diffuse_gain: f32,
    min_brightness: f32,
    specular_scale_dark: f32,
    specular_scale_bright: f32,
    env_reflection_strength: f32,
    normal_strength: f32,
    normal_threshold: f32,
    saturation: f32,
    _pad0: f32,
    _pad1: f32,
}
