// VFXWaterRefract dissolve cut (_USE_DISSOLVE; render/material/subsystems.ts
// waterRefractDissolve): returns coverage factor along noise - threshold.
fn hgrp_vfxwaterrefract_dissolve(sets: HGRPVfxUvSets, custom1: vec4<f32>, disturb: vec2<f32>) -> f32 {
    let p = hgrp_vfxwater;
    let uv = hgrp_vfx_layer_uv(
        sets,
        p.dissolve_uv_weights,
        p.dissolve_uv_speed,
        custom1.y,
        p.dissolve_uv_rotate,
        p.dissolve_st,
    ) + disturb;
    let noise = textureSample(dissolve_tex, dissolve_tex_sampler, unity_uv(uv)).r;
    let thresh = (p.dissolve_schedule_offset + custom1.z) * 2.02 - 1.01;
    return clamp((noise - thresh) * p.dissolve_edge_sharp, 0.0, 1.0);
}
