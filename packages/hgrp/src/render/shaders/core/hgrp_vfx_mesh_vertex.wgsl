// Vertex entry of CharacterNPR_VFX (materials/HGRPVfx.wgsl) on a mesh renderer: the shared HGRP
// vertex stage. TEXCOORD0/1 are the mesh's float2 UVs widened as the input assembler widens
// them, (u, v, 0, 1). The vertex color is white: the glb's COLOR_0 carries the outline's
// averaged normal, not a color.
@vertex
fn vs_main(input: GLTFVertexInput) -> HGRPVfxVaryings {
    let v = hgrp_vertex_output_skinned(input);
    let base = v.base;
    let p = hgrp_vfx;
    let texcoord0 = vec4<f32>(input.texcoord_0, 0.0, 1.0);
    let texcoord1 = vec4<f32>(input.texcoord_1, 0.0, 1.0);
    let offset_uv = select(texcoord0.xy, texcoord1.xy, p.offset_uv_set != 0.0);
    let custom1_y = texcoord1.y * p.in_particle;
    let normal_dir = (mvp.model_matrix * v.skin * vec4<f32>(base.rest_normal, 0.0)).xyz;
    let mask = hgrp_vfx_vertex_offset_mask(offset_uv, custom1_y);
    let push = hgrp_vfx_vertex_offset(normal_dir, offset_uv, custom1_y, mask);
    let to_cam = mvp.camera_pos - base.world_position;
    let cam_len = length(to_cam);
    let units = hgrp_vfx_units_per_metre();
    let pull_dist = min(max(0.0, cam_len - units * 0.05), p.vert_camera_offset * units);
    let cam_pull = select(
        vec3<f32>(0.0),
        (to_cam / cam_len) * pull_dist,
        cam_len > 1e-6 && p.vert_camera_offset != 0.0,
    );
    let world_position = base.world_position + push + cam_pull;
    let mirror = hgrp_model_mirror_sign();
    var out: HGRPVfxVaryings;
    out.position = mvp.projection_matrix * mvp.view_matrix * vec4<f32>(world_position, 1.0);
    out.world_position = world_position;
    out.world_normal = base.world_normal;
    out.texcoord0 = texcoord0;
    out.texcoord1 = texcoord1;
    out.color = vec4<f32>(1.0);
    out.world_tangent = vec4<f32>(base.world_tangent, input.tangent.w * mirror);
    return out;
}
