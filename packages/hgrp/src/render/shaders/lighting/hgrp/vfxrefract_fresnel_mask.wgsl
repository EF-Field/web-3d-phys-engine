// VFXRefract fresnel mask (_USE_FRESNEL_MASK; render/material/subsystems.ts refractFresnelMask):
// attenuates refraction strength by view-angle fresnel using geometric surface normal derivatives.
fn hgrp_vfxrefract_fresnel_mask(world_position: vec3<f32>) -> f32 {
    let p = hgrp_vfxrefract;
    let raw_n = cross(dpdx(world_position), dpdy(world_position));
    let len_n = length(raw_n);
    let n = select(vec3<f32>(0.0, 1.0, 0.0), raw_n / len_n, len_n > 1e-8);
    let view_dir = normalize(mvp.camera_pos - world_position);
    let facing = select(n, -n, dot(n, view_dir) < 0.0);
    let f = pow(max(clamp(dot(view_dir, facing) + p.fresnel_bias, 0.0, 1.0), 1e-6), max(p.fresnel_power, 1e-4));
    return mix(1.0 - f, f, p.fresnel_flip);
}
