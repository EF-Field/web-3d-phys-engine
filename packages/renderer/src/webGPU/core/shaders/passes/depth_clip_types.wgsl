// The contract between a depth-only pass (passes/depth_prepass.wgsl, passes/character_shadow.wgsl)
// and a material family's depth clip (MaterialFamily.depth.clip): the pass's clip vertex stage
// writes this, and the clip's `depth_clip(input, view_matrix, object_origin)` discards the pixels
// the material's color pass discards. Spliced ahead of the clip by DepthPrepass.ts and
// CharacterShadowPass.ts.
struct DepthClipVertexOutput {
    @builtin(position) position: vec4<f32>,
    @location(0) texcoord_0: vec2<f32>,
    @location(1) texcoord_1: vec2<f32>,
    @location(2) world_position: vec3<f32>,
}
