// Vertex entry of the Default Lit effect shaders (core/hgrp_lit_effect.wgsl) on a particle
// renderer: the particle shape expanded around its instance (core/particle_expand.wgsl), its
// world normal and tangent (supporting normal maps & parallax), TEXCOORD0/1 from the renderer's
// vertex streams (render/material/particle.ts), and the particle color.
@vertex
fn vs_main(input: ParticleVertexInput) -> HGRPLitEffectVaryings {
    let particle = particle_expand(input);
    let texcoords = hgrp_particle_texcoords(input, particle);
    return hgrp_lit_effect_vertex(
        particle.position_ws,
        particle.normal_ws,
        particle.tangent_ws,
        texcoords.texcoord0,
        texcoords.texcoord1,
        particle.color,
    );
}
