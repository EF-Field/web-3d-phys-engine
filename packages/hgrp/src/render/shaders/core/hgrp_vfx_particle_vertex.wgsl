// Vertex entry of CharacterNPR_VFX (materials/HGRPVfx.wgsl) on a particle renderer: the
// particle shape expanded around its instance (core/particle_expand.wgsl), TEXCOORD0/1 from the
// renderer's vertex streams through the generated hgrp_particle_texcoords
// (render/material/particle.ts), the particle color as the vertex color.
@vertex
fn vs_main(input: ParticleVertexInput) -> HGRPVfxVaryings {
    let particle = particle_expand(input);
    let texcoords = hgrp_particle_texcoords(input, particle);
    var out: HGRPVfxVaryings;
    out.position = mvp.projection_matrix * mvp.view_matrix * vec4<f32>(particle.position_ws, 1.0);
    out.world_position = particle.position_ws;
    out.world_normal = particle.normal_ws;
    out.texcoord0 = texcoords.texcoord0;
    out.texcoord1 = texcoords.texcoord1;
    out.color = particle.color;
    return out;
}
