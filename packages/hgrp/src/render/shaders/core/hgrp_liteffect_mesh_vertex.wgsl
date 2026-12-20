// Vertex entry of HGRP/LitEffect on a mesh renderer: core/hgrp_lit_effect_mesh_vertex.wgsl's
// inputs, the vertex first moved by the Houdini VAT when the material has one
// (lighting/hgrp/houdini_vat.wgsl).
@vertex
fn vs_main(input: GLTFVertexInput) -> HGRPLitEffectVaryings {
    let base = hgrp_vertex_output(input);
    let model = mat3x3<f32>(
        mvp.model_matrix[0].xyz,
        mvp.model_matrix[1].xyz,
        mvp.model_matrix[2].xyz,
    );
    let mirror = select(1.0, -1.0, determinant(model) < 0.0);
    let p = hgrp_liteffect;
    let morphed = gltf_morph(input.vertex_index, input.position, input.normal);
    let skin = gltf_skin_matrix(input.joints_0, input.weights_0);
    let vat = hgrp_houdini_vat(
        input.texcoord_1,
        morphed.position,
        vec3<f32>(p.vat_bound_min_x, p.vat_bound_min_y, p.vat_bound_min_z),
        vec3<f32>(p.vat_bound_max_x, p.vat_bound_max_y, p.vat_bound_max_z),
        p.vat_frame_count,
        p.vat_display_frame,
        p.vat_texture_format,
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
