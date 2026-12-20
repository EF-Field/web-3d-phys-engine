// Vertex entry, on a particle renderer, of the lit-effect shaders that push their vertices
// (VFXWater, VFXDitherAlpha, VFXDitherAlphaNoLighting): the particle shape expanded around its
// instance (core/particle_expand.wgsl), the vertex offset the material file defines
// (hgrp_lit_effect_vertex_offset) along its world normal, TEXCOORD0/1 from the renderer's vertex
// streams (render/material/particle.ts), the particle color. No tangent: no particle system enables
// the tangent stream.
@vertex
fn vs_main(input: ParticleVertexInput) -> HGRPLitEffectVaryings {
    let particle = particle_expand(input);
    let texcoords = hgrp_particle_texcoords(input, particle);
    return hgrp_lit_effect_vertex(
        particle.position_ws +
            hgrp_lit_effect_vertex_offset(particle.normal_ws, texcoords.texcoord0, texcoords.texcoord1),
        particle.normal_ws,
        vec4<f32>(0.0),
        texcoords.texcoord0,
        texcoords.texcoord1,
        particle.color,
    );
}
