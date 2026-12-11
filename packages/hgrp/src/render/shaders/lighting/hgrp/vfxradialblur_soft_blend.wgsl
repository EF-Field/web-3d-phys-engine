// VFXRadialBlur soft blend (_USE_SOFTBLEND; render/material/subsystems.ts radialBlurSoftBlend):
// fades opacity across the view-depth gap to the opaque scene behind the fragment.
fn hgrp_vfxradialblur_soft_blend(frag_position: vec4<f32>, view_depth: f32) -> f32 {
    let scene = hgrp_vfx_view_depth(textureLoad(scene_depth, vec2<i32>(frag_position.xy), 0));
    return clamp((scene - view_depth) / max(hgrp_vfxradialblur.soft_distance, 1e-4), 0.0, 1.0);
}
