// VFXBaseV2 lighting (_USE_LIGHTING; render/material/subsystems.ts vfxLighting):
// rotates the surface normal toward world up, accumulates key light (with optional wrapped
// subsurface scatter), baked SH irradiance, and punctual lights.
fn hgrp_vfxbase_lighting(
    albedo: vec3<f32>,
    world_normal: vec3<f32>,
    world_position: vec3<f32>,
) -> vec3<f32> {
    let p = hgrp_vfxbase;
    let mixed_n = mix(world_normal, vec3<f32>(0.0, 1.0, 0.0), p.rotate_normal_to_up);
    let n = select(vec3<f32>(0.0, 1.0, 0.0), normalize(mixed_n), dot(mixed_n, mixed_n) > 1e-8);
    let l = key_light_dir();
    let raw_ndotl = dot(n, l);
    let ndotl = clamp(raw_ndotl, 0.0, 1.0);
    let wrap_ndotl = clamp((raw_ndotl + p.subsurface_intensity) / (1.0 + p.subsurface_intensity), 0.0, 1.0);
    let key = albedo * scene_lighting.light_color.rgb * mix(ndotl, wrap_ndotl, step(1e-4, p.subsurface_intensity));

    let env_strength = select(1.0, p.env_light_strength, p.env_light_strength > 0.0);
    var lit = key + albedo * env_irradiance(n) * env_strength;

    let count = u32(max(scene_lighting.env_params.w, 0.0));
    let inv_scale2 = 1.0 / max(hgrp_vfx_units_per_metre() * hgrp_vfx_units_per_metre(), 1e-8);
    for (var i = 0u; i < count; i = i + 1u) {
        let light = punctual_lights[i];
        if light.shading0.y == 4.0 {
            continue;
        }
        let to_light = light.position_range.xyz - world_position;
        let raw_len2 = dot(to_light, to_light);
        if raw_len2 < 1e-8 {
            continue;
        }
        let dist2 = raw_len2 * inv_scale2;
        let range = light.position_range.w;
        if dist2 > range * range {
            continue;
        }
        let pl = to_light * inverseSqrt(raw_len2);
        let ratio = dist2 / max(range * range, 1e-6);
        let exponent = light.shading0.x;
        var atten: f32;
        if exponent < 0.0 {
            let window = clamp(1.0 - ratio * ratio, 0.0, 1.0);
            atten = (window * window) / (dist2 + 1.0);
        } else {
            atten = pow(max(clamp(1.0 - ratio, 0.0, 1.0), 1e-6), max(exponent, 1e-4));
        }
        if light.color_spot_scale.w > 0.0 {
            let cone = clamp(
                (dot(pl, -light.spot_dir_cos_outer.xyz) - light.spot_dir_cos_outer.w) *
                    light.color_spot_scale.w,
                0.0,
                1.0,
            );
            atten = atten * cone * cone;
        }
        let p_ndotl = clamp(dot(n, pl), 0.0, 1.0);
        lit += albedo * light.color_spot_scale.rgb * p_ndotl * atten;
    }
    return lit;
}
