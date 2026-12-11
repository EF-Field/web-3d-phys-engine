// Houdini VAT fluid-body displacement (_VAT_FLUIDBODY; render/material/subsystems.ts
// houdiniVatFluid): resolves _LookupTable texel offset into _PositionTexture and _RotationTexture
// via textureLoad (zero extra samplers).
fn hgrp_houdini_vat_fluid(
    uv1: vec2<f32>,
    position: vec3<f32>,
    bound_min: vec3<f32>,
    bound_max: vec3<f32>,
    frame_count: f32,
    display_frame: f32,
    texture_format: f32,
) -> vec3<f32> {
    if (1.0 - uv1.y <= 0.1) {
        return -position;
    }
    let count = max(frame_count, 1.0);
    let frame = (floor(display_frame) - 1.0) % count;
    let row_share = 1.0 - ceil(bound_min.z * 10.0) + bound_min.z * 10.0;
    let stack_share = 1.0 + bound_max.x * 10.0 + floor(-bound_max.x * 10.0);
    let lut_uv = vec2<f32>(uv1.x * row_share, stack_share * (uv1.y + frame / count));
    let lut_dims = vec2<f32>(textureDimensions(lookup_table));
    let lut_px = vec2<i32>(clamp(floor(lut_uv * lut_dims), vec2<f32>(0.0), max(lut_dims - vec2<f32>(1.0), vec2<f32>(0.0))));
    let lut = textureLoad(lookup_table, lut_px, 0);

    let lod_frac = bound_max.y * 10.0 - floor(bound_max.y * 10.0);
    let lut_scale = select(255.0, 2048.0, lod_frac >= 0.5);
    let pos_uv = vec2<f32>(lut.x + lut.y / lut_scale, 1.0 - (lut.z + lut.w / lut_scale));

    let texel = textureSampleLevel(position_texture, position_texture_sampler, pos_uv, 0.0).xyz;
    let rot_dims = vec2<f32>(textureDimensions(rotation_texture));
    let rot_px = vec2<i32>(clamp(floor(pos_uv * rot_dims), vec2<f32>(0.0), max(rot_dims - vec2<f32>(1.0), vec2<f32>(0.0))));
    let _rot = textureLoad(rotation_texture, rot_px, 0);
    let offset = select(mix(bound_min, bound_max, texel), texel, texture_format != 0.0);
    return vec3<f32>(-offset.x, offset.y, offset.z);
}
