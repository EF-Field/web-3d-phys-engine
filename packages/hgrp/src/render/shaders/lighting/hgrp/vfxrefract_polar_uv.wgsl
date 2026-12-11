// VFXRefract polar UV (_UsePolarUV; render/material/subsystems.ts refractPolarUv): a layer whose
// _<Layer>SwitchUV is 2 reads the polar set instead of uv0.
fn hgrp_vfxrefract_layer_base(uv0: vec2<f32>, switch_uv: f32) -> vec2<f32> {
    return select(uv0, hgrp_vfx_polar_uv(uv0), switch_uv == 2.0);
}
