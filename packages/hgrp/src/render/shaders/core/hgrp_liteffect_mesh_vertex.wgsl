// Vertex entry of HGRP/LitEffect on a mesh renderer: core/hgrp_lit_effect_mesh_vertex.wgsl's
// inputs, the vertex first moved by the Houdini VAT when the material has one
// (lighting/hgrp/houdini_vat.wgsl).
@vertex
fn vs_main(input: GLTFVertexInput) -> HGRPLitEffectVaryings {
    let v = hgrp_vertex_output_skinned(input);
    let base = v.base;
    let skin = v.skin;
    let mirror = hgrp_model_mirror_sign();
    let p = hgrp_liteffect;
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
    return hgrp_lit_effect_vertex(
        base.world_position + (mvp.model_matrix * skin * vec4<f32>(vat, 0.0)).xyz,
        base.world_normal,
        vec4<f32>(base.world_tangent, input.tangent.w * mirror),
        vec4<f32>(input.texcoord_0, 0.0, 1.0),
        vec4<f32>(input.texcoord_1, 0.0, 1.0),
        vec4<f32>(1.0),
    );
}
