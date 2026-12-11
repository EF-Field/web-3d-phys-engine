// CharacterNPR_VFX vertex offset mask (_USE_VERTOFFSETMASK; render/material/subsystems.ts
// vfxVertexOffsetMask): _OffsetMaskTex.r scales the vertex push via _OffsetMaskPower * 0.2.
fn hgrp_vfx_vertex_offset_mask(uv: vec2<f32>, custom1_y: f32) -> f32 {
    let p = hgrp_vfx;
    let m = p.offset_mask_power * 0.2;
    return m * textureSampleLevel(
        offset_mask_tex,
        offset_mask_tex_sampler,
        hgrp_vfx_offset_uv(uv, p.offset_mask_st, p.offset_mask_speed, custom1_y),
        0.0,
    ).x - m + 1.0;
}
