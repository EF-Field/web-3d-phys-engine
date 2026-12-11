// Vertex entry of VFXBaseV2 on a mesh renderer: the shared HGRP vertex stage (glTF layout,
// skinning, morphs), the Houdini VAT's move of the vertex when the material has one, then the
// effect's own (materials/HGRPVfxBase.wgsl hgrp_vfxbase_vertex).
// The effect reads TEXCOORD0/1 as float4; a mesh feeds a float2 UV, which the input
// assembler widens to (u, v, 0, 1). Vertex color is constant 1.0.
@vertex
fn vs_main(input: GLTFVertexInput) -> HGRPVfxBaseVaryings {
    let v = hgrp_vertex_output_skinned(input);
    let base = v.base;
    let skin = v.skin;
    let normal_dir = (mvp.model_matrix * skin * vec4<f32>(base.rest_normal, 0.0)).xyz;
    let p = hgrp_vfxbase;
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
    ) + hgrp_houdini_vat_fluid(
        input.texcoord_1,
        base.rest_position,
        bmin,
        bmax,
        p.vat_frame_count,
        p.vat_display_frame,
        p.vat_texture_format,
    ) + hgrp_houdini_vat_particle(
        input.texcoord_0,
        input.texcoord_1,
        base.rest_position,
        bmin,
        bmax,
        p.vat_frame_count,
        p.vat_display_frame,
        p.vat_texture_format,
        p.vat_width_scale,
        p.vat_height_scale,
    );
    return hgrp_vfxbase_vertex(
        base.world_position + (mvp.model_matrix * skin * vec4<f32>(vat, 0.0)).xyz,
        base.world_normal,
        normal_dir,
        vec4<f32>(input.texcoord_0, 0.0, 1.0),
        vec4<f32>(input.texcoord_1, 0.0, 1.0),
        vec4<f32>(1.0),
    );
}
