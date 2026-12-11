// CharacterNPR_VFX vertex offset (_USE_VERTOFFSET; render/material/subsystems.ts
// vfxVertexOffset): pushes along object/world _OffsetDir or normal by _OffsetTex.r.
fn hgrp_vfx_vertex_offset(
    normal_dir: vec3<f32>,
    uv: vec2<f32>,
    custom1_y: f32,
    mask: f32,
) -> vec3<f32> {
    let p = hgrp_vfx;
    let push = textureSampleLevel(
        offset_tex,
        offset_tex_sampler,
        hgrp_vfx_offset_uv(uv, p.offset_tex_st, p.offset_speed, custom1_y),
        0.0,
    ).x * (1.0 + p.bi_offset) - p.bi_offset;
    return hgrp_vfx_offset_dir(normal_dir, p.offset_dir, p.offset_switch_dir) *
        (p.offset_intensity + p.offset_dir.w * custom1_y) * push * mask;
}
