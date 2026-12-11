// Vertex entry of VFXBaseV2 on a particle renderer: the particle shape expanded around its
// instance (core/particle_expand.wgsl), then the effect's own vertex stage
// (materials/HGRPVfxBase.wgsl hgrp_vfxbase_vertex). TEXCOORD0/1 come from the renderer's vertex
// streams through the generated hgrp_particle_texcoords (render/material/particle.ts); the
// vertex color is the particle color. The expanded shape is already in world space, so its
// normal is also the vertex-offset direction.
@vertex
fn vs_main(input: ParticleVertexInput) -> HGRPVfxBaseVaryings {
    let particle = particle_expand(input);
    let texcoords = hgrp_particle_texcoords(input, particle);
    return hgrp_vfxbase_vertex(
        particle.position_ws,
        particle.normal_ws,
        particle.normal_ws * hgrp_vfx_units_per_metre(),
        texcoords.texcoord0,
        texcoords.texcoord1,
        particle.color,
    );
}
