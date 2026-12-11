// Houdini VAT rigid-body piece displacement (_VAT_RIGIDBODY; render/material/subsystems.ts
// houdiniVatRigid): decodes piece offset from _PositionTexture and loads quaternion rotation
// from _RotationTexture via integer texel coords (point-sampled, zero extra sampler).
fn hgrp_houdini_vat_rigid(
    uv1: vec2<f32>,
    position: vec3<f32>,
    bound_min: vec3<f32>,
    bound_max: vec3<f32>,
    frame_count: f32,
    display_frame: f32,
    texture_format: f32,
    max_piece_scale: f32,
    scale_in_pos_a: f32,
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
    let rot_dims = vec2<f32>(textureDimensions(rotation_texture));
    let rot_px = vec2<i32>(clamp(floor(uv * rot_dims), vec2<f32>(0.0), max(rot_dims - vec2<f32>(1.0), vec2<f32>(0.0))));
    let rot_raw = textureLoad(rotation_texture, rot_px, 0);
    let rot_vec = select((rot_raw.xyz * 2.0 - vec3<f32>(1.0)) * 0.70710678, rot_raw.xyz, texture_format != 0.0);
    let q_w = sqrt(max(0.0, 1.0 - dot(rot_vec, rot_vec)));
    let axis_idx = clamp(i32(floor(pos_tex.w * 4.0)), 0, 3);
    var q = vec4<f32>(rot_vec, q_w);
    if axis_idx == 0 {
        q = vec4<f32>(q_w, rot_vec.x, rot_vec.y, rot_vec.z);
    } else if axis_idx == 1 {
        q = vec4<f32>(rot_vec.x, q_w, rot_vec.y, rot_vec.z);
    } else if axis_idx == 2 {
        q = vec4<f32>(rot_vec.x, rot_vec.y, q_w, rot_vec.z);
    }
    q = normalize(q);
    q = vec4<f32>(q.x, -q.y, -q.z, q.w);

    let offset = select(mix(bound_min, bound_max, pos_tex.xyz), pos_tex.xyz, texture_format != 0.0);
    let piece_scale = select(1.0, (1.0 - fract(pos_tex.w * 4.0)) * max_piece_scale, scale_in_pos_a != 0.0);
    let t = 2.0 * cross(q.xyz, position * piece_scale);
    let rotated = position * piece_scale + q.w * t + cross(q.xyz, t);
    let displaced = vec3<f32>(-offset.x, offset.y, offset.z) + (rotated - position);
    return displaced;
}
