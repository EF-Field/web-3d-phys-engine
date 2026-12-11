// Vertex entry of VFXIce (mesh renderers only): the shared HGRP vertex stage (glTF layout,
// skinning, morphs), then the effect's own (materials/HGRPVfxIce.wgsl hgrp_vfxice_vertex). The
// bitangent sign is the mesh tangent's, flipped when the model matrix mirrors (Unity's
// unity_WorldTransformParams.w).
@vertex
fn vs_main(input: GLTFVertexInput) -> HGRPVfxIceVaryings {
    let v = hgrp_vertex_output_skinned(input);
    let base = v.base;
    let skin = v.skin;
    let mirror = hgrp_model_mirror_sign();
    let p = hgrp_vfxice;
    let bmin = vec3<f32>(p.vat_bound_min_x, p.vat_bound_min_y, p.vat_bound_min_z);
    let bmax = vec3<f32>(p.vat_bound_max_x, p.vat_bound_max_y, p.vat_bound_max_z);
    let vat = hgrp_houdini_vat(
        input.texcoord_1,
        base.rest_position,
        bmin,
        bmax,
        p.vat_frame_count,
        p.vat_display_frame,
        p.vat_texture_format,
    ) + hgrp_houdini_vat_rigid(
        input.texcoord_1,
        base.rest_position,
        bmin,
        bmax,
        p.vat_frame_count,
        p.vat_display_frame,
        p.vat_texture_format,
        p.vat_max_piece_scale,
        p.vat_scale_in_pos_a,
    );
    return hgrp_vfxice_vertex(
        base.world_position + (mvp.model_matrix * skin * vec4<f32>(vat, 0.0)).xyz,
        base.world_normal,
        vec4<f32>(base.world_tangent, input.tangent.w * mirror),
        input.texcoord_0,
    );
}
