// VFXCaptureMesh screen UV set (_UseScreenUV; render/material/subsystems.ts screenUv): the
// VFXAdvance set, its world y measured from _OverrideLocalPos — where the capture was taken,
// which is the origin the ghost is left at — so a pattern along y stays on the ghost whatever
// height it was captured at.
fn hgrp_vfxbase_screen_uv(frag_position: vec4<f32>, world_position: vec3<f32>) -> vec2<f32> {
    let origin = mvp.model_matrix * vec4<f32>(0.0, 0.0, 0.0, 1.0);
    let lowered = vec3<f32>(0.0, origin.y * hgrp_vfxadvance.pos_y_as_screen_v, 0.0);
    return hgrp_vfx_screen_uv(
        frag_position,
        world_position - lowered,
        0.0,
        hgrp_vfxadvance.pos_y_as_screen_v,
        hgrp_vfxadvance.screen_uv_use_depth,
    );
}
