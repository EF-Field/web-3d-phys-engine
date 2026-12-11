// Vertex entry of the Default Lit effect shaders (core/hgrp_lit_effect.wgsl) on a mesh renderer:
// the shared HGRP vertex stage, TEXCOORD0/1 widened from the mesh's float2 UVs to (u, v, 0, 1)
// as the input assembler would, a white vertex color (COLOR_0 of the converted effect meshes is
// not an authored color). The bitangent sign is the mesh tangent's, flipped when the model
// matrix mirrors (Unity's unity_WorldTransformParams.w).
@vertex
fn vs_main(input: GLTFVertexInput) -> HGRPLitEffectVaryings {
    let base = hgrp_vertex_output(input);
    let mirror = hgrp_model_mirror_sign();
    return hgrp_lit_effect_vertex(
        base.world_position,
        base.world_normal,
        vec4<f32>(base.world_tangent, input.tangent.w * mirror),
        vec4<f32>(input.texcoord_0, 0.0, 1.0),
        vec4<f32>(input.texcoord_1, 0.0, 1.0),
        vec4<f32>(1.0),
    );
}
