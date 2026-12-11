// VFXCaptureMesh screen UV set (_USE_SCREENUV; render/material/subsystems.ts screenUv):
// matches VFXAdvance screen UV and subtracts _OverrideLocalPos.y * _UsePosYAsScreenV.
fn hgrp_vfxbase_screen_uv(frag_position: vec4<f32>, world_position: vec3<f32>) -> vec2<f32> {
    let p = hgrp_vfxadvance;
    let uv = hgrp_vfx_screen_uv(
        frag_position,
        world_position,
        0.0,
        p.pos_y_as_screen_v,
        p.screen_uv_use_depth,
    );
    return vec2<f32>(uv.x, uv.y - p.override_local_pos.y * p.pos_y_as_screen_v);
}
