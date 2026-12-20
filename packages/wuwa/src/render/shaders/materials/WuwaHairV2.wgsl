// M_CharV2_Com's MSM_ToonHair base pass (the 3.6 dump's MI_R2T1DaniyaMd10011Hair01, PS_V2HAIR).
// Its specular is three bands across the strands: HairUVMap.y places a texel along the strand,
// HairNoise jitters it by HairUVMap.x across, and each band reads its colors from a row of
// HairRamp, 0.5 being neutral: below it darkens the base color, above it screens or adds. The
// shadow mask is MainTex.a's lower band; MaskTex.y only biases the terminator, and its x / z
// weigh the bands. Formulas: wuwa kb design/render-pipeline/base-pass-v2.md §2.8, §4; the sparkle
// and the effect layers on top are lighting/wuwa_layers.wgsl's.
//
// HairRamp, HairUVMap and HairNoise sit in slots hair has no use for (bases.ts).

// HairRamp at the row centred on `row`. Its rows are a single texel high and unrelated (three
// bands' colors, then the N.V mask), so no mip below the first may be read: it would mix them
fn wuwa_hair_ramp(u: f32, row: f32) -> vec3<f32> {
    return textureSampleLevel(height_light_tex, height_light_tex_sampler, vec2<f32>(u, row), 0.0).rgb;
}

// One band over the color under it: `ramp` its HairRamp texel, `strength` its highlight's
fn wuwa_hair_band(
    base: vec3<f32>,
    ramp: vec3<f32>,
    hue: vec3<f32>,
    weight: f32,
    strength: f32,
) -> vec3<f32> {
    let dark = base * (vec3<f32>(1.0) + weight * (2.0 * ramp * hue - vec3<f32>(1.0)));
    let glow = strength * weight * hue * (2.0 * ramp - vec3<f32>(1.0));
    let screened = vec3<f32>(1.0) - (vec3<f32>(1.0) - glow) * (vec3<f32>(1.0) - base);
    let bright = mix(screened, base + glow, wuwa_material.hair_highlight_use_add);
    return select(dark, bright, ramp >= vec3<f32>(0.5));
}

struct WuwaHairHighlight {
    color: vec3<f32>,
    // What SparkleChannel picks from: HairUVMap.a, then how near each band's middle the texel lies
    sparkle_levels: vec4<f32>,
}

// The base color under the three bands; above one it glows where HighlightUseEmission is on
fn wuwa_hair_highlight(
    base: vec3<f32>,
    uv: vec2<f32>,
    mask: vec4<f32>,
    n: vec3<f32>,
    v: vec3<f32>,
    lit: f32,
) -> WuwaHairHighlight {
    let strand = textureSample(matcap_tex, matcap_tex_sampler, uv);
    let ndv = dot(n, v);
    let facing = clamp(ndv, 0.0, 1.0);

    // Where the texel lies along the strand, moved by the camera's pitch against the head
    let head_up = normalize(wuwa_object_to_world() * vec3<f32>(0.0, 1.0, 0.0));
    let pitch = dot(-mvp.camera_forward, head_up);
    let position = wuwa_material.hair_position.xyz;
    let width = max(wuwa_material.hair_width.xyz, vec3<f32>(1e-4));
    let along = vec3<f32>(strand.y) - wuwa_material.hair_flow_min.xyz * pitch +
        (1.0 - facing) * wuwa_material.hair_edge_lift.xyz;
    let above = along >= position;

    let noise = wuwa_material.hair_noise;
    let noise1 = (textureSample(
        region_tex,
        region_tex_sampler,
        vec2<f32>(strand.x * noise.x + noise.y, 0.5),
    ).x * 2.0 - 1.0) * noise.z;
    let noise2_params = wuwa_material.hair_noise2;
    let noise2 = (textureSample(
        region_tex,
        region_tex_sampler,
        vec2<f32>(strand.x * noise2_params.x + noise2_params.y, 0.5),
    ).x * 2.0 - 1.0) * noise2_params.z;
    let use_noise = wuwa_material.hair_use_noise.xyz;
    let pick = select(use_noise, use_noise + wuwa_material.hair_use_noise_offset.xyz, above);
    let jitter = vec3<f32>(noise1) + pick * (noise2 - noise1);
    let from_middle = clamp(abs(along - position) / width, vec3<f32>(0.0), vec3<f32>(1.0));
    let middle = vec3<f32>(1.0) +
        wuwa_material.hair_middle_mute.xyz * (from_middle - vec3<f32>(1.0));
    let jitter_scale = select(
        wuwa_material.hair_noise_down.xyz,
        wuwa_material.hair_noise_up.xyz,
        above,
    );
    let jittered = along + jitter * middle * jitter_scale;

    // The bands narrow as the strand turns sideways: the normal against the view, both flattened
    // onto the camera's horizontal plane
    let flat_n = vec2<f32>(dot(n, mvp.camera_right), dot(n, mvp.camera_forward));
    let flat_v = vec2<f32>(dot(v, mvp.camera_right), dot(v, mvp.camera_forward));
    let h = dot(flat_n / max(length(flat_n), 1e-4), flat_v);
    let spread = clamp(
        wuwa_material.hair_scale.xyz * (2.0 * h - 1.0) + vec3<f32>(1.0 - h),
        min(wuwa_material.hair_scale_area.xyz, vec3<f32>(1.0)),
        vec3<f32>(1.0),
    );
    let half_width = width * spread;
    let u = clamp(
        (jittered - position + half_width) / max(2.0 * half_width, vec3<f32>(1e-4)),
        vec3<f32>(0.0),
        vec3<f32>(1.0),
    );

    let edge = wuwa_hair_ramp(facing, 0.875);
    let weight = mix(vec3<f32>(edge.x), vec3<f32>(edge.y), wuwa_material.hair_rim_hidden.xyz) *
        mix(vec3<f32>(mask.x), vec3<f32>(mask.z), wuwa_material.hair_mask_channel.xyz);
    let ramp0 = wuwa_hair_ramp(u.x, 0.125);
    let ramp1 = wuwa_hair_ramp(u.y, 0.375);
    let ramp2 = wuwa_hair_ramp(u.z, 0.625);

    // The hue shift turns with the view (and, as 2D/3DSwitch falls to 0, along the texture's u)
    // and tints one layer: the base color (channel 0) or a band (1..3), toward the band's middle
    let hue = wuwa_hue_shift(uv, n, v, vec3<f32>(0.0, 1.0, 0.0));
    let channel = i32(round(wuwa_material.hue_shift.w));
    let tent = vec3<f32>(1.0) - 2.0 * abs(u - vec3<f32>(0.5));
    let tinted = wuwa_material.use_hue_shift;
    let one = vec3<f32>(1.0);
    let hue_base = mix(one, hue, select(0.0, tinted, channel == 0));
    let hue0 = mix(one, hue, select(0.0, tinted * tent.x, channel == 1));
    let hue1 = mix(one, hue, select(0.0, tinted * tent.y, channel == 2));
    let hue2 = mix(one, hue, select(0.0, tinted * tent.z, channel == 3));

    let strength = mix(
        wuwa_material.hair_intensity_dark.xyz,
        wuwa_material.hair_intensity.xyz,
        lit,
    );
    var color = base * hue_base;
    color = wuwa_hair_band(color, ramp0, hue0, weight.x, strength.x);
    color = wuwa_hair_band(color, ramp1, hue1, weight.y, strength.y);
    var out: WuwaHairHighlight;
    out.color = wuwa_hair_band(color, ramp2, hue2, weight.z, strength.z);
    out.sparkle_levels = vec4<f32>(strand.a, tent);
    return out;
}

@fragment
fn fs_main(input: GLTFVertexOutput, @builtin(front_facing) front_facing: bool) -> @location(0) vec4<f32> {
    let main = textureSample(main_tex, main_tex_sampler, input.uv0);
    let type_alpha = textureSample(type_mask_tex, type_mask_tex_sampler, input.uv0).x;
    let opacity = type_alpha * wuwa_material.opacity_intensity;
    wuwa_alpha_clip(wuwa_opacity(input, input.uv0, opacity, wuwa_is_fur_card(input.color), front_facing));
    if wuwa_step_depth_only() {
        return vec4<f32>(0.0);
    }
    let mask = wuwa_toon_mask(input.uv0);
    let n = wuwa_shading_normal(
        input.world_normal,
        input.world_tangent,
        input.world_bitangent,
        input.uv0,
    );
    let v = normalize(mvp.camera_pos - input.world_position);
    let l = wuwa_key_light();
    let skin = wuwa_skin_factor(input.color, input.uv0, wuwa_material.use_type_mask >= 0.5);
    let tinted = wuwa_base_color(main, skin);

    // The shadow mask: MainTex.a's lower band
    let solid = wuwa_v2_solid(wuwa_shadow_mask(main.a, 1.0));

    let bias = mask.y * wuwa_material.shadow_offset_adjust;
    let offset = select(
        pow(bias, wuwa_material.shadow_offset_power) * wuwa_material.mask_shadow_offset_strength,
        0.0,
        bias <= 2.98e-8,
    );
    let half_lambert = dot(n, l) * 0.5 + 0.5 + offset;
    let width = wuwa_material.shadow_width;
    let lit = solid * wuwa_smooth01(
        clamp((half_lambert - wuwa_material.shadow_process + width) / max(2.0 * width, 1e-4), 0.0, 1.0),
    );

    let highlighted = wuwa_hair_highlight(tinted, input.uv0, mask, n, v, lit);
    let color = mix(tinted, highlighted.color, wuwa_material.use_hair_highlight);
    let albedo = wuwa_desaturate(
        clamp(color * wuwa_material.shadow_color_bright, vec3<f32>(0.0), vec3<f32>(1.0)),
        wuwa_material.desaturation,
    );

    // MainTex.a's upper band is the emission mask
    let spec_threshold = wuwa_material.decode_spec_threshold;
    let emission_mask = (clamp(main.a, spec_threshold, 1.0) - spec_threshold) /
        max(1.0 - spec_threshold, 1e-4) * wuwa_material.use_main_tex_alpha_emission;
    let sparkle_channel = clamp(i32(round(wuwa_material.sparkle_regions.z)), 0, 3);
    let emission = max(
        wuwa_emission(tinted, emission_mask) +
            max(color - vec3<f32>(1.0), vec3<f32>(0.0)) * wuwa_material.hair_highlight_use_emission +
            wuwa_sparkle(input, highlighted.sparkle_levels[sparkle_channel], 1.0, tinted, v) +
            wuwa_effect_layers(input, n, v),
        vec3<f32>(0.0),
    );

    // The shadow color: the ramp's row RampIndex, held under SolidShadow_RampPosition where the
    // texel is painted dark
    let ramp_lambert = clamp(half_lambert - wuwa_material.shadow_process + 0.5, 0.0, 1.0);
    let ramp_hold = min(ramp_lambert, wuwa_material.solid_shadow_ramp_position);
    let ramp = wuwa_ramp_at(
        mix(ramp_hold, ramp_lambert, solid),
        wuwa_material.ramp_index * 0.2 + 0.1,
    );
    let subsurface = mix(
        wuwa_material.subsurface_color.rgb,
        wuwa_material.skin_subsurface_color.rgb,
        skin,
    );
    let shadow_color = wuwa_desaturate(
        mix(subsurface, ramp, wuwa_material.ramp_int * wuwa_material.use_ramp),
        wuwa_material.desaturation,
    );

    let lit_func = (1.0 + (wuwa_backlit_occlusion(solid, l, v) - 1.0) *
        wuwa_material.solid_shadow_strength) * (lit * 0.5 + 0.5);
    let self_shadow = sample_character_shadow(input.world_position, n, input.position.xy);
    let lit_final = wuwa_lit_from_func(lit_func);
    let rim = wuwa_toon_rim(input.position, input.world_position, n, albedo, self_shadow);
    return vec4<f32>(
        wuwa_toon_combine(
            albedo,
            shadow_color,
            lit_final,
            self_shadow,
            wuwa_ambient_from_func(lit_func),
        ) + emission + rim,
        1.0,
    );
}
