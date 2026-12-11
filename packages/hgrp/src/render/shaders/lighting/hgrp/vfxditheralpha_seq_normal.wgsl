// VFXDitherAlpha sequence-frame normal map (_USE_SEQUENCE_FRAME_NORMAL;
// render/material/subsystems.ts ditherSequenceFrameNormal): samples flipbook _SequenceNormalMap
// tiled by _SequenceFrameSize and rotates into world space.
fn hgrp_vfxditheralpha_seq_normal(
    normal: vec3<f32>,
    tangent: vec4<f32>,
    uv0: vec2<f32>,
) -> vec3<f32> {
    let p = hgrp_vfxditheralpha;
    let cols = max(p.sequence_frame_size.x, 1.0);
    let rows = max(p.sequence_frame_size.y, 1.0);
    let total = max(cols * rows, 1.0);
    let frame_idx = ((floor(time_data.time * p.playback_speed) % total) + total) % total;
    let col = frame_idx % cols;
    let row = floor(frame_idx / cols);
    let tile_uv = (fract(uv0) + vec2<f32>(col, rows - 1.0 - row)) / vec2<f32>(cols, rows);
    let texel = textureSample(sequence_normal_map, sequence_normal_map_sampler, unity_uv(tile_uv));
    let xy = vec2<f32>(texel.a * texel.r, texel.g) * 2.0 - vec2<f32>(1.0);
    let z = max(1e-16, sqrt(1.0 - clamp(dot(xy, xy), 0.0, 1.0)));
    let n_ts = normalize(vec3<f32>(xy * p.frame_normal_scale, z));
    let bitangent = cross(normal, tangent.xyz) * select(-1.0, 1.0, tangent.w > 0.0);
    return n_ts.x * tangent.xyz + n_ts.y * bitangent + n_ts.z * normal;
}
