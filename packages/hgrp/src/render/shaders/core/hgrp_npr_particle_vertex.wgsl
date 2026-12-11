// Vertex entry of CharacterNPR (materials/HGRPNpr.wgsl) on a particle renderer: expands the
// particle shape in world space (core/particle_expand.wgsl), applies _BaseMap_ST to uv0, and
// fills GLTFVertexOutput for the standard CharacterNPR fragment stage.
@vertex
fn vs_main(input: ParticleVertexInput) -> GLTFVertexOutput {
    let particle = particle_expand(input);
    let texcoords = hgrp_particle_texcoords(input, particle);
    let n = particle.normal_ws;
    let t = particle.tangent_ws.xyz;
    let b = cross(n, t) * particle.tangent_ws.w;
    let st = hgrp_material.base_map_st;

    var output: GLTFVertexOutput;
    output.world_position = particle.position_ws;
    output.position = mvp.projection_matrix * mvp.view_matrix * vec4<f32>(particle.position_ws, 1.0);
    output.world_normal = n;
    output.world_tangent = t;
    output.world_bitangent = b;
    output.uv0 = unity_st(texcoords.texcoord0.xy, st);
    output.uv1 = input.uv1;
    output.color = particle.color;
    output.rest_position = input.position;
    output.rest_normal = input.normal;
    output.rest_tangent = input.tangent;
    output.position = hgrp_fur_extrude(
        output.position,
        output.world_normal,
        texcoords.texcoord0.xy,
        input.uv1.x,
    );
    return output;
}
