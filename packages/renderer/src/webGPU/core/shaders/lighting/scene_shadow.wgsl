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

// What the scene's own map lets through of the key light, and what both maps do
struct SceneShadow {
    scene: f32,
    key: f32,
}

fn sample_scene_shadow(world_position: vec3<f32>, n: vec3<f32>) -> f32 {
    return sample_scene_shadows(world_position, n).key;
}

fn sample_scene_shadows(world_position: vec3<f32>, n: vec3<f32>) -> SceneShadow {
    let params = scene_lighting.scene_shadow_params;
    if params.w < 0.5 {
        return SceneShadow(1.0, 1.0);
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
    return SceneShadow(scene, mix(1.0, min(scene, characters), params.z));
}

// The characters' shadow where the key light does not reach: in a room, under a roof. They are
// shaded by the key light even there, so they shadow the light that is there along its direction,
// by scene_shadow_params2.z. That light comes from all around, so the edge softens with the
// distance to what casts it, and the shadow ends a volume's depth behind the characters: it
// would otherwise go on through floors and walls.
const FILL_SHADOW_TAPS: u32 = 16u;
const FILL_SHADOW_SEARCH_METRES: f32 = 0.12;
// How much wider the edge gets per unit of distance to the caster
const FILL_SHADOW_SPREAD: f32 = 0.18;
const FILL_SHADOW_MIN_METRES: f32 = 0.015;
const FILL_SHADOW_GOLDEN_ANGLE: f32 = 2.39996323;

fn sample_characters_fill_shadow(world_position: vec3<f32>, n: vec3<f32>) -> f32 {
    let strength = scene_lighting.scene_shadow_params2.z;
    let facing = smoothstep(0.0, 0.25, dot(n, key_light_dir()));
    if strength <= 0.0 || facing <= 0.0 {
        return 1.0;
    }
    let position = scene_shadow_offset(world_position, n);
    let at = scene_shadow_character_lookup(position);
    let view_proj = scene_lighting.light_view_proj;
    let behind = (view_proj * vec4<f32>(position, 1.0)).z - 1.0;
    if at.w < 0.5 || behind >= 1.0 {
        return 1.0;
    }
    // The light camera is orthographic: its rows' lengths are clip units per world unit
    let uv_per_unit = 0.5 * length(vec3<f32>(view_proj[0].x, view_proj[1].x, view_proj[2].x));
    let depth_per_unit = length(vec3<f32>(view_proj[0].z, view_proj[1].z, view_proj[2].z));
    let metre = scene_lighting.frame_params.z;
    let receiver = at.z + max(behind, 0.0);

    var gap_sum = 0.0;
    var hits = 0.0;
    let search = FILL_SHADOW_SEARCH_METRES * metre * uv_per_unit;
    for (var i = 0u; i < FILL_SHADOW_TAPS; i++) {
        let depths = fill_shadow_depths(at.xy, search, i);
        let hit = vec4<f32>(1.0) - step(vec4<f32>(at.z), depths);
        gap_sum += dot(vec4<f32>(receiver) - depths, hit);
        hits += dot(hit, vec4<f32>(1.0));
    }
    if hits < 0.5 {
        return 1.0;
    }
    let distance = gap_sum / hits / depth_per_unit;
    let radius = clamp(
        distance * FILL_SHADOW_SPREAD,
        FILL_SHADOW_MIN_METRES * metre,
        FILL_SHADOW_SEARCH_METRES * metre,
    ) * uv_per_unit;
    var lit = 0.0;
    for (var i = 0u; i < FILL_SHADOW_TAPS; i++) {
        lit += dot(step(vec4<f32>(at.z), fill_shadow_depths(at.xy, radius, i)), vec4<f32>(0.25));
    }
    let occluded = 1.0 - lit / f32(FILL_SHADOW_TAPS);
    let fade = 1.0 - smoothstep(0.0, 1.0, behind);
    return 1.0 - occluded * strength * facing * fade;
}

// Four depths of the characters' map at the i-th point of a disk about `uv`
fn fill_shadow_depths(uv: vec2<f32>, radius: f32, i: u32) -> vec4<f32> {
    let angle = f32(i) * FILL_SHADOW_GOLDEN_ANGLE;
    let along = sqrt((f32(i) + 0.5) / f32(FILL_SHADOW_TAPS)) * radius;
    return textureGather(
        key_light_shadow_maps,
        key_light_shadow_sampler,
        uv + along * vec2<f32>(cos(angle), sin(angle)),
        SCENE_SHADOW_CHARACTERS_LAYER,
    );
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
