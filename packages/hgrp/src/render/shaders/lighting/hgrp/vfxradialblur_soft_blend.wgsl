// VFXRadialBlur soft blend (_UseSoftBlend; render/material/subsystems.ts
// radialBlurSoftBlend): opacity over the view-depth gap to the opaque scene behind the fragment.
fn hgrp_vfxradialblur_soft_blend(frag_position: vec4<f32>, view_depth: f32) -> f32 {
    let scene = hgrp_vfx_view_depth(textureLoad(scene_depth, vec2<i32>(frag_position.xy), 0));
    return clamp((scene - view_depth) / hgrp_vfxradialblur.soft_distance, 0.0, 1.0);
}
