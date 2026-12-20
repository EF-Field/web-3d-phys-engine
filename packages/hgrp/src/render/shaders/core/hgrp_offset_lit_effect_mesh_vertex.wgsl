// Vertex entry, on a mesh renderer, of the lit-effect shaders that push their vertices
// (VFXWater, VFXDitherAlpha, VFXDitherAlphaNoLighting): the shared HGRP vertex stage, then the
// vertex offset the material file defines (hgrp_lit_effect_vertex_offset) added in world space,
// into the varyings of the lit effect shaders (core/hgrp_lit_effect.wgsl). TEXCOORD0/1 widen to
// (u, v, 0, 1); the vertex color is white (COLOR_0 of the converted effect meshes is not an
// authored color). The bitangent sign is the mesh tangent's, flipped when the model matrix
// mirrors (Unity's unity_WorldTransformParams.w).
@vertex
fn vs_main(input: GLTFVertexInput) -> HGRPLitEffectVaryings {
    let base = hgrp_vertex_output(input);
    let morphed = gltf_morph(input.vertex_index, input.position, input.normal);
    let skin = gltf_skin_matrix(input.joints_0, input.weights_0);
    let normal_dir = (mvp.model_matrix * skin * vec4<f32>(morphed.normal, 0.0)).xyz;
    let model = mat3x3<f32>(
        mvp.model_matrix[0].xyz,
        mvp.model_matrix[1].xyz,
        mvp.model_matrix[2].xyz,
    );
    let mirror = select(1.0, -1.0, determinant(model) < 0.0);
    let texcoord0 = vec4<f32>(input.texcoord_0, 0.0, 1.0);
    let texcoord1 = vec4<f32>(input.texcoord_1, 0.0, 1.0);
    return hgrp_lit_effect_vertex(
        base.world_position + hgrp_lit_effect_vertex_offset(normal_dir, texcoord0, texcoord1),
        base.world_normal,
        vec4<f32>(base.world_tangent, input.tangent.w * mirror),
        texcoord0,
        texcoord1,
        vec4<f32>(1.0),
    );
}
