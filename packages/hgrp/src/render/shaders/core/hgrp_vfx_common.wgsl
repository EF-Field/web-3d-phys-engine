// Helpers shared by the HGRP effect shaders (materials/HGRPVfx*.wgsl): their layer UVs rotate
// about the UV centre and take the screen UV set the same way, and their soft fade reads the
// scene depth the same way. Needs the group-1 `mvp` binding and the group-3 `scene_depth`
// and `scene_lighting`.

// The effect parameters that are lengths (near-camera fade, soft fade, screen-UV depth, the pull
// toward the camera, world-axis offsets) are metres of the authored world, and the stage may scale
// its world (sceneSettings.worldUnitsPerMetre). Every such length converts here: the draw's own
// model scale is no measure of it, an effect's nodes scale and animate their own.
fn hgrp_vfx_units_per_metre() -> f32 {
    return scene_lighting.frame_params.z;
}

// Metres in front of the camera of a world position
fn hgrp_vfx_view_metres(world_position: vec3<f32>) -> f32 {
    return -(mvp.view_matrix * vec4<f32>(world_position, 1.0)).z / hgrp_vfx_units_per_metre();
}

// The polar UV set: uv0 about its centre as (angle from +v, turned to 0..1, radius × 2)
fn hgrp_vfx_polar_uv(uv0: vec2<f32>) -> vec2<f32> {
    let c = uv0 - vec2<f32>(0.5);
    return vec2<f32>((atan2(c.x, c.y) + PI) / (2.0 * PI), length(c) * 2.0);
}

fn hgrp_vfx_rotate(uv: vec2<f32>, m: vec4<f32>) -> vec2<f32> {
    // HLSL mul(row vector, float2x2(m.xy, m.zw)) about the UV centre
    let c = uv - vec2<f32>(0.5);
    return vec2<f32>(c.x * m.x + c.y * m.z, c.x * m.y + c.y * m.w) + vec2<f32>(0.5);
}

// The UV sets a VFXDitherAlpha or VFXWater layer weights: uv0, uv1 (TEXCOORD0.zw on a particle)
// and the polar set (zero unless the material enables it), in Unity's v-up UV space
// (core/unity_uv.wgsl). The screen set (weight w) is not built for these shaders.
struct HGRPVfxUvSets {
    a: vec2<f32>,
    b: vec2<f32>,
    polar: vec2<f32>,
}

// A layer's UV as VFXDitherAlpha and VFXWater build it: the sets weighted (x, y, z), scrolled by
// time (speed.xy) and by a custom-data channel (speed.zw), rotated about the centre, tiled. In
// and out in Unity's v-up UV space.
fn hgrp_vfx_layer_uv(
    sets: HGRPVfxUvSets,
    weights: vec4<f32>,
    speed: vec4<f32>,
    custom: f32,
    rotate: vec4<f32>,
    st: vec4<f32>,
) -> vec2<f32> {
    let uv = sets.a * weights.x + sets.b * weights.y + sets.polar * weights.z +
        speed.xy * time_data.time + speed.zw * custom;
    return hgrp_vfx_rotate(uv, rotate) * st.xy + st.zw;
}

// A disturb texel's UV offset (_DisturbTex1): h = r·(1 + Bi) − Bi; with _DisturbTex1Normal
// ((a·h, g)·2 − 1)·UIntensity — the U intensity on both axes — else
// (h·UIntensity, h·VIntensity).
fn hgrp_vfx_disturb_offset(texel: vec4<f32>, bi: f32, as_normal: f32, u: f32, v: f32) -> vec2<f32> {
    let h = texel.x * (bi + 1.0) - bi;
    let from_normal = (vec2<f32>(texel.w * h, texel.y) * 2.0 - vec2<f32>(1.0)) * u;
    return select(vec2<f32>(h * u, h * v), from_normal, as_normal != 0.0);
}

// The dithered cut of VFXDitherAlpha and VFXDitherAlphaNoLighting (their DepthOnly pass): whether
// a fragment of this alpha survives. Jimenez interleaved gradient noise over the pixel centre,
// offset per frame; mode 1 keeps where 0.2·alpha·noise > edge.
fn hgrp_vfx_dither_keep(alpha: f32, pixel: vec2<f32>, tiling: f32, mode: f32, edge: f32) -> bool {
    let noise = fract(
        52.982918 * fract(dot(pixel * tiling + vec2<f32>(scene_lighting.frame_params.x), vec2<f32>(0.06711056, 0.00583715))),
    );
    let keep = select(alpha - noise, 0.2 * alpha * noise - edge, mode > 0.5);
    return keep - 1e-5 >= 0.0;
}

// Metres in front of the camera of a stored depth value, for the standard 0..1 perspective
// projection the renderer uses: clip.z = a·z + b, clip.w = −z.
fn hgrp_vfx_view_depth(depth: f32) -> f32 {
    let a = mvp.projection_matrix[2][2];
    let b = mvp.projection_matrix[3][2];
    return b / (depth + a) / hgrp_vfx_units_per_metre();
}

// The screen-space UV set: the pixel (its integer corner) as −1..1 with the aspect folded into
// v, or the view-space offset to the object's origin (local_pivot_space), optionally the world
// y as v, scaled by the origin's view depth past the near plane so the pattern keeps its size
// as the camera moves (use_depth).
fn hgrp_vfx_screen_uv(
    frag_position: vec4<f32>,
    world_position: vec3<f32>,
    local_pivot_space: f32,
    pos_y_as_screen_v: f32,
    use_depth: f32,
) -> vec2<f32> {
    let screen_size = vec2<f32>(textureDimensions(scene_depth));
    let ndc = floor(frag_position.xy) / screen_size * 2.0 - vec2<f32>(1.0);
    let origin = hgrp_vfx_model_matrix() * vec4<f32>(0.0, 0.0, 0.0, 1.0);
    let units = hgrp_vfx_units_per_metre();
    let view_offset = (mvp.view_matrix * vec4<f32>(world_position - origin.xyz, 0.0)).xy / units;
    var uv = mix(vec2<f32>(ndc.x, ndc.y * screen_size.y / screen_size.x), view_offset, local_pivot_space);
    uv.y = mix(uv.y, world_position.y / units, pos_y_as_screen_v);
    let near = mvp.projection_matrix[3][2] / mvp.projection_matrix[2][2] / units;
    let origin_depth = hgrp_vfx_view_metres(origin.xyz);
    return uv * mix(1.0, max(1.0, origin_depth - near), use_depth);
}

// The direction of an effect's vertex push (_USE_VERTOFFSET of VFXBaseV2, VFXWater and
// VFXDitherAlpha): _OffsetDir.xyz in object space (switch 0), in world space (1, engine units),
// or `normal_dir` (2), the object normal through the model's 3x3, scale kept, not renormalized.
fn hgrp_vfx_offset_dir(normal_dir: vec3<f32>, offset_dir: vec4<f32>, switch_dir: f32) -> vec3<f32> {
    let axis_dir = (hgrp_vfx_model_matrix() * vec4<f32>(offset_dir.xyz, 0.0)).xyz;
    let dir = select(axis_dir, normal_dir, switch_dir == 2.0);
    return select(dir, offset_dir.xyz * hgrp_vfx_units_per_metre(), switch_dir == 1.0);
}

// Where an offset map or its mask is sampled: uv × ST, scrolled by time (speed.xy) and by a
// custom-data channel (speed.zw), unrotated — computed in Unity's v-up UV space, returned in the
// engine's for the sample.
fn hgrp_vfx_offset_uv(uv: vec2<f32>, st: vec4<f32>, speed: vec4<f32>, custom: f32) -> vec2<f32> {
    return unity_uv(
        unity_uv(uv) * st.xy + st.zw + speed.xy * time_data.time + speed.zw * custom,
    );
}

// A layer texel as the effect shaders read it: as is, or its red channel as the alpha of white
// (the "Use … As Alpha" toggles).
fn hgrp_vfx_as_alpha(texel: vec4<f32>, as_alpha: f32) -> vec4<f32> {
    return mix(texel, vec4<f32>(1.0, 1.0, 1.0, texel.x), as_alpha);
}

// The near-camera fade (_UseNearCameraFade): fade in over Start..End of view depth and out over
// Start2..End2 (Start2 > End2), as authored — fade = (start, end, start2, end2).
fn hgrp_vfx_near_fade(view_depth: f32, fade: vec4<f32>, use_fade: f32) -> f32 {
    return select(
        1.0,
        clamp((view_depth - fade.x) / (fade.y - fade.x), 0.0, 1.0)
            * clamp((view_depth - fade.z) / (fade.w - fade.z), 0.0, 1.0),
        use_fade != 0.0,
    );
}
