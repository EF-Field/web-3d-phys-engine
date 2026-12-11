// HGRP/Effect/VFXDitherAlpha — an opaque surface cut by a screen-space dither of its alpha. The
// authored shader splits it over two passes: DepthOnly discards by the dither and writes depth,
// then the HGBuffer pass (ZTest Equal) writes the surface where depth survived; here one opaque
// fragment does both and shades the GBuffer surface through the Default Lit model
// (lighting/default_lit.wgsl). Covers DepthOnly with _USE_DISTURB, _USE_MASK, _USE_DISSOLVE and
// _USE_FRESNEL, and HGBuffer with _NORMAL_MAP, _USE_DISTURB, _USE_DISSOLVE, _USE_MAIN2 and
// _USE_FRESNEL.
//
//   streams   uvA = TEXCOORD0.xy; with _InParticle uvB = TEXCOORD0.zw and custom1 = TEXCOORD1,
//             else uvB = TEXCOORD1.xy and custom1 = 0
//   layer uv  rotate(uvA·w.x + uvB·w.y + speed.xy·t + speed.zw·custom) × ST; the main map
//             scrolls with custom1.x, every other map with custom1.y
//   alpha     pow(sat(Tint.a × vcol.a × TintColorAlpha × (main.a or main.r) × (mask.a or
//             mask.r) × dissolve × near fade), DitherAlphaExp); kept where alpha >
//             IGN(pixel × DitherTilling + frame offset) (mode 1: 0.2·alpha·noise > DitherAlphaEdge)
//   dissolve  x = noise.r − ((ScheduleOffset + custom1.z)·2.02 − 1.01): the coverage takes
//             sat(x·EdgeSharp), the color goes to EmissiveColor × edge × TintColorIntensity by
//             edge = sat((EmissiveEdge − x)·EdgeSharp)
//   color     Tint.rgb × vcol.rgb × TintColorIntensity × (main.rgb, or 1 when the alpha comes
//             from red), × or + the second main map, toward the fresnel rim (which also
//             scales the coverage by _FresnelAffectOpacity), toward the dissolve edge, ÷ exposure when
//             ignoring it, clamped to 0..1000; lit as the albedo with
//             _UseLighting, else emitted — the GBuffer still carries _Metallic / _Roughness,
//             so an emissive material keeps a faint dielectric reflection
//   normal    the vertex normal or the normal map, negated on back faces
//
// Engine globals read as their neutral values: the per-draw unity_Float4x5 parameters 0 (no
// instance color fade, no clock override), unity_LODFade 0, _GlobalMipBias 0.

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
fn fs_main(input: HGRPLitEffectVaryings, @builtin(front_facing) front_facing: bool) -> @location(0) vec4<f32> {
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
    let base_normal = hgrp_vfxditheralpha_normal(input.world_normal, input.world_tangent, sets, custom1.y);
    let normal = hgrp_vfxditheralpha_seq_normal(normalize(base_normal), input.world_tangent, sets.a);
    let mask = hgrp_vfxditheralpha_mask(sets, custom1.y, disturb);
    let dissolve = hgrp_vfxditheralpha_dissolve(sets, custom1, disturb);

    let facing_normal = normalize(select(-normal, normal, front_facing));
    let view = normalize(mvp.camera_pos - input.world_position);
    let view_depth = hgrp_vfx_view_metres(input.world_position);
    let rimmed = hgrp_vfxbase_fresnel(
        vec4<f32>(
            hgrp_vfxditheralpha_main2(
                p.tint_color.rgb * vcol.rgb * p.tint_intensity * main.rgb,
                sets,
                custom1.y,
                disturb,
            ),
            clamp(p.tint_color.a * vcol.a * p.tint_alpha * main.a, 0.0, 1.0),
        ),
        view,
        facing_normal,
    );
    let coverage = rimmed.a * mask * dissolve.x *
        hgrp_vfx_near_fade(view_depth, p.near_fade, p.use_near_fade);
    let alpha = pow(clamp(coverage, 0.0, 1.0), p.dither_exp);
    if (!hgrp_vfx_dither_keep(alpha, input.position.xy, p.dither_tiling, p.dither_mode, p.dither_edge)) {
        discard;
    }

    let edge = p.dissolve_emissive_color.rgb * dissolve.y * p.tint_intensity;
    let rgb = clamp(
        mix(rimmed.rgb, edge, dissolve.y) * post_exposure_scale(p.ignore_post_exposure),
        vec3<f32>(0.0),
        vec3<f32>(1000.0),
    );
    let surface = DefaultLitSurface(
        rgb * p.use_lighting,
        p.metallic,
        p.roughness,
        1.0,
        facing_normal,
    );
    let color = default_lit(surface, view, input.world_position)
        + hgrp_vfxditheralpha_subsurface(rgb, facing_normal, view) * p.use_lighting
        + rgb * (1.0 - p.use_lighting);
    return hgrp_debug_view(vec4<f32>(color, 1.0), input.texcoord0.xy);
}
