// Houdini VAT particle displacement (_VAT_PARTICLE; render/material/subsystems.ts
// houdiniVatParticle): decodes particle centers from _PositionTexture and particle scale / axes
// from _RotationTexture via integer texel lookup.
fn hgrp_houdini_vat_particle(
    uv0: vec2<f32>,
    uv1: vec2<f32>,
    position: vec3<f32>,
    bound_min: vec3<f32>,
    bound_max: vec3<f32>,
    frame_count: f32,
    display_frame: f32,
    texture_format: f32,
    width_scale: f32,
    height_scale: f32,
) -> vec3<f32> {
    if (1.0 - uv1.y <= 0.1) {
        return -position;
    }
    let count = max(frame_count, 1.0);
    let frame = (floor(display_frame) - 1.0) % count;
    let row_share = 1.0 - ceil(bound_min.z * 10.0) + bound_min.z * 10.0;
    let stack_share = 1.0 + bound_max.x * 10.0 + floor(-bound_max.x * 10.0);
    let uv = vec2<f32>(uv1.x * row_share, stack_share * (uv1.y + frame / count));

    let pos_tex = textureSampleLevel(position_texture, position_texture_sampler, uv, 0.0);
    let offset = select(mix(bound_min, bound_max, pos_tex.xyz), pos_tex.xyz, texture_format != 0.0);

    let raw_right = vec3<f32>(
        dot(mvp.model_matrix[0].xyz, mvp.camera_right),
        dot(mvp.model_matrix[1].xyz, mvp.camera_right),
        dot(mvp.model_matrix[2].xyz, mvp.camera_right),
    );
    let raw_up = vec3<f32>(
        dot(mvp.model_matrix[0].xyz, mvp.camera_up),
        dot(mvp.model_matrix[1].xyz, mvp.camera_up),
        dot(mvp.model_matrix[2].xyz, mvp.camera_up),
    );
    let obj_right = select(vec3<f32>(1.0, 0.0, 0.0), normalize(raw_right), dot(raw_right, raw_right) > 1e-8);
    let obj_up = select(vec3<f32>(0.0, 1.0, 0.0), normalize(raw_up), dot(raw_up, raw_up) > 1e-8);
    let quad_uv = vec2<f32>(uv0.x - 0.5, 0.5 - uv0.y);
    let axis_u = obj_right * (quad_uv.x * width_scale);
    let axis_v = obj_up * (quad_uv.y * height_scale);
    return vec3<f32>(-offset.x, offset.y, offset.z) + axis_u + axis_v - position;
}
