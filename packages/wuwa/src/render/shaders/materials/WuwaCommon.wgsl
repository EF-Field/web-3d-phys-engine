// MSM_ToonCommon and MSM_ToonHair (M_Char_Com / M_CharV2_Com): cloth, body and hair. The base
// color takes the PBR block on cloth and body (UsePBR: specular, EnvBRDF, matcap), the toon
// specular (always on hair, behind UseToonSpecular elsewhere) and the mask's shadow-color switch;
// the lit term is the biased half-Lambert smoothstepped about ShadowProcess; the character's own
// shadow dims the result; the shadow color comes from the ramp.

@fragment
fn fs_main(input: GLTFVertexOutput, @builtin(front_facing) front_facing: bool) -> @location(0) vec4<f32> {
    let relief = wuwa_material.relief_vertex_mask *
        select(0.0, 1.0, input.color.a >= 0.4 && input.color.a <= 0.6);
    let standing = textureSampleLevel(type_mask_tex, type_mask_tex_sampler, input.uv0, 0.0).x;
    let uv = wuwa_relief_uv(input, relief, select(0.0, 1.0, standing <= 0.9));
    let main = textureSample(main_tex, main_tex_sampler, uv);
    let mask = wuwa_toon_mask(uv);
    wuwa_alpha_clip(wuwa_opacity(input, uv, main.a, wuwa_is_fur_card(input.color), front_facing));
    if wuwa_step_depth_only() {
        return vec4<f32>(0.0);
    }

    let n = wuwa_shading_normal(
        input.world_normal,
        input.world_tangent,
        input.world_bitangent,
        uv,
    );
    let view_dir = normalize(mvp.camera_pos - input.world_position);
    let l = wuwa_key_light();
    let skin = wuwa_skin_factor(input.color, uv, wuwa_material.use_type_mask >= 0.5);

    // Hair keeps its shadow mask in the toon mask whatever UseMainTexA says (PS_HAIR)
    let shadow_mask = select(wuwa_shadow_mask(main.a, mask.y), mask.y, WUWA_HAIR);
    var terms = wuwa_toon_terms(n, l, shadow_mask);
    if !WUWA_HAIR {
        terms = wuwa_view_terminator(terms, n, l, view_dir);
    }
    let type_mask = textureSample(type_mask_tex, type_mask_tex_sampler, uv);
    let stocking = select(wuwa_stocking_band(type_mask.x), 0.0, WUWA_HAIR);
    terms.width = clamp(mix(terms.width, WUWA_STOCKING_SHADOW_WIDTH, stocking), 0.0, 1.0);
    let albedo_tinted = wuwa_base_color(main, skin);
    var base = albedo_tinted;
    var metal_emission = vec3<f32>(0.0);
    if !WUWA_HAIR {
        let normal_x = (textureSample(normal_tex, normal_tex_sampler, uv).x * 2.0 - 1.0) *
            wuwa_material.normal_strength * wuwa_material.use_normal_map;
        let covered = select(
            albedo_tinted,
            wuwa_stocking_color(
                albedo_tinted,
                n,
                view_dir,
                l,
                input.world_tangent,
                normal_x,
                type_mask.z,
            ),
            stocking >= 0.5,
        );
        let pbr = wuwa_com_pbr(
            covered,
            n,
            view_dir,
            l,
            input.world_position,
            uv,
            // A stocking takes no PBR block, as skin takes none
            max(skin, stocking),
            type_mask.x,
            wuwa_lit_edge(terms),
        );
        base = pbr.color;
        metal_emission = pbr.emission;
    }
    if WUWA_HAIR || wuwa_material.use_toon_specular >= 0.5 {
        base = base + vec3<f32>(wuwa_toon_specular(n, view_dir, mask.x));
    }
    base = base * mix(wuwa_material.shadow_color_dark, wuwa_material.shadow_color_bright, mask.z);
    base = wuwa_desaturate(base, wuwa_material.desaturation);

    let ramp_u = wuwa_ramp_u(terms);
    let ramp_weight = wuwa_ramp_weight(uv);
    let shadow_color = wuwa_shadow_color(ramp_u, skin, ramp_weight);
    let albedo = wuwa_lit_albedo(base, ramp_u, skin, ramp_weight * wuwa_lit_ramp_coverage(skin));
    let self_shadow = sample_character_shadow(input.world_position, n, input.position.xy);
    let lit = wuwa_lit_from_terms(terms);

    // The emission mask is MainTex's alpha where UseMainTexA is on, the mask's w elsewhere
    // MainTex's alpha decodes above DecodeSpecThreshold only: below it the alpha is the texture's
    // other data, so an opaque texture does not glow
    let alpha_emission = clamp(
        (main.a * wuwa_material.opacity_intensity - wuwa_material.decode_spec_threshold) /
            max(1.0 - wuwa_material.decode_spec_threshold, 1e-4),
        0.0,
        1.0,
    );
    let com_emission_mask =
        select(mask.w, alpha_emission, wuwa_material.use_main_tex_alpha_emission >= 0.5);
    let emission_mask = select(com_emission_mask, 1.0, wuwa_material.special >= 0.5);
    let emission = max(
        wuwa_emission(albedo_tinted, emission_mask) + metal_emission +
            wuwa_effect_layers(input, n, view_dir) +
            wuwa_starry_sky(input, albedo, n, view_dir, type_mask.z),
        vec3<f32>(0.0),
    );

    let rim = wuwa_toon_rim(input.position, input.world_position, n, albedo, self_shadow);
    // M_Char_Com has no regions: the fifth stands for all of it. Hair has no translucent cloth
    let transmission = wuwa_cloth_transmission(
        main.a * wuwa_material.opacity_intensity,
        5.0,
        normalize(input.world_normal),
        l,
        view_dir,
    );
    let shaded = wuwa_toon_combine_through(
        albedo,
        shadow_color,
        lit,
        self_shadow,
        wuwa_ambient_occlusion(terms),
        transmission,
    );
    if wuwa_material.through == WUWA_THROUGH_TRANSLUCENT {
        // Drawn forward in UE: the deferred pass adds no rim
        if WUWA_THROUGH_STEP == WUWA_STEP_TINT {
            return vec4<f32>(1.0);
        }
        let own_opacity = clamp(main.a * wuwa_material.opacity_intensity, 0.0, 1.0);
        let range = wuwa_material.cloth_light_regions.zw;
        let opacity = select(
            own_opacity,
            wuwa_smooth_range(range.x, range.y, own_opacity),
            wuwa_material.use_translucent >= 0.5,
        );
        return vec4<f32>((shaded + emission) * opacity, opacity);
    }
    return vec4<f32>(shaded + emission + rim, 1.0);
}
