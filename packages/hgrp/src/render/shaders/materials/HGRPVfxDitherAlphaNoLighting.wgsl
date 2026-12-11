// HGRP/Effect/VFXDitherAlphaNoLighting — VFXDitherAlpha's dithered cut under an unlit color pass.
// The authored shader splits it over two passes: DepthOnly discards by the dither of the coverage
// and writes depth, then ForwardOnly (ZTest Equal, no blending) writes the tinted color scaled by
// the coverage; here one opaque fragment does both. Covers DepthOnly with _USE_DISTURB,
// _USE_MASK and _USE_DISSOLVE, and ForwardOnly with _USE_DISTURB, _USE_DISSOLVE and _USE_MAIN2.
// It shares VFXDitherAlpha's uniform block and its disturb, mask, dissolve and second-map hooks.
//
//   streams   as VFXDitherAlpha: uvA = TEXCOORD0.xy; with _InParticle uvB = TEXCOORD0.zw and
//             custom1 = TEXCOORD1, else uvB = TEXCOORD1.xy and custom1 = 0
//   coverage  sat(Tint.a × vcol.a × TintColorAlpha × (main.a or main.r) × (mask.a or mask.r)
//             × dissolve × near fade); the mask ("Use Mask", which the shader labels
//             alpha-only) scrolls with custom1.y and takes the disturb offset × _MaskTexUseDisturb;
//             the dissolve as VFXDitherAlpha's
//   cut       pow(coverage, DitherAlphaExp) against the dither, as VFXDitherAlpha
//   color     Tint.rgb × vcol.rgb × TintColorIntensity × (main.rgb, or 1 when the alpha comes
//             from red), × or + the second main map, toward the dissolve edge, ÷ exposure when
//             ignoring it, clamped to 0..1000, × coverage
//
// The ForwardOnly pass has no _USE_MASK form: the mask enters the color pass through the coverage
// it shares with DepthOnly. Engine globals read as their neutral values: the per-draw
// unity_Float4x5 parameters 0, unity_LODFade 0, _GlobalMipBias 0.

// The push the vertex entries add (core/hgrp_offset_lit_effect_mesh_vertex.wgsl), its map and
// mask sampled on uv0 or uv1 (_OffsetUVSet) and scrolled by custom1.y
fn hgrp_lit_effect_vertex_offset(normal_dir: vec3<f32>, rest_position: vec3<f32>, texcoord0: vec4<f32>, texcoord1: vec4<f32>) -> vec3<f32> {
    let p = hgrp_vfxditheralpha;
    let uv = mix(texcoord0.xy, mix(texcoord1.xy, texcoord0.zw, p.in_particle), p.offset_uv_set);
    let custom1_y = texcoord1.y * p.in_particle;
    return hgrp_vfxditheralpha_vertex_offset(
        normal_dir,
        uv,
        custom1_y,
        hgrp_vfxditheralpha_vertex_offset_mask(uv, custom1_y),
    );
}

@fragment
fn fs_main(input: HGRPLitEffectVaryings) -> @location(0) vec4<f32> {
    let p = hgrp_vfxditheralpha;
    // Unity's v-up UV space (core/unity_uv.wgsl): flipped in here, back at each sample
    let uv0 = unity_uv(input.texcoord0.xy);
    let sets = HGRPVfxUvSets(
        uv0,
        unity_uv(mix(input.texcoord1.xy, input.texcoord0.zw, p.in_particle)),
        hgrp_vfxbase_polar_uv(uv0),
    );
    let custom1 = input.texcoord1 * p.in_particle;
    let vcol = mix(input.color, vec4<f32>(1.0), p.disable_vert_color);

    let disturb = hgrp_vfxditheralpha_disturb(sets, custom1.y);
    let main_uv = hgrp_vfx_layer_uv(
        sets,
        p.main_uv_weights,
        p.main_uv_speed,
        custom1.x,
        p.main_uv_rotate,
        p.main_st,
    );
    let main = hgrp_vfx_as_alpha(
        textureSample(main_tex, main_tex_sampler, unity_uv(main_uv + disturb * p.main_use_disturb)),
        p.main_as_alpha,
    );
    let mask = hgrp_vfxditheralpha_mask(sets, custom1.y, disturb);
    let dissolve = hgrp_vfxditheralpha_dissolve(sets, custom1, disturb);

    let view_depth = hgrp_vfx_view_metres(input.world_position);
    let coverage = clamp(
        p.tint_color.a * vcol.a * p.tint_alpha * main.a * mask * dissolve.x *
            hgrp_vfx_near_fade(view_depth, p.near_fade, p.use_near_fade),
        0.0,
        1.0,
    );
    if (!hgrp_vfx_dither_keep(pow(coverage, p.dither_exp), input.position.xy, p.dither_tiling, p.dither_mode, p.dither_edge)) {
        discard;
    }

    let tinted = hgrp_vfxditheralpha_main2(
        p.tint_color.rgb * vcol.rgb * p.tint_intensity * main.rgb,
        sets,
        custom1.y,
        disturb,
    );
    let edge = p.dissolve_emissive_color.rgb * dissolve.y * p.tint_intensity;
    let rgb = clamp(
        mix(tinted, edge, dissolve.y) * post_exposure_scale(p.ignore_post_exposure),
        vec3<f32>(0.0),
        vec3<f32>(1000.0),
    );
    return hgrp_debug_view(vec4<f32>(rgb * coverage, 1.0), input.texcoord0.xy);
}
