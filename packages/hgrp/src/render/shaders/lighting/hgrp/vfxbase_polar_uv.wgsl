// The polar UV set of VFXBaseV2, VFXAdvance and VFXDitherAlpha (_UsePolarUV, dump variant
// b1451; render/material/subsystems.ts polarUv): uv0 about its centre as (angle from +v, turned to 0..1, radius × 2).
fn hgrp_vfxbase_polar_uv(uv0: vec2<f32>) -> vec2<f32> {
    return hgrp_vfx_polar_uv(uv0);
}
