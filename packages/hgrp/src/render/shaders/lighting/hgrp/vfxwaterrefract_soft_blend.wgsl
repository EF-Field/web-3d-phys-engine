// VFXWaterRefract soft blend (_USE_SOFTBLEND; render/material/subsystems.ts
// waterRefractSoftBlend): view-depth fade against the opaque scene depth.
fn hgrp_vfxwaterrefract_soft_blend(frag_position: vec4<f32>, view_depth: f32) -> f32 {
    let p = hgrp_vfxwater;
    let scene = hgrp_vfx_view_depth(textureLoad(scene_depth, vec2<i32>(frag_position.xy), 0));
    return clamp((scene - view_depth + p.soft_bias) / max(p.soft_distance, 1e-4), 0.0, 1.0);
}
