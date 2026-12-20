// Depth prepass: renders the HGRP character into a sampleable depth texture that the
// forward pass reads for screen-space effects (depth rim), and its screen motion since the
// previous frame into the velocity target the TAA reprojects it by. Standalone source (imported
// directly by DepthPrepass.ts, same rule as tonemap.wgsl — a fixed single-pipeline pass
// does not go through the material-shader registration machinery), so structs are declared
// here. The uniform declares the leading matrices of MVPUniforms and, past the camera and
// weather fields it skips, the unjittered clip transforms of this frame and the previous one
// (MVPUniformManager.calculateMVPUniformData). The position transform must match
// hgrp_vertex.wgsl (projection * view * model) so prepass and forward depths agree.

struct PrepassMVPUniforms {
    mvp_matrix: mat4x4<f32>,
    model_matrix: mat4x4<f32>,
    view_matrix: mat4x4<f32>,
    projection_matrix: mat4x4<f32>,
    // normal_matrix, the camera vectors and the weather of MVPUniforms
    skipped: array<vec4<f32>, 10>,
    // Projection * view * model without the TAA jitter, this frame and the previous one
    clip_matrix: mat4x4<f32>,
    previous_clip_matrix: mat4x4<f32>,
}

@group(0) @binding(0) var<uniform> mvp: PrepassMVPUniforms;
// Same joint palette as the forward pass (group 1 there, group 0 here — this pass binds only
// the MVP group). gltf_skin_matrix comes from core/gltf_skinning.wgsl, prepended by
// DepthPrepass.ts so the skinning math has one definition.
@group(0) @binding(1) var<storage, read> joint_matrices: array<mat4x4<f32>>;
// The morph targets and weights of the same group (gltf_morph_position from
// core/gltf_morphing.wgsl, prepended with the skinning math)
@group(0) @binding(2) var<storage, read> morph_targets: GLTFMorphTargets;
@group(0) @binding(3) var<storage, read> morph_weights: array<f32>;
// The palette of the previous frame (MVPUniformManager keeps a skin's two buffers in turn)
@group(0) @binding(4) var<storage, read> previous_joint_matrices: array<mat4x4<f32>>;

struct PrepassVertexOutput {
    @builtin(position) position: vec4<f32>,
    @location(0) clip: vec4<f32>,
    @location(1) previous_clip: vec4<f32>,
}

@vertex
fn vs_main(
    @location(0) position: vec3<f32>,
    @location(5) joints_0: vec4<u32>,
    @location(6) weights_0: vec4<f32>,
    @builtin(vertex_index) vertex_index: u32,
) -> PrepassVertexOutput {
    // The morph weights have no previous frame: a morph's own motion is left out
    let morphed = vec4<f32>(gltf_morph_position(vertex_index, position), 1.0);
    let skinned = gltf_skin_matrix(joints_0, weights_0) * morphed;
    let previous_skinned = gltf_skin_blend(
        previous_joint_matrices[joints_0.x],
        previous_joint_matrices[joints_0.y],
        previous_joint_matrices[joints_0.z],
        previous_joint_matrices[joints_0.w],
        weights_0,
    ) * morphed;
    var output: PrepassVertexOutput;
    output.position = mvp.projection_matrix * mvp.view_matrix * mvp.model_matrix * skinned;
    output.clip = mvp.clip_matrix * skinned;
    output.previous_clip = mvp.previous_clip_matrix * previous_skinned;
    return output;
}

// Velocity target (passes/taa.wgsl): xy the uv the surface had last frame minus its uv now,
// z its distance along the view (clip w), which tells the TAA whether the surface it sees is
// this one, w 1 where a surface was written
@fragment
fn fs_main(input: PrepassVertexOutput) -> @location(0) vec4<f32> {
    let uv = (input.clip.xy / input.clip.w) * vec2<f32>(0.5, -0.5);
    let previous_uv = (input.previous_clip.xy / input.previous_clip.w) * vec2<f32>(0.5, -0.5);
    return vec4<f32>(previous_uv - uv, input.clip.w, 1.0);
}

// A dissolving material (VFX_CHARACTER_DISSOLVE) leaves depth only where its color pass keeps
// the pixel: passes/hgrp_dissolve_clip.wgsl, spliced in by DepthPrepass.ts.
@vertex
fn vs_dissolve(
    @location(0) position: vec3<f32>,
    @location(2) texcoord_0: vec2<f32>,
    @location(3) texcoord_1: vec2<f32>,
    @location(5) joints_0: vec4<u32>,
    @location(6) weights_0: vec4<f32>,
    @builtin(vertex_index) vertex_index: u32,
) -> DepthClipVertexOutput {
    let skin = gltf_skin_matrix(joints_0, weights_0);
    let world = mvp.model_matrix * skin * vec4<f32>(gltf_morph_position(vertex_index, position), 1.0);
    var output: DepthClipVertexOutput;
    output.position = mvp.projection_matrix * mvp.view_matrix * world;
    output.texcoord_0 = texcoord_0;
    output.texcoord_1 = texcoord_1;
    output.world_position = world.xyz;
    return output;
}

@fragment
fn fs_dissolve(input: DepthClipVertexOutput) {
    depth_clip(input, mvp.view_matrix, mvp.model_matrix[3].xyz);
}
