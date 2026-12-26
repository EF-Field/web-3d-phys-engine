// The sky stage's uniforms (renderer/passes/SkyStage.ts). Needs core/atmosphere_types.wgsl.

struct SkyUniforms {
    // Clip space to world: the frame camera's inverse view-projection
    inv_view_proj: mat4x4<f32>,
    // x: 1 when the environment is the atmosphere, 0 for the HDRI's cubemap; y: 1 when the
    // cloud map holds this frame's clouds; z: 1 when below the horizon shows the horizon
    mode: vec4<f32>,
    atmosphere: Atmosphere,
}
