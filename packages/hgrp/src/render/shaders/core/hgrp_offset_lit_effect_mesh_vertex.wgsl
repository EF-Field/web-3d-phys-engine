// Vertex entry, on a mesh renderer, of the lit-effect shaders that push their vertices
// (VFXWater, VFXDitherAlpha, VFXDitherAlphaNoLighting): the shared HGRP vertex stage, then the
// vertex offset the material file defines (hgrp_lit_effect_vertex_offset) added in world space,
// into the varyings of the lit effect shaders (core/hgrp_lit_effect.wgsl). TEXCOORD0/1 widen to
// (u, v, 0, 1); vertex color is always 1.0. The bitangent sign is the mesh tangent's,
// flipped when the model matrix mirrors (Unity's unity_WorldTransformParams.w).
@vertex
fn vs_main(input: GLTFVertexInput) -> HGRPLitEffectVaryings {
    let v = hgrp_vertex_output_skinned(input);
    let base = v.base;
    let normal_dir = (mvp.model_matrix * v.skin * vec4<f32>(base.rest_normal, 0.0)).xyz;
    let mirror = hgrp_model_mirror_sign();
    let texcoord0 = vec4<f32>(input.texcoord_0, 0.0, 1.0);
    let texcoord1 = vec4<f32>(input.texcoord_1, 0.0, 1.0);
    return hgrp_lit_effect_vertex(
        base.world_position + hgrp_lit_effect_vertex_offset(normal_dir, base.rest_position, texcoord0, texcoord1),
        base.world_normal,
        vec4<f32>(base.world_tangent, input.tangent.w * mirror),
        texcoord0,
        texcoord1,
        vec4<f32>(1.0),
    );
}
