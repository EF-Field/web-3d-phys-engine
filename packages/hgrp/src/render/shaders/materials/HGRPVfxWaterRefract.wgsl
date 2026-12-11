// HGRP/Effect/VFXWaterRefract — refractive water surface sharing HGRPVfxWaterParams
// (hgrp_vfxwater): supports _VAT_SOFTBODY, _NORMAL_MAP, _USE_MASK, _USE_DISSOLVE,
// _USE_DISTURB, _USE_VERTOFFSET, _USE_SOFTBLEND, _SUBSURFACE, and Snell refraction of
// scene_color_copy in the distortion phase.

fn hgrp_lit_effect_vertex_offset(
    normal_dir: vec3<f32>,
    rest_position: vec3<f32>,
    texcoord0: vec4<f32>,
    texcoord1: vec4<f32>,
) -> vec3<f32> {
    let p = hgrp_vfxwater;
    let vat = hgrp_houdini_vat(
        texcoord1.xy,
        rest_position,
        vec3<f32>(p.vat_bound_min_x, p.vat_bound_min_y, p.vat_bound_min_z),
        vec3<f32>(p.vat_bound_max_x, p.vat_bound_max_y, p.vat_bound_max_z),
        p.vat_frame_count,
        p.vat_display_frame,
        p.vat_texture_format,
    );
    let vat_ws = select((mvp.model_matrix * vec4<f32>(vat, 0.0)).xyz, vec3<f32>(0.0), p.in_particle > 0.5);
    return vat_ws + hgrp_vfxwater_vertex_offset(normal_dir, texcoord0, texcoord1);
}

fn hgrp_vfxwaterrefract_lighting(
    albedo: vec3<f32>,
    normal: vec3<f32>,
    view: vec3<f32>,
    alpha: f32,
) -> vec3<f32> {
    let p = hgrp_vfxwater;
    let diffuse = albedo * (1.0 - p.metallic);
    let f0 = vec3<f32>(0.08 * p.specular * (1.0 - p.metallic)) + albedo * p.metallic;

    let irradiance = env_irradiance(normal) * diffuse;
    let mean = vec3<f32>((irradiance.r + irradiance.g + irradiance.b) / 3.0);
    let indirect = mean + (irradiance - mean) * p.indirect_saturation;

    let l = key_light_dir();
    let h_sum = l + view;
    let h = select(normal, normalize(h_sum), dot(h_sum, h_sum) > 1e-8);
    let ndotl = clamp(dot(l, normal), 0.0, 1.0);
    let ndotv = clamp(dot(normal, view), 0.0, 1.0);
    let ndoth = clamp(dot(normal, h), 0.0, 1.0);
    let vdoth = clamp(dot(view, h), 0.0, 1.0);
    let fresnel = f0 + (vec3<f32>(1.0) - f0) * pow(1.0 - vdoth, 5.0);
    let lobe = clamp(
        min(fresnel * ggx_d_vis(ndotl, ndotv, ndoth, p.roughness), vec3<f32>(2048.0)),
        vec3<f32>(0.0),
        vec3<f32>(1000.0),
    );
    let specular = clamp(lobe / max(alpha, 0.01), vec3<f32>(0.0), vec3<f32>(1000.0)) *
        p.dir_specular_strength;
    let direct = (specular + diffuse) * (ndotl * scene_lighting.light_color.rgb);
    return indirect + direct;
}

@fragment
fn fs_main(input: HGRPLitEffectVaryings, @builtin(front_facing) front_facing: bool) -> @location(0) vec4<f32> {
    let p = hgrp_vfxwater;
    let uv0 = unity_uv(input.texcoord0.xy);
    let polar_c = uv0 - vec2<f32>(0.5);
    let sets = HGRPVfxUvSets(
        uv0,
        unity_uv(mix(input.texcoord1.xy, input.texcoord0.zw, p.in_particle)),
        vec2<f32>((atan2(polar_c.x, polar_c.y) + PI) / (2.0 * PI), length(polar_c) * 2.0),
    );
    let custom1 = input.texcoord1 * p.in_particle;

    let origin = mvp.model_matrix[3].xyz;
    let random = p.water_random_uv * fract(origin.x + origin.y + origin.z);
    var main_uv = hgrp_vfx_layer_uv(
        sets,
        p.main_uv_weights,
        p.main_uv_speed,
        custom1.x,
        p.main_uv_rotate,
        p.main_st,
    );
    main_uv.y = main_uv.y * (1.0 + min(random, 0.5));
    let disturb = hgrp_vfxwater_disturb(sets, custom1.y);
    let main = hgrp_vfx_as_alpha(
        textureSample(main_tex, main_tex_sampler, unity_uv(main_uv + vec2<f32>(random) + disturb * p.main_use_disturb)),
        p.main_as_alpha,
    );
    let vcol = mix(input.color, vec4<f32>(1.0), p.disable_vert_color);
    let tinted = p.tint_color * vcol *
        vec4<f32>(p.tint_intensity, p.tint_intensity, p.tint_intensity, p.tint_alpha) * main;

    let view = normalize(mvp.camera_pos - input.world_position);
    let view_depth = hgrp_vfx_view_metres(input.world_position);
    let mapped_normal = normalize(hgrp_vfxwaterrefract_normal(input.world_normal, input.world_tangent, sets, custom1.y, disturb));
    let normal = select(-mapped_normal, mapped_normal, front_facing);
    let fresnel = pow(max(abs(dot(normal, view)), 1e-6), max(p.fresnel_strength, 1e-4));
    let mask = hgrp_vfxwaterrefract_mask(sets, custom1.y, disturb);
    let dissolve = hgrp_vfxwaterrefract_dissolve(sets, custom1, disturb);
    let soft = hgrp_vfxwaterrefract_soft_blend(input.position, view_depth);
    let alpha = clamp(
        tinted.a * mask * dissolve * soft *
            hgrp_vfx_near_fade(view_depth, p.near_fade, p.use_near_fade) *
            mix(1.0, input.color.a, p.use_vertex_color_as_opacity) *
            mix(1.0, fresnel, p.use_fresnel_as_opacity),
        0.0,
        1.0,
    );

    let exposed = (tinted.rgb + max(tinted.rgb - vec3<f32>(p.exp_threshold), vec3<f32>(0.0)) * p.exp_intensity)
        * post_exposure_scale(p.ignore_post_exposure);
    let rgb = clamp(exposed, vec3<f32>(0.0), vec3<f32>(1000.0));
    var color = hgrp_vfxwaterrefract_lighting(rgb * p.use_lighting, normal, view, alpha) +
        rgb * (1.0 - p.use_lighting);
    color += hgrp_vfxwaterrefract_subsurface(rgb, normal, view) * p.use_lighting;

    // Scene refraction: Snell refracted ray projected to screen UV.
    let screen_uv = input.position.xy / vec2<f32>(textureDimensions(scene_color_copy));
    let refracted = refract(-view, normal, p.ior);
    let refracted_vs = (mvp.view_matrix * vec4<f32>(refracted, 0.0)).xy;
    let refract_uv = clamp(
        screen_uv + vec2<f32>(refracted_vs.x, -refracted_vs.y) * (alpha * p.refract_thickness),
        vec2<f32>(0.0),
        vec2<f32>(1.0),
    );
    let scene_refract = textureSampleLevel(scene_color_copy, scene_color_sampler, refract_uv, 0.0).rgb
        * p.refract_tint.rgb * p.refract_brightness;
    let refract_mix = p.use_refract * p.refraction_contribution;
    color = mix(color, scene_refract, refract_mix);

    var out_rgb = color * alpha;
    let luma = dot(out_rgb, vec3<f32>(0.212673, 0.715152, 0.072175));
    let graded = (vec3<f32>(luma) + (out_rgb - vec3<f32>(luma)) * p.vfx_params1.w) * p.vfx_params1.rgb;
    out_rgb = mix(out_rgb, graded, p.is_scene_effect);
    return hgrp_debug_view(vec4<f32>(out_rgb, alpha), input.texcoord0.xy);
}
