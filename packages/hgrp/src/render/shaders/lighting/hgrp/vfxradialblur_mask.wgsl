// VFXRadialBlur mask (_USE_MASK; render/material/subsystems.ts radialBlurMask):
// its UV scrolls by time and by TEXCOORD1.w — the property label says custom1.x, the code reads w.
fn hgrp_vfxradialblur_mask(uv: vec2<f32>, custom: f32) -> vec4<f32> {
    let p = hgrp_vfxradialblur;
    let base_uv = hgrp_vfxradialblur_uv_base(unity_uv(uv), p.mask_switch_uv);
    let mask_uv = hgrp_vfx_rotate(
        base_uv + p.mask_uv_speed.xy * time_data.time + p.mask_uv_speed.zw * custom,
        p.mask_uv_rotate,
    ) * p.mask_st.xy + p.mask_st.zw;
    return hgrp_vfx_as_alpha(textureSample(mask_tex, mask_tex_sampler, unity_uv(mask_uv)), p.mask_as_alpha);
}
