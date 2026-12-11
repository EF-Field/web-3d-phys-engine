// HGRP/CharacterNPR_VFX — the character effect layer: energy sheets, trails and glow parts rigged
// into a character (jsspsi's wings and tail fin, Laevatian's max-potential ring). The
// `characternpr_vfx` ForwardOnly fragment (feature sets blend+disturb+mask+screenUV,
// disturb+fresnel+mask+softBlend, blend, and disturb+mask; every material feature is a Unity
// keyword in the authored material and a uniform toggle here, so one module covers the
// permutations). Drawn on a mesh renderer and on a particle system (core/hgrp_vfx_mesh_vertex.wgsl,
// core/hgrp_vfx_particle_vertex.wgsl):
//
//   streams    TEXCOORD0/1 are float4; uv1 = lerp(T1.xy, T0.zw, InParticle),
//              custom1 = T1 × InParticle
//   uv(layer)  = rotate(uv0·w.x + uv1·w.y + screen·w.w + speed.xy·t + speed.zw·c − ½) + ½,
//                then × ST.xy + ST.zw; c = custom1.x for the main map, custom1.y for the others,
//                plus the noise offset × the layer's UseDisturb — in Unity's v-up UV space
//                (core/unity_uv.wgsl): the mesh UVs are flipped in, each sample flipped back
//   disturb    = noise texture: plain (r·(bi+1) − bi) × (U, V) intensity, or as a normal map
//                ((a·r, g) × 2 − 1) × U intensity
//   base       = tint × lerp(vcol, 1, DisableVertColor) × (I, I, I, A) × main' × mask'
//                (a layer read AsAlpha is (1, 1, 1, .r))
//   blend      = blendTex × sat((base.a + blendTex.a) × bt.a) × bt, added to base;
//                bt = blendTint × lerp(vcol, 1, BlendDisableVertColor)
//   fresnel    = f = pow(sat(V·N + bias), power), fres = lerp(1 − f, f, flip):
//                rgb → lerp(rgb, fresnelColor, fresnelColor.a × fres); α × lerp(1, fres, affect)
//   α          = sat(base.a) × fresnel × nearFade × soft, soft = sat((sceneDepth − depth + bias) / dist)
//   dissolve   = VFX_CHARACTER_DISSOLVE (static subsystem): discard past the cut, edge glow added
//                to the exposure-clamped rgb
//   out        = (rgb × α, α × (1 − BlendMode)) under One / OneMinusSrcAlpha — alpha blend at
//                BlendMode 0, additive at 1
//
// Left out on purpose: the scene fog terms (this stage has no fog), the LOD cross-fade dither,
// the motion-vector target. On a mesh the vertex color is 1: none of the export's effect meshes
// carries authored colors, and the glb's COLOR_0 is the outline's averaged normal, not a color;
// on a particle it is the particle color.
// "Ignore post exposure" divides by the scene exposure that the post pass multiplies back.
// Group-2 bindings come from the permutation's generated fragment (render/material).

struct HGRPVfxVaryings {
    @builtin(position) position: vec4<f32>,
    @location(0) world_position: vec3<f32>,
    @location(1) world_normal: vec3<f32>,
    @location(2) texcoord0: vec4<f32>,
    @location(3) texcoord1: vec4<f32>,
    @location(4) color: vec4<f32>,
    @location(5) world_tangent: vec4<f32>,
}

fn hgrp_vfx_uv(
    uv0: vec2<f32>,
    uv1: vec2<f32>,
    polar: vec2<f32>,
    screen_uv: vec2<f32>,
    weights: vec4<f32>,
    speed: vec4<f32>,
    custom: f32,
    rotate: vec4<f32>,
    st: vec4<f32>,
) -> vec2<f32> {
    let uv = uv0 * weights.x + uv1 * weights.y + polar * weights.z + screen_uv * weights.w
        + speed.xy * time_data.time + speed.zw * custom;
    return hgrp_vfx_rotate(uv, rotate) * st.xy + st.zw;
}

@fragment
fn fs_main(
    input: HGRPVfxVaryings,
    @builtin(front_facing) front_facing: bool,
) -> @location(0) vec4<f32> {
    // The screen-space UV set (weights.w)
    let screen_uv = hgrp_vfx_screen_uv(
        input.position,
        input.world_position,
        hgrp_vfx.local_pivot_space,
        hgrp_vfx.pos_y_as_screen_v,
        hgrp_vfx.screen_uv_use_depth,
    );

    let engine_uv1 = mix(input.texcoord1.xy, input.texcoord0.zw, hgrp_vfx.in_particle);
    let custom1 = input.texcoord1 * hgrp_vfx.in_particle;
    let uv0 = unity_uv(input.texcoord0.xy);
    let uv1 = unity_uv(engine_uv1);
    let polar_c = uv0 - vec2<f32>(0.5);
    let polar = vec2<f32>((atan2(polar_c.x, polar_c.y) + PI) / (2.0 * PI), length(polar_c) * 2.0);

    // The noise field, sampled on its own UV set and read either as a scalar offset or as a
    // normal map's xy (the export packs x in alpha, y in green)
    let disturb_uv = hgrp_vfx_uv(
        uv0, uv1, polar, screen_uv,
        hgrp_vfx.disturb_uv_weights, hgrp_vfx.disturb_uv_speed, custom1.y,
        hgrp_vfx.disturb_uv_rotate, hgrp_vfx.disturb_st,
    );
    let noise = textureSample(disturb_tex1, disturb_tex1_sampler, unity_uv(disturb_uv));
    let signed = noise.r * (hgrp_vfx.bi_disturb + 1.0) - hgrp_vfx.bi_disturb;
    let plain_offset = vec2<f32>(signed * hgrp_vfx.disturb_intensity.x, signed * hgrp_vfx.disturb_intensity.y);
    let normal_offset = (vec2<f32>(noise.a * signed, noise.g) * 2.0 - vec2<f32>(1.0)) * hgrp_vfx.disturb_intensity.x;
    let disturb = mix(plain_offset, normal_offset, hgrp_vfx.disturb_is_normal) * hgrp_vfx.use_disturb;

    let main_uv = hgrp_vfx_uv(
        uv0, uv1, polar, screen_uv,
        hgrp_vfx.main_uv_weights, hgrp_vfx.main_uv_speed, custom1.x,
        hgrp_vfx.main_uv_rotate, hgrp_vfx.main_st,
    ) + disturb * hgrp_vfx.main_use_disturb;
    let mask_uv = hgrp_vfx_uv(
        uv0, uv1, polar, screen_uv,
        hgrp_vfx.mask_uv_weights, hgrp_vfx.mask_uv_speed, custom1.y,
        hgrp_vfx.mask_uv_rotate, hgrp_vfx.mask_st,
    ) + disturb * hgrp_vfx.mask_use_disturb;
    let blend_uv = hgrp_vfx_uv(
        uv0, uv1, polar, screen_uv,
        hgrp_vfx.blend_uv_weights, hgrp_vfx.blend_uv_speed, custom1.y,
        hgrp_vfx.blend_uv_rotate, hgrp_vfx.blend_st,
    ) + disturb * hgrp_vfx.blend_use_disturb;

    let main_sample = textureSample(main_tex, main_tex_sampler, unity_uv(main_uv));
    let mask_sample = textureSample(mask_tex, mask_tex_sampler, unity_uv(mask_uv));
    let blend_sample = textureSample(blend_tex, blend_tex_sampler, unity_uv(blend_uv));

    let tint = hgrp_vfx.tint_color * mix(input.color, vec4<f32>(1.0), hgrp_vfx.disable_vert_color)
        * vec4<f32>(hgrp_vfx.tint_intensity, hgrp_vfx.tint_intensity, hgrp_vfx.tint_intensity, hgrp_vfx.tint_alpha);
    let main_layer = mix(main_sample, vec4<f32>(1.0, 1.0, 1.0, main_sample.r), hgrp_vfx.use_main_as_alpha);
    let mask_read = mix(mask_sample, vec4<f32>(1.0, 1.0, 1.0, mask_sample.r), hgrp_vfx.use_mask_as_alpha);
    let mask_layer = mix(vec4<f32>(1.0), mask_read, hgrp_vfx.use_mask);
    let base = tint * main_layer * mask_layer;

    let blend_tint = hgrp_vfx.blend_tint * mix(input.color, vec4<f32>(1.0), hgrp_vfx.blend_disable_vert_color);
    let blend_coverage = clamp((base.a + blend_sample.a) * blend_tint.a, 0.0, 1.0);
    let blend_layer = blend_sample.rgb * blend_coverage * blend_tint.rgb * hgrp_vfx.use_blend;
    var rgb = base.rgb + blend_layer;

    // Fresnel: the normal (with optional tangent normal map) faces the camera on both sides
    let view_dir = normalize(mvp.camera_pos - input.world_position);
    let shaded_normal = hgrp_vfx_normal(
        normalize(input.world_normal),
        input.world_tangent,
        uv0,
        uv1,
        polar,
        screen_uv,
        custom1.y,
    );
    let facing_normal = normalize(shaded_normal) * select(-1.0, 1.0, front_facing);
    let f = pow(clamp(dot(view_dir, facing_normal) + hgrp_vfx.fresnel_bias, 0.0, 1.0), hgrp_vfx.fresnel_power);
    let fres = mix(1.0 - f, f, hgrp_vfx.fresnel_flip);
    rgb = mix(rgb, hgrp_vfx.fresnel_color.rgb, hgrp_vfx.fresnel_color.a * fres * hgrp_vfx.use_fresnel);
    let fresnel_opacity = mix(1.0, mix(1.0, fres, hgrp_vfx.fresnel_affect_opacity), hgrp_vfx.use_fresnel);

    rgb += hgrp_vfx_emission(uv0);

    let exposure_scale = mix(1.0, 1.0 / max(scene_lighting.env_params.z, 1e-3), hgrp_vfx.ignore_post_exposure);
    rgb = clamp(rgb * exposure_scale, vec3<f32>(0.0), vec3<f32>(1000.0));
    // The character dissolve an entity effect switches on (VFX_CHARACTER_DISSOLVE): discards
    // past its cut, and its edge glow joins after the exposure clamp
    rgb += hgrp_character_dissolve(
        input.texcoord0.xy,
        engine_uv1,
        input.world_position,
        mvp.view_matrix,
        mvp.model_matrix[3].xyz,
    );

    // Opacity: the near-camera fade over view depth, and the soft fade where the sheet meets
    // the opaque scene (the depth prepass, cleared to the far plane where nothing was drawn)
    let view_depth = hgrp_vfx_view_metres(input.world_position);
    let fade = hgrp_vfx.near_fade;
    let near_fade = mix(
        1.0,
        clamp((view_depth - fade.x) / (fade.y - fade.x), 0.0, 1.0)
            * clamp((view_depth - fade.z) / (fade.w - fade.z), 0.0, 1.0),
        hgrp_vfx.use_near_fade,
    );
    let scene_depth_sample = textureLoad(scene_depth, vec2<i32>(input.position.xy), 0);
    let soft = mix(
        1.0,
        clamp((hgrp_vfx_view_depth(scene_depth_sample) - view_depth + hgrp_vfx.soft_bias) / hgrp_vfx.soft_distance, 0.0, 1.0),
        hgrp_vfx.use_soft_blend,
    );
    let alpha = clamp(clamp(base.a, 0.0, 1.0) * fresnel_opacity * near_fade * soft, 0.0, 1.0);

    return hgrp_debug_view(vec4<f32>(rgb * alpha, alpha * (1.0 - hgrp_vfx.blend_mode)), input.texcoord0.xy);
}
