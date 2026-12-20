// Vertex entry of VFXBaseV2 on a mesh renderer: the shared HGRP vertex stage (glTF layout,
// skinning, morphs), the Houdini VAT's move of the vertex when the material has one, then the
// effect's own (materials/HGRPVfxBase.wgsl hgrp_vfxbase_vertex).
// The effect reads TEXCOORD0/1 as float4; a mesh feeds a float2 UV, which the input
// assembler widens to (u, v, 0, 1). The vertex color is white: COLOR_0 of the converted effect
// meshes is not an authored color (every vertex of the ink sword's quads carries (0.5, 0, 0.5, 1)).
@vertex
fn vs_main(input: GLTFVertexInput) -> HGRPVfxBaseVaryings {
    let base = hgrp_vertex_output(input);
    let morphed = gltf_morph(input.vertex_index, input.position, input.normal);
    let skin = gltf_skin_matrix(input.joints_0, input.weights_0);
    let normal_dir = (mvp.model_matrix * skin * vec4<f32>(morphed.normal, 0.0)).xyz;
    let p = hgrp_vfxbase;
    let vat = hgrp_houdini_vat(
        input.texcoord_1,
        morphed.position,
        vec3<f32>(p.vat_bound_min_x, p.vat_bound_min_y, p.vat_bound_min_z),
        vec3<f32>(p.vat_bound_max_x, p.vat_bound_max_y, p.vat_bound_max_z),
        p.vat_frame_count,
        p.vat_display_frame,
        p.vat_texture_format,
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
