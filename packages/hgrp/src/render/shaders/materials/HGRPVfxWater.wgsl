// HGRP/Effect/VFXWater — a premultiplied transparent surface (Blend One OneMinusSrcAlpha) lit
// by the shader's own forward model. Covers the ForwardLit pass with no keyword and with
// _USE_DISTURB _USE_VERTOFFSET.
//
//   streams   uvA = TEXCOORD0.xy; with _InParticle uvB = TEXCOORD0.zw and custom1 = TEXCOORD1,
//             else uvB = TEXCOORD1.xy and custom1 = 0
//   main uv   hgrp_vfx_layer_uv on custom1.x; with _WaterRandomUV r = fract(origin.x + y + z)
//             stretches v by 1 + min(r, 0.5) and shifts both by r; plus the disturb offset
//   color     Tint × vcol (unless _DisableVertColor) × (I, I, I, TintColorAlpha) × main (or
//             white with alpha main.r); rgb ÷ exposure when ignoring it, clamped to 0..1000;
//             lit as the albedo with _UseLighting, else emitted
//   alpha     sat(color.a × near fade × (raw vertex alpha with _UseVertexColorAsOpacity) ×
//             (|N·V|^FresnelStrength with _UseFresnelAsOpacity)), N the unflipped normal
//   light     SH irradiance × diffuse, its saturation set by _IndirectSaturation around the
//             channel mean (no specular IBL); the key light's GGX (dielectric F0 0.08 ×
//             _Specular) ÷ max(alpha, 0.01) × _DirSpecularStrength — specular survives the
//             premultiply — plus Lambert, × NdotL × light color; output rgb × alpha, alpha
//
// Left out: the key light's disk bend and specular scale (_DirectionalLightCustomData2), its
// cascade shadow and ramp, the multiple-scattering LUT term, local lights, fog, the matcap
// (_EnableMatcap, 0 on both presets), the scene-effect grading (_IsSceneEffect with
// _VFXParams1, neutral) and the keywords no preset enables (_USE_MASK, _SUBSURFACE,
// _NORMAL_MAP, _USE_DISSOLVE, VFX_WATER_REFRACT, _USE_SOFTBLEND, sequence frames, VAT).
// unity_LODFade and the per-draw unity_Float4x5 parameters read as their neutral values. On a
// particle draw the model matrix is the identity, so the random UV's origin is the world's.

fn hgrp_vfxwater_lighting(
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
    let h = normalize(l + view);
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

// The push the vertex entries add (core/hgrp_offset_lit_effect_mesh_vertex.wgsl)
fn hgrp_lit_effect_vertex_offset(normal_dir: vec3<f32>, rest_position: vec3<f32>, texcoord0: vec4<f32>, texcoord1: vec4<f32>) -> vec3<f32> {
    return hgrp_vfxwater_vertex_offset(normal_dir, texcoord0, texcoord1);
}

@fragment
fn fs_main(input: HGRPLitEffectVaryings, @builtin(front_facing) front_facing: bool) -> @location(0) vec4<f32> {
    let p = hgrp_vfxwater;
    // Unity's v-up UV space (core/unity_uv.wgsl): flipped in here, back at each sample
    let uv0 = unity_uv(input.texcoord0.xy);
    let sets = HGRPVfxUvSets(
        uv0,
        unity_uv(mix(input.texcoord1.xy, input.texcoord0.zw, p.in_particle)),
        vec2<f32>(0.0),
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
        textureSample(main_tex, main_tex_sampler, unity_uv(main_uv + vec2<f32>(random) + disturb)),
        p.main_as_alpha,
    );
    let vcol = mix(input.color, vec4<f32>(1.0), p.disable_vert_color);
    let tinted = p.tint_color * vcol *
        vec4<f32>(p.tint_intensity, p.tint_intensity, p.tint_intensity, p.tint_alpha) * main;

    let view = normalize(mvp.camera_pos - input.world_position);
    let view_depth = hgrp_vfx_view_metres(input.world_position);
    let fresnel = pow(abs(dot(input.world_normal, view)), p.fresnel_strength);
    let alpha = clamp(
        tinted.a * hgrp_vfx_near_fade(view_depth, p.near_fade, p.use_near_fade) *
            mix(1.0, input.color.a, p.use_vertex_color_as_opacity) *
            mix(1.0, fresnel, p.use_fresnel_as_opacity),
        0.0,
        1.0,
    );

    let rgb = clamp(
        tinted.rgb * post_exposure_scale(p.ignore_post_exposure),
        vec3<f32>(0.0),
        vec3<f32>(1000.0),
    );
    let normal = select(-input.world_normal, input.world_normal, front_facing);
    let color = hgrp_vfxwater_lighting(rgb * p.use_lighting, normal, view, alpha) +
        rgb * (1.0 - p.use_lighting);
    return hgrp_debug_view(vec4<f32>(color * alpha, alpha), input.texcoord0.xy);
}
