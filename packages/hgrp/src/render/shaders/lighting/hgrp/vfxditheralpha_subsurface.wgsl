// VFXDitherAlpha subsurface scattering (_SUBSURFACE; render/material/subsystems.ts
// ditherSubsurface): wrapped transmission and indirect scatter tinted by _SubsurfaceColor.
fn hgrp_vfxditheralpha_subsurface(
    albedo: vec3<f32>,
    normal: vec3<f32>,
    view: vec3<f32>,
) -> vec3<f32> {
    let p = hgrp_vfxditheralpha;
    let l = key_light_dir();
    let ndotl_back = clamp(dot(-normal, l) * 0.5 + 0.5, 0.0, 1.0);
    let view_back = pow(clamp(dot(view, -l), 0.0, 1.0), 3.0);
    let direct_sss = (ndotl_back * 0.5 + view_back) * scene_lighting.light_color.rgb;
    let indirect_sss = env_irradiance(-normal) * p.subsurface_indirect * p.subsurface_saturation;
    return albedo * p.subsurface_color.rgb * p.subsurface_value * (direct_sss + indirect_sss);
}
