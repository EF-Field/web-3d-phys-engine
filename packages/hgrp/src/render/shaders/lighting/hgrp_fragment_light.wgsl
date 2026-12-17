// The slowly varying lighting of the CharacterNPR surface (lighting/hgrp_npr_surface.wgsl),
// evaluated per fragment. lighting/hgrp_vertex_light.wgsl is the interpolated counterpart.

fn hgrp_surface_shadow(world_position: vec3<f32>, n: vec3<f32>, frag_coord: vec2<f32>) -> f32 {
    return sample_character_shadow(world_position, n, frag_coord);
}

fn hgrp_surface_ambient(n: vec3<f32>) -> vec3<f32> {
    return hgrp_ambient_tint(n);
}

fn hgrp_surface_env(n: vec3<f32>, view_dir: vec3<f32>, roughness: f32) -> vec3<f32> {
    return hgrp_env_radiance(n, view_dir, roughness);
}

fn hgrp_surface_rig(shaded: vec3<f32>, s: HGRPPunctualInputs) -> vec3<f32> {
    return hgrp_punctual_lights(shaded, s);
}
