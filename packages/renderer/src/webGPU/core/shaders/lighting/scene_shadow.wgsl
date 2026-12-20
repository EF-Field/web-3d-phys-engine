// The scene's shadow from the key light: the occlusion of the Default Lit model's direct term
// (scenery, GBuffer-lit effects). Two maps hold it: the scene's, which passes/SceneShadowPass.ts
// renders over the camera's near range, and the characters' own (passes/CharacterShadowPass.ts),
// from the same light. Character shading never reads the scene's — a character's shadows are its
// own map's (lighting/character_shadow.wgsl).
//
// A 4x4-texel box filter of raw-depth comparisons from four gathers, after the same
// slope-scaled lookup offsets as the character shadow (along the normal and toward the light,
// larger toward grazing incidence). Outside a map's volume nothing is shadowed by it.
// The layers of key_light_shadow_maps (renderer/WebGPURenderer.ts)
const SCENE_SHADOW_LAYER: i32 = 1;
const SCENE_SHADOW_CHARACTERS_LAYER: i32 = 0;

// Where a point lies in the scene's map: uv and the depth it compares at; w 0 outside the volume
fn scene_shadow_lookup(position: vec3<f32>) -> vec4<f32> {
    let clip = scene_lighting.scene_light_view_proj * vec4<f32>(position, 1.0);
    let ndc = clip.xyz / clip.w;
    let inside = ndc.z >= 0.0 && ndc.z <= 1.0 && all(abs(ndc.xy) <= vec2<f32>(1.0));
    return vec4<f32>(vec2<f32>(ndc.x, -ndc.y) * 0.5 + vec2<f32>(0.5), ndc.z, select(0.0, 1.0, inside));
}

// The same in the characters' map, whose volume holds them alone: what lies behind it, away from
// the light, is in the shadow of all it holds, so it compares at the far plane
fn scene_shadow_character_lookup(position: vec3<f32>) -> vec4<f32> {
    let clip = scene_lighting.light_view_proj * vec4<f32>(position, 1.0);
    let ndc = clip.xyz / clip.w;
    let inside = scene_lighting.scene_shadow_params.y > 0.5 && ndc.z >= 0.0 &&
        all(abs(ndc.xy) <= vec2<f32>(1.0));
    return vec4<f32>(
        vec2<f32>(ndc.x, -ndc.y) * 0.5 + vec2<f32>(0.5),
        min(ndc.z, 1.0),
        select(0.0, 1.0, inside),
    );
}

// A map depth at or beyond the receiver's: nothing between it and the light
fn scene_shadow_box(at: vec4<f32>, texel: f32, layer: i32) -> f32 {
    if at.w < 0.5 {
        return 1.0;
    }
    var lit = 0.0;
    for (var i = 0u; i < 4u; i++) {
        let corner = vec2<f32>(f32(i & 1u), f32(i >> 1u)) * 2.0 - vec2<f32>(1.0);
        let depths = textureGather(
            key_light_shadow_maps,
            key_light_shadow_sampler,
            at.xy + corner * texel,
            layer,
        );
        lit += dot(step(vec4<f32>(at.z), depths), vec4<f32>(0.0625));
    }
    return lit;
}

fn scene_shadow_point(at: vec4<f32>, layer: i32) -> f32 {
    if at.w < 0.5 {
        return 1.0;
    }
    let depths = textureGather(key_light_shadow_maps, key_light_shadow_sampler, at.xy, layer);
    return dot(step(vec4<f32>(at.z), depths), vec4<f32>(0.25));
}

// The receiver moved along its normal and toward the light, more toward grazing incidence
fn scene_shadow_offset(world_position: vec3<f32>, n: vec3<f32>) -> vec3<f32> {
    let to_light = key_light_dir();
    let slope = 1.0 - clamp(dot(n, to_light), 0.0, 0.9);
    return world_position +
        n * (slope * scene_lighting.scene_shadow_params2.x) +
        to_light * (slope * scene_lighting.scene_shadow_params2.y);
}

fn sample_scene_shadow(world_position: vec3<f32>, n: vec3<f32>) -> f32 {
    let params = scene_lighting.scene_shadow_params;
    if params.w < 0.5 {
        return 1.0;
    }
    let offset_position = scene_shadow_offset(world_position, n);
    let scene = scene_shadow_box(
        scene_shadow_lookup(offset_position),
        params.x,
        SCENE_SHADOW_LAYER,
    );
    let characters = scene_shadow_box(
        scene_shadow_character_lookup(offset_position),
        scene_lighting.shadow_params.x,
        SCENE_SHADOW_CHARACTERS_LAYER,
    );
    return mix(1.0, min(scene, characters), params.z);
}

// The characters' shadow alone, at the scene's strength: for a receiver no scene map covers (the
// bare stage's floor)
fn sample_characters_shadow_on_scene(world_position: vec3<f32>, n: vec3<f32>) -> f32 {
    let characters = scene_shadow_box(
        scene_shadow_character_lookup(scene_shadow_offset(world_position, n)),
        scene_lighting.shadow_params.x,
        SCENE_SHADOW_CHARACTERS_LAYER,
    );
    return mix(1.0, characters, scene_lighting.scene_shadow_params.z);
}

// The scene shadow at a point inside a medium, with no surface to offset from: one gather of each
// map, its four texels' comparisons averaged
fn sample_scene_shadow_point(world_position: vec3<f32>) -> f32 {
    let params = scene_lighting.scene_shadow_params;
    if params.w < 0.5 {
        return 1.0;
    }
    let scene = scene_shadow_point(
        scene_shadow_lookup(world_position),
        SCENE_SHADOW_LAYER,
    );
    let characters = scene_shadow_point(
        scene_shadow_character_lookup(world_position),
        SCENE_SHADOW_CHARACTERS_LAYER,
    );
    return mix(1.0, min(scene, characters), params.z);
}
