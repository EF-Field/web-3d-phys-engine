// The aerial perspective's uniforms (renderer/passes/AerialPerspectiveStage.ts). Needs
// core/atmosphere_types.wgsl.

struct AerialPerspective {
    // Clip space to the environment's frame: the frame camera's inverse view-projection turned
    // about the up axis as lighting/scene_light.wgsl env_dir turns world directions
    inv_view_proj: mat4x4<f32>,
    // xyz: the camera in that frame, world units; w: world units per kilometre
    camera: vec4<f32>,
    // x: the farthest distance the volume holds, km; yzw unused
    params: vec4<f32>,
    atmosphere: Atmosphere,
}
