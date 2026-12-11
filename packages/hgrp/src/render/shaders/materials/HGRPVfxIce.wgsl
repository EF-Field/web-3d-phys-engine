// HGRP/Effect/VFXIce — unlit ice crystals on mesh renderers. The `vfxice`
// ForwardOnly pass (_USE_FRESNEL, _PARALLAX_MAP, both, and with
// _USE_DISSOLVE; a motion-vector second target is left
// out). Its keywords are static subsystems here (render/material/subsystems.ts), its float
// toggles uniform fields (HGRPVfxIceParams).
//
//   vertex    the world position pulled 1 mm toward the camera; the vertex color is not read
//   uv        uvBase = uv0, or with _UVSet the position along the object's x axis and the world
//             y; the main map and the NRE map read uvBase × _TilingOffset
//   normal    NRE.xy as a tangent normal (|n| < 0.012 per component snapped to 0), lerped from
//             (0, 0, 1) by _NormalScale; it only feeds the rim
//   color     main.rgb × TintColor → toward ParallaxColor by the parallax mask → toward
//             FresnelColor by FresnelColor.a × rim → + EmmissiveColor × NRE.w; clamped, ÷ exposure
//   alpha     fresA = (1 − affect) + rim × affect (1 without the rim);
//             lerp(fresA, sat(fresA × source + dot(p − origin, M·DissolveDir) + schedule),
//             UseDissolve) × TintColorAlpha; source = the dissolve map or the main alpha
//
// Left out: the ice growth and VAT variants (_USE_ICEGROW, _VAT_RIGIDBODY; no shipped material
// enables them) and _USE_SOFTBLEND (none enables it either). Engine globals the export does not
// carry are read as their neutral values: _GlobalMipBias 0, _DisableAnimateVert 0.

struct HGRPVfxIceVaryings {
    @builtin(position) position: vec4<f32>,
    @location(0) world_position: vec3<f32>,
    @location(1) world_normal: vec3<f32>,
    // xyz the world tangent, w the bitangent sign (the mesh's, flipped by a mirroring transform)
    @location(2) world_tangent: vec4<f32>,
    @location(3) uv0: vec2<f32>,
}

fn hgrp_vfxice_vertex(
    world_position: vec3<f32>,
    world_normal: vec3<f32>,
    world_tangent: vec4<f32>,
    uv0: vec2<f32>,
) -> HGRPVfxIceVaryings {
    let placed = world_position + normalize(mvp.camera_pos - world_position) * (0.001 * hgrp_vfx_units_per_metre());
    var out: HGRPVfxIceVaryings;
    out.position = mvp.projection_matrix * mvp.view_matrix * vec4<f32>(placed, 1.0);
    out.world_position = placed;
    out.world_normal = world_normal;
    out.world_tangent = world_tangent;
    out.uv0 = uv0;
    return out;
}

@fragment
fn fs_main(input: HGRPVfxIceVaryings) -> @location(0) vec4<f32> {
    let p = hgrp_vfxice;
    let view = normalize(mvp.camera_pos - input.world_position);
    // The interpolated frame is used as is, not renormalized, to match the reference look
    let t = input.world_tangent.xyz;
    let n = input.world_normal;
    let b = cross(n, t) * select(-1.0, 1.0, input.world_tangent.w > 0.0);

    let model = hgrp_vfx_model_matrix();
    let origin = (model * vec4<f32>(0.0, 0.0, 0.0, 1.0)).xyz;
    let object_x = model[0].xyz;
    let position_uv = vec2<f32>(
        dot(object_x / max(dot(object_x, object_x), 1e-8), input.world_position - origin) + 1.0,
        input.world_position.y / hgrp_vfx_units_per_metre(),
    );
    // Unity's v-up UV space (core/unity_uv.wgsl), which the world-y position set already is
    let uv_base = select(unity_uv(input.uv0), position_uv, p.uv_set != 0.0);
    let uv_main = uv_base * p.tiling_offset.xy + p.tiling_offset.zw;
    let main = textureSample(main_tex, main_tex_sampler, unity_uv(uv_main));
    let nre = textureSample(nre_map, nre_map_sampler, unity_uv(uv_main));

    let raw = nre.xy * 2.0 - vec2<f32>(1.0);
    let nxy = select(raw, vec2<f32>(0.0), abs(raw) < vec2<f32>(0.012));
    let nz = max(1.0 / 2048.0, sqrt(clamp(1.0 - dot(nxy, nxy), 0.0, 1.0)));
    let n_ts = normalize(mix(vec3<f32>(0.0, 0.0, 1.0), vec3<f32>(nxy, nz), p.normal_scale));
    let n_ws = normalize(n_ts.x * t + n_ts.y * b + n_ts.z * n);

    var color = main.rgb * p.tint_color.rgb;
    color = hgrp_vfxice_parallax(uv_base, vec3<f32>(dot(t, view), dot(b, view), dot(n, view)), color);
    let rim = hgrp_vfxice_fresnel(view, n_ws);
    color = mix(color, p.fresnel_color.rgb, vec3<f32>(p.fresnel_color.a * rim.x));
    color += p.emissive_color.rgb * nre.w;
    color = clamp(color, vec3<f32>(0.0), vec3<f32>(1000.0)) * post_exposure_scale(p.ignore_post_exposure);

    let source = hgrp_vfxice_dissolve_source(uv_base, main.a);
    let units = max(hgrp_vfx_units_per_metre(), 1e-4);
    let dissolve_dir = (model * vec4<f32>(p.dissolve_dir.xyz, 0.0)).xyz;
    let dissolved = clamp(
        rim.y * source + dot(input.world_position - origin, dissolve_dir) / (units * units) + p.dissolve_schedule_offset,
        0.0,
        1.0,
    );
    let alpha = mix(rim.y, dissolved, p.use_dissolve) * p.tint_alpha;
    return hgrp_debug_view(vec4<f32>(color, alpha), input.uv0);
}
