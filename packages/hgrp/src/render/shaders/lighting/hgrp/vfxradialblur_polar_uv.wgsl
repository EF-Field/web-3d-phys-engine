// VFXRadialBlur polar UV (_UsePolarUV; render/material/subsystems.ts radialBlurPolarUv): the
// mask reads the polar set instead of uv0 when _MaskSwitchUV is 2.
fn hgrp_vfxradialblur_layer_base(uv0: vec2<f32>, switch_uv: f32) -> vec2<f32> {
    return select(uv0, hgrp_vfx_polar_uv(uv0), switch_uv == 2.0);
}
