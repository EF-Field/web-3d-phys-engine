// The slowly varying lighting of the CharacterNPR surface, evaluated per vertex and interpolated:
// the transparent fur's shells overlap many times over each pixel, and they all light the same
// root surface (the extrusion moves a shell on screen only), so evaluating it per fragment repeats
// one answer for every layer. The key light's ramp, the strands and the colors stay per fragment.
//
// The rig's lights (hgrp_rig_light, lighting/hgrp_punctual.wgsl) are affine in the colors a fragment
// brings, so their sum interpolates as one factor per color.

struct HGRPVertexLight {
    // rgb: factor on the shade blend (col'); a: what the fog leaves of the color before the rig
    col_keep: vec4<f32>,
    // rgb: factor on the shadow tier; a: the character's own shadow
    shadow_tier: vec4<f32>,
    albedo_tier: vec3<f32>,
    spec: vec3<f32>,
    added: vec3<f32>,
    ambient_tint: vec3<f32>,
    env: vec3<f32>,
}

// The fragment's interpolated lighting, set by the entry point before the surface is shaded
var<private> vertex_light: HGRPVertexLight;

fn hgrp_vertex_light(
    world_position: vec3<f32>,
    // The shading normal at the vertex (hgrp_shading_normal_vertex)
    n: vec3<f32>,
    uv0: vec2<f32>,
) -> HGRPVertexLight {
    let view_dir = normalize(mvp.camera_pos - world_position);
    let ndotv = clamp(dot(n, view_dir), 0.0, 1.0);
    let surface = hgrp_metallic_gloss_vertex(uv0);
    let roughness = 1.0 - surface.a;
    let alpha = hgrp_ggx_alpha(roughness);

    var out: HGRPVertexLight;
    out.col_keep = vec4<f32>(0.0, 0.0, 0.0, 1.0);
    out.shadow_tier.a = sample_character_shadow(world_position, n, vec2<f32>(0.0));
    out.ambient_tint = hgrp_ambient_tint(n);
    out.env = env_cube(reflect(-view_dir, n), roughness);

    let point = hgrp_rig_point(world_position, n, n, view_dir, roughness, surface.r, alpha);
    let isotropic = hgrp_no_anisotropy(n, surface.g);
    let count = hgrp_rig_light_count();
    for (var i = 0u; i < count; i = i + 1u) {
        let light = hgrp_rig_light(i, point);
        let keep = 1.0 - light.fog;
        out.col_keep = out.col_keep * keep + vec4<f32>(light.col, 0.0);
        out.shadow_tier = vec4<f32>(
            out.shadow_tier.rgb * keep + light.shadow_tier,
            out.shadow_tier.a,
        );
        out.albedo_tier = out.albedo_tier * keep + light.albedo_tier;
        out.added = out.added * keep + light.added;
        out.spec = out.spec * keep;
        if any(light.spec > vec3<f32>(0.0)) {
            out.spec = out.spec + light.spec * hgrp_rig_lobe(light, n, ndotv, alpha, isotropic);
        }
    }
    return out;
}

fn hgrp_surface_shadow(world_position: vec3<f32>, n: vec3<f32>, frag_coord: vec2<f32>) -> f32 {
    return vertex_light.shadow_tier.a;
}

fn hgrp_surface_ambient(n: vec3<f32>) -> vec3<f32> {
    return vertex_light.ambient_tint;
}

fn hgrp_surface_env(n: vec3<f32>, view_dir: vec3<f32>, roughness: f32) -> vec3<f32> {
    return vertex_light.env;
}

fn hgrp_surface_rig(shaded: vec3<f32>, s: HGRPPunctualInputs) -> vec3<f32> {
    let v = vertex_light;
    return shaded * v.col_keep.a + s.col * v.col_keep.rgb + s.shadow_d * v.shadow_tier.rgb +
        s.albedo_d * v.albedo_tier + s.spec_color * v.spec + v.added;
}
