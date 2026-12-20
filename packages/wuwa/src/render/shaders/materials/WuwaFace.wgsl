// MSM_ToonFace with UseSDFShadow: the lit term is the face SDF (MaskTex, its x and w averaged)
// against the key light's angle to the head's forward axis, in the head joint's posed frame, so
// the shadow line turns with the head and not with the normals. The map is authored for a light on
// one side and mirrored in u for the other. Read from the faces' own 3.8 base passes (M_Char_Com:
// MI_R2T1LinnaeaMd10011Face_53A7A04D; M_CharV2_Com: MI_R2T1LucyMd10011Face_F8ED4428).

// What the base's kind of face (M_Char_Com or M_CharV2_Com) reads off its maps
struct WuwaFaceSurface {
    skin: f32,
    // How far the ramp replaces the shadow color, and by half the lit albedo of skin
    ramp_weight: f32,
    ramp_row: f32,
    shadow_width: f32,
    // 1 in the open, below it where MainTex's alpha paints shade that no light lifts
    occlusion: f32,
    // How much of the sparkle the region takes
    sparkle_share: f32,
}

fn wuwa_face_surface(input: GLTFVertexOutput, main_alpha: f32) -> WuwaFaceSurface {
    let type_mask = textureSampleLevel(type_mask_tex, type_mask_tex_sampler, input.uv0, 0.0);
    let region_id = textureSampleLevel(region_tex, region_tex_sampler, input.uv0, 0.0).x;
    let com_skin = wuwa_skin_factor(input.color, input.uv0, wuwa_material.use_type_mask >= 0.5);
    var out: WuwaFaceSurface;
    if wuwa_material.face_v2 < 0.5 {
        out.skin = com_skin;
        out.ramp_weight = type_mask.y;
        out.ramp_row = mix(wuwa_material.ramp_position, 0.1, com_skin);
        out.shadow_width = wuwa_material.shadow_width;
        out.occlusion = 1.0;
        out.sparkle_share = 1.0;
        return out;
    }
    let region = select(
        wuwa_region_of_mask(type_mask.w),
        wuwa_region_of(region_id, type_mask.w),
        wuwa_material.use_region_id >= 0.5,
    );
    let a4 = wuwa_material.region4_a;
    let b4 = wuwa_material.region4_b;
    out.skin = wuwa_in_regions(f32(region), wuwa_material.region_skin_fresnel.xy);
    // The ramp's row and weight are the region's with UseRampIDMask, the material's without it
    let ramp_by_region = wuwa_material.use_ramp_id_mask >= 0.5;
    out.ramp_weight = select(
        wuwa_material.ramp_int,
        wuwa_region_value(wuwa_material.region_ramp_int, b4.w, region),
        ramp_by_region,
    );
    out.ramp_row = 0.1 + 0.2 * select(
        wuwa_material.ramp_index,
        wuwa_region_value(wuwa_material.region_ramp_id, b4.z, region),
        ramp_by_region,
    );
    out.shadow_width = wuwa_material.shadow_width * mix(
        1.0,
        wuwa_region_value(wuwa_material.region_shadow_width, a4.z, region),
        wuwa_material.v2_flags.z,
    );
    let threshold = max(wuwa_material.decode_shadow_threshold, 1e-4);
    let open = clamp(main_alpha / threshold, 0.0, 1.0);
    let process = wuwa_material.solid_shadow_process;
    out.occlusion = min(open, process) / max(process, 1e-3);
    out.sparkle_share = wuwa_in_regions(f32(region), wuwa_material.sparkle_regions.xy);
    return out;
}

@fragment
fn fs_main(input: GLTFVertexOutput) -> @location(0) vec4<f32> {
    // The face clips nothing
    if wuwa_step_depth_only() {
        return vec4<f32>(0.0);
    }
    let main = textureSample(main_tex, main_tex_sampler, input.uv0);
    let face = wuwa_face_surface(input, main.a);
    let n = normalize(input.world_normal);
    let l = key_light_dir();
    let head = wuwa_head_light(l);

    let sdf = wuwa_face_sdf(input.uv0, head);
    var lit = wuwa_face_sdf_lit(sdf, head, face.shadow_width);
    if wuwa_material.use_sdf_shadow < 0.5 {
        lit = wuwa_lit_from_terms(wuwa_toon_terms(n, l, 1.0));
    }
    let v = normalize(mvp.camera_pos - input.world_position);
    let lit_func = (0.5 + 0.5 * lit * face.occlusion) * mix(
        1.0,
        wuwa_backlit_occlusion(face.occlusion, l, v),
        wuwa_material.solid_shadow_strength,
    );
    lit = wuwa_lit_from_func(lit_func);
    // The face under the bangs' shadow (the FS pass's stamp) is shaded wholly in shadow
    if WUWA_FACE_SHADOWED {
        lit = 0.0;
    }

    // The ramp's u runs with the light as the lit term does: its end lit from the front
    let facing = 0.5 + 0.5 * head.y;
    let gradient = select(pow(max(sdf.z, 0.0), 1.5), 0.0, sdf.z <= 3e-8);
    let open_u = clamp(0.5 * (facing + gradient) + 0.5 - wuwa_material.shadow_process, 0.0, 1.0);
    let ramp_u = mix(
        min(open_u, wuwa_material.solid_shadow_ramp_position),
        open_u,
        face.occlusion,
    );
    let ramp = wuwa_ramp_at(ramp_u, face.ramp_row);
    let weight = face.ramp_weight * wuwa_material.use_ramp;

    let base = wuwa_base_color(main, face.skin);
    let albedo = wuwa_desaturate(
        mix(base, ramp, 0.5 * weight * face.skin),
        wuwa_material.desaturation,
    );
    let subsurface = mix(
        wuwa_material.subsurface_color.rgb,
        wuwa_material.skin_subsurface_color.rgb,
        face.skin,
    );
    let shadow_color = wuwa_desaturate(mix(subsurface, ramp, weight), wuwa_material.desaturation);

    let self_shadow = sample_character_shadow(input.world_position, n, input.position.xy);
    let rim = wuwa_toon_rim(input.position, input.world_position, n, albedo, self_shadow);
    // MainTex's alpha above DecodeSpecThreshold (UseMainTexA) is what glows on a face: the glitter
    // painted about the eyes, the stars and marks
    let spec_threshold = wuwa_material.decode_spec_threshold;
    let glow = clamp(
        (main.a * wuwa_material.opacity_intensity - spec_threshold) / max(1.0 - spec_threshold, 1e-4),
        0.0,
        1.0,
    ) * wuwa_material.use_main_tex_alpha_emission;
    let emission = max(wuwa_emission(base, glow), vec3<f32>(0.0));
    let sparkle = max(wuwa_sparkle(input, 1.0, face.sparkle_share, base, v), vec3<f32>(0.0));
    return vec4<f32>(wuwa_toon_combine(
        albedo,
        shadow_color,
        lit,
        self_shadow,
        wuwa_ambient_from_func(lit_func),
    ) + rim + emission + sparkle, 1.0);
}
