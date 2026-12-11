// Vertex entry of VFXIce (materials/HGRPVfxIce.wgsl) on a particle renderer: expands the particle
// shape in world space (core/particle_expand.wgsl), and hands the world position, normal,
// tangent, and UV to hgrp_vfxice_vertex.
@vertex
fn vs_main(input: ParticleVertexInput) -> HGRPVfxIceVaryings {
    let particle = particle_expand(input);
    let texcoords = hgrp_particle_texcoords(input, particle);
    return hgrp_vfxice_vertex(
        particle.position_ws,
        particle.normal_ws,
        particle.tangent_ws,
        texcoords.texcoord0.xy,
    );
}
