// The scene's shadow from the key light, sampled from the map passes/SceneShadowPass.ts renders
// over the camera's near range: the occlusion of the Default Lit model's direct term (scenery,
// GBuffer-lit effects). Character shading never reads it — a character's shadows are its own
// map's (lighting/character_shadow.wgsl).
//
// A 4x4-texel box filter of raw-depth comparisons from four gathers, after the same
// slope-scaled lookup offsets as the character shadow (along the normal and toward the light,
// larger toward grazing incidence). Outside the volume nothing is shadowed.
// The scene's layer of key_light_shadow_maps (renderer/WebGPURenderer.ts SCENE_SHADOW_LAYER)
const SCENE_SHADOW_LAYER: i32 = 1;

fn sample_scene_shadow(world_position: vec3<f32>, n: vec3<f32>) -> f32 {
    let params = scene_lighting.scene_shadow_params;
    if params.w < 0.5 {
        return 1.0;
    }
    let to_light = key_light_dir();
    let slope = 1.0 - clamp(dot(n, to_light), 0.0, 0.9);
    let offset_position = world_position +
        n * (slope * scene_lighting.scene_shadow_params2.x) +
        to_light * (slope * scene_lighting.scene_shadow_params2.y);
    let clip = scene_lighting.scene_light_view_proj * vec4<f32>(offset_position, 1.0);
    let ndc = clip.xyz / clip.w;
    if ndc.z < 0.0 || ndc.z > 1.0 || any(abs(ndc.xy) > vec2<f32>(1.0)) {
        return 1.0;
    }
    let uv = vec2<f32>(ndc.x, -ndc.y) * 0.5 + vec2<f32>(0.5);
    var lit = 0.0;
    for (var i = 0u; i < 4u; i++) {
        let corner = vec2<f32>(f32(i & 1u), f32(i >> 1u)) * 2.0 - vec2<f32>(1.0);
        let depths = textureGather(
            key_light_shadow_maps,
            key_light_shadow_sampler,
            uv + corner * params.x,
            SCENE_SHADOW_LAYER,
        );
        // A map depth at or beyond the receiver's: nothing between it and the light
        lit += dot(step(vec4<f32>(ndc.z), depths), vec4<f32>(0.0625));
    }
    return mix(1.0, lit, params.z);
}

// The scene shadow at a point inside a medium, with no surface to offset from: one gather, its
// four texels' comparisons averaged
fn sample_scene_shadow_point(world_position: vec3<f32>) -> f32 {
    let params = scene_lighting.scene_shadow_params;
    if params.w < 0.5 {
        return 1.0;
    }
    let clip = scene_lighting.scene_light_view_proj * vec4<f32>(world_position, 1.0);
    let ndc = clip.xyz / clip.w;
    if ndc.z < 0.0 || ndc.z > 1.0 || any(abs(ndc.xy) > vec2<f32>(1.0)) {
        return 1.0;
    }
    let uv = vec2<f32>(ndc.x, -ndc.y) * 0.5 + vec2<f32>(0.5);
    let depths = textureGather(key_light_shadow_maps, key_light_shadow_sampler, uv, SCENE_SHADOW_LAYER);
    return mix(1.0, dot(step(vec4<f32>(ndc.z), depths), vec4<f32>(0.25)), params.z);
}
