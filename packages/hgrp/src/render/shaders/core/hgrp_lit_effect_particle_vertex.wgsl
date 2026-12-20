// Vertex entry of the Default Lit effect shaders (core/hgrp_lit_effect.wgsl) on a particle
// renderer: the particle shape expanded around its instance (core/particle_expand.wgsl), its
// normal (a billboard faces the camera), no tangent, TEXCOORD0/1 from the renderer's vertex
// streams (render/material/particle.ts), the particle color.
@vertex
fn vs_main(input: ParticleVertexInput) -> HGRPLitEffectVaryings {
    let particle = particle_expand(input);
    let texcoords = hgrp_particle_texcoords(input, particle);
    return hgrp_lit_effect_vertex(
        particle.position_ws,
        particle.normal_ws,
        vec4<f32>(0.0),
        texcoords.texcoord0,
        texcoords.texcoord1,
        particle.color,
    );
}
