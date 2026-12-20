// Vertex entry of VFXIce (mesh renderers only): the shared HGRP vertex stage (glTF layout,
// skinning, morphs), then the effect's own (materials/HGRPVfxIce.wgsl hgrp_vfxice_vertex). The
// bitangent sign is the mesh tangent's, flipped when the model matrix mirrors (Unity's
// unity_WorldTransformParams.w).
@vertex
fn vs_main(input: GLTFVertexInput) -> HGRPVfxIceVaryings {
    let base = hgrp_vertex_output(input);
    let model = mat3x3<f32>(
        mvp.model_matrix[0].xyz,
        mvp.model_matrix[1].xyz,
        mvp.model_matrix[2].xyz,
    );
    let mirror = select(1.0, -1.0, determinant(model) < 0.0);
    return hgrp_vfxice_vertex(
        base.world_position,
        base.world_normal,
        vec4<f32>(base.world_tangent, input.tangent.w * mirror),
        input.texcoord_0,
    );
}
