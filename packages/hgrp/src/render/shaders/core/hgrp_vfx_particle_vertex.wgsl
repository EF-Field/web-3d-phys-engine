// Vertex entry of CharacterNPR_VFX (materials/HGRPVfx.wgsl) on a particle renderer: the
// particle shape expanded around its instance (core/particle_expand.wgsl), TEXCOORD0/1 from the
// renderer's vertex streams through the generated hgrp_particle_texcoords
// (render/material/particle.ts), the particle color as the vertex color.
@vertex
fn vs_main(input: ParticleVertexInput) -> HGRPVfxVaryings {
    let particle = particle_expand(input);
    let texcoords = hgrp_particle_texcoords(input, particle);
    let p = hgrp_vfx;
    let uv0 = texcoords.texcoord0.xy;
    let uv1 = mix(texcoords.texcoord1.xy, texcoords.texcoord0.zw, p.in_particle);
    let offset_uv = select(uv0, uv1, p.offset_uv_set != 0.0);
    let custom1_y = texcoords.texcoord1.y * p.in_particle;
    let mask = hgrp_vfx_vertex_offset_mask(offset_uv, custom1_y);
    let units = hgrp_vfx_units_per_metre();
    let push = hgrp_vfx_vertex_offset(particle.normal_ws * units, offset_uv, custom1_y, mask);
    let to_cam = mvp.camera_pos - particle.position_ws;
    let cam_len = length(to_cam);
    let pull_dist = min(max(0.0, cam_len - units * 0.05), p.vert_camera_offset * units);
    let cam_pull = select(
        vec3<f32>(0.0),
        (to_cam / cam_len) * pull_dist,
        cam_len > 1e-6 && p.vert_camera_offset != 0.0,
    );
    let world_position = particle.position_ws + push + cam_pull;
    var out: HGRPVfxVaryings;
    out.position = mvp.projection_matrix * mvp.view_matrix * vec4<f32>(world_position, 1.0);
    out.world_position = world_position;
    out.world_normal = particle.normal_ws;
    out.texcoord0 = texcoords.texcoord0;
    out.texcoord1 = texcoords.texcoord1;
    out.color = particle.color;
    out.world_tangent = particle.tangent_ws;
    return out;
}
