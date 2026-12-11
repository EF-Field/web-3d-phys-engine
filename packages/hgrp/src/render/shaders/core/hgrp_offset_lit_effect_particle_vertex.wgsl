// Vertex entry, on a particle renderer, of the lit-effect shaders that push their vertices
// (VFXWater, VFXDitherAlpha, VFXDitherAlphaNoLighting): the particle shape expanded around its
// instance (core/particle_expand.wgsl), the vertex offset the material file defines
// (hgrp_lit_effect_vertex_offset) along its world normal, its world tangent, TEXCOORD0/1 from
// the renderer's vertex streams (render/material/particle.ts), and the particle color.
@vertex
fn vs_main(input: ParticleVertexInput) -> HGRPLitEffectVaryings {
    let particle = particle_expand(input);
    let texcoords = hgrp_particle_texcoords(input, particle);
    return hgrp_lit_effect_vertex(
        particle.position_ws +
            hgrp_lit_effect_vertex_offset(
                particle.normal_ws * hgrp_vfx_units_per_metre(),
                vec3<f32>(0.0),
                texcoords.texcoord0,
                texcoords.texcoord1,
            ),
        particle.normal_ws,
        particle.tangent_ws,
        texcoords.texcoord0,
        texcoords.texcoord1,
        particle.color,
    );
}
