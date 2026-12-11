// VFXWaterRefract tangent normal map (_NORMAL_MAP; render/material/subsystems.ts
// waterRefractNormal): AG-packed normal transformed into world space.
fn hgrp_vfxwaterrefract_normal(
    normal: vec3<f32>,
    tangent: vec4<f32>,
    sets: HGRPVfxUvSets,
    custom: f32,
    disturb: vec2<f32>,
) -> vec3<f32> {
    let p = hgrp_vfxwater;
    let uv = hgrp_vfx_layer_uv(
        sets,
        p.normal_uv_weights,
        p.normal_uv_speed,
        custom,
        p.normal_uv_rotate,
        p.normal_st,
    ) + disturb * p.normal_use_disturb;
    let texel = textureSample(normal_map, normal_map_sampler, unity_uv(uv));
    let xy = vec2<f32>(texel.a * texel.r, texel.g) * 2.0 - vec2<f32>(1.0);
    let z = max(1e-16, sqrt(1.0 - clamp(dot(xy, xy), 0.0, 1.0)));
    let n_ts = normalize(vec3<f32>(xy * p.normal_scale, z));
    let bitangent = cross(normal, tangent.xyz) * select(-1.0, 1.0, tangent.w > 0.0);
    return n_ts.x * tangent.xyz + n_ts.y * bitangent + n_ts.z * normal;
}
