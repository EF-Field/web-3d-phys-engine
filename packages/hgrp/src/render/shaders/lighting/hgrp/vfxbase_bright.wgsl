// VFXBaseV2 bright / sector / scan-line reveal (_USE_BRIGHT; render/material/subsystems.ts
// vfxBright): procedural value noise and radial/scan-line/sector masking that bends main UV
// distortion and mixes fill/bright color & edge alpha.

fn hgrp_vfxbase_bright_hash(cell: vec2<f32>) -> f32 {
    return fract(sin(dot(cell, vec2<f32>(12.9898, 78.233))) * 43758.546875);
}

fn hgrp_vfxbase_bright_noise(p: vec2<f32>) -> f32 {
    let i = floor(p);
    let f = fract(p);
    let u = f * f * (vec2<f32>(3.0) - vec2<f32>(2.0) * f);
    let a = hgrp_vfxbase_bright_hash(i);
    let b = hgrp_vfxbase_bright_hash(i + vec2<f32>(1.0, 0.0));
    let c = hgrp_vfxbase_bright_hash(i + vec2<f32>(0.0, 1.0));
    let d = hgrp_vfxbase_bright_hash(i + vec2<f32>(1.0, 1.0));
    return mix(mix(a, b, u.x), mix(c, d, u.x), u.y) * 2.0 - 1.0;
}

fn hgrp_vfxbase_safe_smoothstep(edge0: f32, edge1: f32, x: f32) -> f32 {
    let span = edge1 - edge0;
    if abs(span) < 1e-6 {
        return select(0.0, 1.0, x >= edge0);
    }
    let t = clamp((x - edge0) / span, 0.0, 1.0);
    return t * t * (3.0 - 2.0 * t);
}

fn hgrp_vfxbase_bright_mask(world_position: vec3<f32>, uv0: vec2<f32>) -> vec3<f32> {
    let p = hgrp_vfxbase;
    let model = hgrp_vfx_model_matrix();
    let origin = (model * vec4<f32>(0.0, 0.0, 0.0, 1.0)).xyz;
    let units = max(hgrp_vfx_units_per_metre(), 1e-4);
    let delta = (world_position - origin) / units - p.bright_center.xyz;
    let dist = length(delta);

    let noise_uv = uv0 * p.bright_distort_scale + vec2<f32>(time_data.time * p.bright_distort_speed);
    let n = hgrp_vfxbase_bright_noise(noise_uv);
    let d = dist + n * p.bright_distort_intensity;

    let fwd = normalize((model * vec4<f32>(0.0, 0.0, 1.0, 0.0)).xyz * vec3<f32>(1.0, 0.0, 1.0) + vec3<f32>(0.0, 0.0, 1e-6));
    let dir_xz = delta * vec3<f32>(1.0, 0.0, 1.0);
    let dir_len = length(dir_xz);
    let cos_a = select(1.0, dot(fwd, dir_xz / dir_len), dir_len > 1e-6);

    let radial = hgrp_vfxbase_safe_smoothstep(p.sector_radius, p.sector_center_radius, d);
    let scan_band = hgrp_vfxbase_safe_smoothstep(
        0.0,
        max(p.scan_line_width, 1e-4),
        d - p.scan_line_schedule,
    );
    let sector_cos = cos(radians(clamp(p.sector_angle, 0.0, 180.0)) * 0.5);
    let sector_mask = radial * hgrp_vfxbase_safe_smoothstep(sector_cos - 0.05, min(sector_cos + 0.05, 1.0), cos_a);

    var mask = radial;
    if p.bright_type == 1.0 {
        mask = scan_band;
    } else if p.bright_type == 2.0 {
        mask = sector_mask;
    }
    return vec3<f32>(clamp(mask, 0.0, 1.0), n, scan_band);
}

fn hgrp_vfxbase_bright_distort(world_position: vec3<f32>, uv0: vec2<f32>) -> vec2<f32> {
    let p = hgrp_vfxbase;
    let b = hgrp_vfxbase_bright_mask(world_position, uv0);
    let edge = b.x * (1.0 - b.x) * 4.0;
    let weight = mix(1.0, edge, p.bright_distort_on_edge);
    return vec2<f32>(b.y, hgrp_vfxbase_bright_noise(uv0 * p.bright_distort_scale + vec2<f32>(7.13, time_data.time * p.bright_distort_speed)))
        * p.bright_distort_intensity * weight;
}

fn hgrp_vfxbase_bright_color(
    color: vec4<f32>,
    world_position: vec3<f32>,
    uv0: vec2<f32>,
    vert_alpha: f32,
) -> vec4<f32> {
    let p = hgrp_vfxbase;
    let b = hgrp_vfxbase_bright_mask(world_position, uv0);
    let fill = select(p.bright_color, p.scan_fill_color, p.bright_type == 1.0);
    let weight = b.x * mix(1.0, vert_alpha, p.bright_use_vert_color);
    let rgb = color.rgb + fill.rgb * fill.a * weight;
    let alpha = clamp(mix(color.a, color.a * p.bright_distort_alpha, b.x), 0.0, 1.0);
    return vec4<f32>(rgb, alpha);
}
