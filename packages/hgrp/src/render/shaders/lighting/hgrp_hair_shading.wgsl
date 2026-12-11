// The CharacterNPR_Hair shading, shared by the hair material (materials/HGRPHair.wgsl) and the
// under-brow draw of the strands the brow shows through (passes/hgrp_hair_under_brow.wgsl):
// shade blend under the NPR lighting multiplier through the diffuse hair normal, and the hair shader's Kajiya-Kay (1989) specular in a shifted multi-lobe form after
// Scheuermann 2004 (hgrp-shading-model.md §3): three lobes
// around a strand tangent shifted along the specular normal — the primary band colored by the
// spec ramp, a secondary band in _AnisotropyColor2 where the primary is weak, and a third lobe
// that gates the darkening and desaturation of the strand lines. Every lobe fades with the
// horizontal n.v in object space. The surface map's G is the specular scalar (Pelica's
// _Specular is 0 and its map lights only the bangs cards — the single band of the reference look), its R
// selects the strand direction (0 = the object-space up projected onto the strand plane,
// 1 = the mesh bitangent) and its A scales the secondary lobe. The weather
// (lighting/hgrp_weather.wgsl) beads the strands, darkens them and raises their highlight, and
// snows on them.

// A Kajiya-Kay lobe: the sine of the angle between a strand tangent and the half vector,
// raised to the lobe exponent, with a 1e-4 floor under the power so pow never sees 0.
fn hgrp_kajiya(tdoth: f32, exponent: f32) -> f32 {
    return pow(max(sqrt(max(1.0 - tdoth * tdoth, 0.0)), 1e-4), exponent);
}

// Lobe exponent from a range parameter: int(200 (1 - range)), truncated to an integer.
fn hgrp_kajiya_exponent(range: f32) -> f32 {
    return f32(i32(200.0 * max(1.0 - range, 0.0)));
}

// `raw` is the interpolated frame before hgrp_face_frame faced it, `input` the faced one
fn hgrp_shade_hair(
    raw: GLTFVertexOutput,
    input: GLTFVertexOutput,
    front_facing: bool,
) -> vec4<f32> {
    let dissolve_edge = hgrp_character_dissolve(
        input.uv0,
        input.uv1,
        input.world_position,
        mvp.view_matrix,
        hgrp_object_origin(),
    );
    // _NORMALMAP alone: one _BumpMap normal for both. With _SPECULAR_NORMALMAP both come from
    // _SplitNormalMap (lighting/hgrp/hair_split_normal.wgsl).
    let mapped = hgrp_shading_normal(
        input.world_normal,
        input.world_tangent,
        input.world_bitangent,
        input.uv0,
    );
    let n_dry = hgrp_hair_diffuse_normal(
        input.world_normal,
        input.world_tangent,
        input.world_bitangent,
        input.uv0,
        mapped,
    );
    let n_spec = hgrp_hair_spec_normal(
        input.world_normal,
        input.world_tangent,
        input.world_bitangent,
        input.uv0,
        mapped,
    );
    let view_dir = normalize(mvp.camera_pos - input.world_position);
    var surface = hgrp_metallic_gloss(input.uv0);
    let character_shadow =
        sample_character_shadow(input.world_position, n_dry, input.position.xy);
    surface.b = surface.b * character_shadow;
    // The hair shader's diffuse fraction is 0.96 whatever the surface map's R holds — its
    // metallic is fixed at zero for hair and R selects the
    // strand direction below — so the core sees no metallic here.
    let wet = hgrp_weather_hair(
        input,
        raw,
        n_dry,
        view_dir,
        -(mvp.view_matrix * vec4<f32>(input.world_position, 1.0)).z,
    );
    // The snow lays its normal over the diffuse one (no roughness or metal of its own)
    let snow = hgrp_snow_hair(n_dry, input.rest_position, input.rest_normal, front_facing);
    let n = snow.normal;
    let fresnel = hgrp_stylized_fresnel(input.uv0, input.uv1, normalize(input.world_normal), n, view_dir);
    var inputs = hgrp_shade_inputs(input.uv0, hgrp_base_sample(input.uv0), n, view_dir, 0.0, fresnel);
    inputs.albedo = hgrp_snow_albedo(inputs.albedo * wet.shade, snow);
    inputs.shadow_color = hgrp_snow_shadow_color(inputs.shadow_color * wet.shade, snow);
    let core = hgrp_shade_lit(inputs, n, hgrp_ambient_tint(n), vec4<f32>(0.0, surface.gba));

    // Strand frame: the object-space up tilted by _AnisotropyDirX, projected onto the plane of
    // the specular normal — or the mesh bitangent where the surface map's R says so.
    let to_world = hgrp_object_to_world();
    let to_object = transpose(to_world);
    let strand_up = normalize(to_world * vec3<f32>(hgrp_material.aniso_dir_x, 1.0, 0.0));
    let tangent = normalize(input.world_tangent);
    let handedness = hgrp_tangent_handedness(
        normalize(input.world_normal),
        tangent,
        input.world_bitangent,
    );
    let strand = cross(n_spec, mix(cross(n_spec, strand_up), tangent, surface.r)) *
        mix(1.0, handedness, surface.r);

    // Stylized half vector: the object-space view direction lifted to the light's height,
    // doubled and added to the light, then to the view vector.
    let light = key_light_dir();
    let view_object = to_object * view_dir;
    let lifted = to_world * vec3<f32>(view_object.x, light.y, view_object.z);
    let h = normalize(normalize(light + 2.0 * lifted) + view_dir);

    // Horizontal object-space n.v fade of every lobe: full facing the camera, gone edge-on.
    let n_spec_object = to_object * n_spec;
    let fade = pow(
        clamp(dot(normalize(n_spec_object.xz), normalize(view_object.xz)), 0.0, 1.0),
        hgrp_material.aniso_edge_fade,
    );

    let spec_scalar = surface.g;
    // The stroke map shifts both bands per strand (hgrp-shading-model §3.1); 0 without it
    let stroke = hgrp_hair_stroke(input.uv0);
    let t1 = normalize(strand + n_spec * (2.0 * hgrp_material.aniso_value - 1.0 + stroke));
    let t1_dot_h = dot(t1, h);
    let lobe1 = clamp(hgrp_kajiya(t1_dot_h, 200.0) * spec_scalar, 0.0, 1.0);
    // The spec ramp reads the lobe itself along u and the squared fade along v, on the half
    // facing the light only; the fade multiplies once more after the lookup.
    let band = lobe1 * hgrp_spec_ramp_color(lobe1, select(0.0, fade * fade, t1_dot_h > 0.0)) *
        fade;
    let band_max = max(band.r, max(band.g, band.b));

    let t2 = normalize(strand + n_spec * (2.0 * hgrp_material.aniso_value2 - 1.0 + stroke));
    let lobe2 = hgrp_kajiya(dot(t2, h), hgrp_kajiya_exponent(hgrp_material.aniso_range2)) * fade;
    // F0 = 0.04 x the specular scalar: the folded metallic leaves no albedo in it
    let f0 = vec3<f32>(0.04 * spec_scalar);
    let spec_light = core.light * hgrp_shade_spec(core.w2);
    let spec = (band * f0 * (hgrp_material.aniso_intensity * 5.0) +
        mix(lobe2 * hgrp_material.aniso_color2.rgb * surface.a, vec3<f32>(0.0), band_max)) *
        spec_light * wet.specular;

    // Strand lines: the third lobe gates a darkening of the line pattern where the primary
    // band is weak, scaled by the specular scalar, then the darkened color desaturates toward
    // _LineSaturation.
    let pattern = hgrp_hair_line_pattern(input.uv0);
    let line_term = mix(1.0 - hgrp_material.line_intensity, 1.0, pattern);
    let t3 = normalize(strand + n_spec * (2.0 * hgrp_material.line_value - 1.0));
    let lobe3 = clamp(
        hgrp_kajiya(dot(t3, h), hgrp_kajiya_exponent(hgrp_material.line_range)),
        0.0,
        1.0,
    );
    let line_dark = mix(1.0, mix(1.0, mix(line_term, 1.0, band_max), lobe3), spec_scalar);
    let shaded = core.lit * line_dark;
    let diffuse = mix(
        vec3<f32>(hgrp_luma(shaded)),
        shaded,
        mix(hgrp_material.line_saturation, 1.0, line_dark),
    );

    let color = hgrp_punctual_lights(
        hgrp_bright_saturation(
            hgrp_wet_bead_color(diffuse, spec, spec_light, hgrp_half_vector(view_dir), wet),
        ) + hgrp_emission(input.uv0) + fresnel.emission +
            hgrp_vfx_special(input.uv0, input.uv1, normalize(input.world_normal), n, view_dir) +
            dissolve_edge,
        HGRPPunctualInputs(
            input.world_position,
            n,
            n_dry,
            normalize(input.world_normal),
            view_dir,
            clamp(dot(n, view_dir), 0.0, 1.0),
            core.col,
            core.albedo_d,
            core.shadow_d,
            f0,
            hgrp_ggx_alpha(1.0 - surface.a),
            1.0 - surface.a,
            0.0,
            hgrp_no_clear_coat(n),
            hgrp_no_anisotropy(n, 0.0),
            character_shadow,
            hgrp_no_sdf_rim(),
        ),
    );
    return hgrp_debug_term_view(
        vec4<f32>(color, core.alpha),
        HGRPDebugTerms(character_shadow, surface.b, diffuse, spec, vec3<f32>(0.0)),
    );
}
