// VFXRadialBlur polar UV selector (_USE_POLARUV; render/material/subsystems.ts
// radialBlurPolarUv): switches MeshUV (0) to centered PolarUV (1 or 2) per _MaskSwitchUV.
fn hgrp_vfxradialblur_uv_base(uv0: vec2<f32>, switch_uv: f32) -> vec2<f32> {
    let c = uv0 - vec2<f32>(0.5);
    let polar = vec2<f32>((atan2(c.x, c.y) + PI) / (2.0 * PI), length(c) * 2.0);
    return select(uv0, polar, switch_uv == 1.0 || switch_uv == 2.0);
}
