// Normal map subsystem (_UseBumpMap): tangent-space normal mapping of the interpolated normal
// by _BumpMap. Only permutations with the subsystem on declare the binding and pay for the
// sample. Off-stub: the normalized geometric normal.
//
// _BumpMap holds only two channels: x in R times A (the DXT5nm unpack, kept because it is
// the identity on a map whose alpha is opaque) and y in G, with **B unused and authored as
// zero** in every exported map. Z is therefore reconstructed from xy, not sampled — reading B
// would flip the shading normal into the surface. _BumpScale scales xy only, after the
// reconstruction, so the tilt grows without the normal leaving the unit sphere
// (hgrp-shading-model.md §1.2; the same order lighting/hgrp_npr.wgsl's split normal uses).
fn hgrp_shading_normal(
    world_normal: vec3<f32>,
    world_tangent: vec3<f32>,
    world_bitangent: vec3<f32>,
    uv: vec2<f32>,
) -> vec3<f32> {
    return hgrp_bump_normal(
        textureSample(bump_map, base_sampler, uv),
        world_normal,
        world_tangent,
        world_bitangent,
    );
}

// The same for a vertex stage, which lights between its vertices: off a mip that averages the
// strands a vertex cannot resolve and keeps the shapes the map models (a nose, the ears).
fn hgrp_shading_normal_vertex(
    world_normal: vec3<f32>,
    world_tangent: vec3<f32>,
    world_bitangent: vec3<f32>,
    uv: vec2<f32>,
) -> vec3<f32> {
    return hgrp_bump_normal(
        textureSampleLevel(bump_map, base_sampler, uv, 2.0),
        world_normal,
        world_tangent,
        world_bitangent,
    );
}

fn hgrp_bump_normal(
    packed: vec4<f32>,
    world_normal: vec3<f32>,
    world_tangent: vec3<f32>,
    world_bitangent: vec3<f32>,
) -> vec3<f32> {
    let n = normalize(world_normal);
    let xy = vec2<f32>(packed.x * packed.w, packed.y) * 2.0 - 1.0;
    let z = max(1e-16, sqrt(1.0 - clamp(dot(xy, xy), 0.0, 1.0)));
    let tbn = mat3x3<f32>(normalize(world_tangent), normalize(world_bitangent), n);
    return normalize(tbn * vec3<f32>(xy * hgrp_material.bump_scale, z));
}
