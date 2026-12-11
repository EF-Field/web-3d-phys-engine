// VFXWaterRefract opacity mask (_USE_MASK; render/material/subsystems.ts waterRefractMask).
fn hgrp_vfxwaterrefract_mask(sets: HGRPVfxUvSets, custom: f32, disturb: vec2<f32>) -> f32 {
    let p = hgrp_vfxwater;
    let uv = hgrp_vfx_layer_uv(
        sets,
        p.mask_uv_weights,
        p.mask_uv_speed,
        custom,
        p.mask_uv_rotate,
        p.mask_st,
    ) + disturb * p.mask_use_disturb;
    return hgrp_vfx_as_alpha(textureSample(mask_tex, mask_tex_sampler, unity_uv(uv)), p.mask_as_alpha).a;
}
