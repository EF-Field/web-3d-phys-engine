// HGRP/Effect/VFXAdvance — the effect shader of the entity render VFX overlays: a sheet drawn
// over a character's own mesh, its pose and its transform. The `vfxadvance`
// ForwardOnly pass, for the keyword sets the entity effects use: none,
// _USE_BLEND _USE_CUT_OFF, _USE_BLEND _USE_FRESNEL, _USE_MASK, and
// _USE_CUT_OFF _USE_DISSOLVE _USE_POLARUV _USE_SCREENUV. Each keyword is a static subsystem
// (render/material/subsystems.ts); its float toggles beside the keywords are uniform fields
// (HGRPVfxAdvanceParams).
//
// HGRP/Effect/VFXCaptureMesh (the afterimage ghosts) is this shader under a subset of its
// properties: its ForwardOnly pass (_USE_FRESNEL, _USE_DISSOLVE, _USE_MASK
// _USE_SCREENUV) computes the same color, rim, dissolve and output. Its screen UV subtracts
// _OverrideLocalPos.y, which VFXAdvance's does not: it has its own screen UV fragment
// (lighting/hgrp/vfxcapturemesh_screen_uv.wgsl).
//
//   streams   TEXCOORD0/1 are float4. uv0 = T0.xy; uv1 = lerp(T1.xy, T0.zw, InParticle);
//             custom1 = T1 × InParticle
//   uv(layer) = rotate(uv0·w.x + uv1·w.y + polar·w.z + screen·w.w + speed.xy·t + speed.zw·c − ½) + ½,
//               × ST.xy + ST.zw; c = custom1.x for the main map, custom1.y for the others; in
//               Unity's v-up UV space (core/unity_uv.wgsl): the UV sets are flipped in, a layer's
//               UV flipped back for its sample
//   color     col = TintColor × lerp(vcolor, 1, DisableVertColor) × (I, I, I, TintAlpha)
//                   × lerp(main, (1, 1, 1, main.x), UseMainTexAsAlpha) [× mask]
//             [rgb += blend × sat((col.a + blend.a)·bt.a)·bt, bt = BlendTint × vcolor']
//             [rgb → lerp(rgb, FresnelColor, FresnelColor.a·fres); α → sat(α)·lerp(1, fres, affect)]
//   cut-off   d = CutOffPosY − dot(world·Space + object·(1 − Space), dir);
//             α × ((1 − aff) + step(0, d)·sat(1 − max(0, d − Width) / Transition)·aff)
//   dissolve  x = noise − ((Schedule + d·CutOffAffectDissolve + custom1.z)·2.02 − 1.01);
//             α × sat(x·sharp); edge e = sat((EmissiveEdge − x)·sharp):
//             rgb → lerp(rgb, DissolveEmissiveColor·e·TintIntensity, e)
//   out       α = sat(α × nearFade); rgb = clamp(rgb ÷ exposure (IgnorePostExposure), 0, 1000);
//             premultiplied (rgb·α, α·(1 − BlendMode)) — alpha blend at 0, additive at 1
//
// Left out: the interior, disturb, flowmap, second / third mask and blend, bright, edge-color,
// height-gradient, vertex offset and sludge features (no entity effect switches them on), the
// motion-vector and responsive targets, the LOD cross-fade dither. Engine globals read as their
// neutral values: the effect clock is the frame time, _GlobalMipBias 0, _VFXParams1 (the scene
// grade) identity, _LocalPivortSpace 0 (VFXAdvance declares no such property).

struct HGRPVfxAdvanceVaryings {
    // Invariant: the overlay is tested _ZTest LessEqual against its host's depth, written by
    // the same geometry and pose from another module, so the two must be bit-identical
    @builtin(position) @invariant position: vec4<f32>,
    @location(0) world_position: vec3<f32>,
    // Normalized per vertex and not again per fragment, as the fresnel reads it
    @location(1) world_normal: vec3<f32>,
    @location(2) texcoord0: vec4<f32>,
    @location(3) texcoord1: vec4<f32>,
    @location(4) color: vec4<f32>,
    // The skinned position before the model matrix: the object space _CutOffSpace 0 clips in
    @location(5) object_position: vec3<f32>,
}

// The effect reads TEXCOORD0/1 as float4; a mesh feeds a float2 UV, which the input
// assembler widens to (u, v, 0, 1). The vertex color is white: the overlay draws on the host
// character's mesh, whose COLOR_0 carries the character shaders' own data, not a tint.
@vertex
fn vs_main(input: GLTFVertexInput) -> HGRPVfxAdvanceVaryings {
    let base = hgrp_vertex_output(input);
    let morphed = gltf_morph_position(input.vertex_index, input.position);
    let skin = gltf_skin_matrix(input.joints_0, input.weights_0);
    var out: HGRPVfxAdvanceVaryings;
    out.position = base.position;
    out.world_position = base.world_position;
    out.world_normal = base.world_normal;
    out.texcoord0 = vec4<f32>(input.texcoord_0, 0.0, 1.0);
    out.texcoord1 = vec4<f32>(input.texcoord_1, 0.0, 1.0);
    out.color = vec4<f32>(1.0);
    out.object_position = (skin * vec4<f32>(morphed, 1.0)).xyz;
    return out;
}

// The UV sets a layer combines (its uv weights x / y / z / w), and the custom data.
struct HGRPVfxAdvanceUvSets {
    uv0: vec2<f32>,
    uv1: vec2<f32>,
    polar: vec2<f32>,
    screen: vec2<f32>,
    custom1: vec4<f32>,
}

fn hgrp_vfxadvance_uv(
    sets: HGRPVfxAdvanceUvSets,
    weights: vec4<f32>,
    speed: vec4<f32>,
    rotate: vec4<f32>,
    st: vec4<f32>,
    custom: f32,
) -> vec2<f32> {
    let uv = sets.uv0 * weights.x + sets.uv1 * weights.y + sets.polar * weights.z
        + sets.screen * weights.w + speed.xy * time_data.time + speed.zw * custom;
    return unity_uv(hgrp_vfx_rotate(uv, rotate) * st.xy + st.zw);
}

@fragment
fn fs_main(input: HGRPVfxAdvanceVaryings, @builtin(front_facing) front_facing: bool) -> @location(0) vec4<f32> {
    let p = hgrp_vfxadvance;
    var sets: HGRPVfxAdvanceUvSets;
    sets.uv0 = unity_uv(input.texcoord0.xy);
    sets.uv1 = unity_uv(mix(input.texcoord1.xy, input.texcoord0.zw, p.in_particle));
    sets.polar = hgrp_vfxbase_polar_uv(sets.uv0);
    sets.screen = hgrp_vfxbase_screen_uv(input.position, input.world_position);
    sets.custom1 = input.texcoord1 * p.in_particle;

    let main_uv = hgrp_vfxadvance_uv(sets, p.main_uv_weights, p.main_uv_speed, p.main_uv_rotate, p.main_st, sets.custom1.x);
    let main_sample = textureSample(main_tex, main_tex_sampler, main_uv);
    let vertex_color = mix(input.color, vec4<f32>(1.0), p.disable_vert_color);
    let tint = p.tint_color * vertex_color
        * vec4<f32>(p.tint_intensity, p.tint_intensity, p.tint_intensity, p.tint_alpha);
    var col = tint * mix(main_sample, vec4<f32>(1.0, 1.0, 1.0, main_sample.x), p.use_main_as_alpha)
        * hgrp_vfxadvance_mask(sets);
    col = vec4<f32>(hgrp_vfxadvance_blend(sets, col, input.color), col.a);

    // The fresnel reads the normal facing the viewer: flipped on a back face
    let normal = select(-input.world_normal, input.world_normal, front_facing);
    col = hgrp_vfxbase_fresnel(col, normalize(mvp.camera_pos - input.world_position), normal);

    let cut_off = hgrp_vfxadvance_cut_off(input.world_position, input.object_position);
    let dissolve = hgrp_vfxadvance_dissolve(sets, cut_off.y);
    let edge = dissolve.y;
    let rgb_edged = mix(col.rgb, p.dissolve_emissive_color.rgb * edge * p.tint_intensity, vec3<f32>(edge));

    let view_depth = hgrp_vfx_view_metres(input.world_position);
    let fade = p.near_fade;
    let near_fade = select(
        1.0,
        clamp((view_depth - fade.x) / (fade.y - fade.x), 0.0, 1.0)
            * clamp((view_depth - fade.z) / (fade.w - fade.z), 0.0, 1.0),
        p.use_near_fade != 0.0,
    );
    let alpha = clamp(col.a * cut_off.x * dissolve.x * near_fade, 0.0, 1.0);

    let exposure_scale = mix(1.0, 1.0 / max(scene_lighting.env_params.z, 1e-3), p.ignore_post_exposure);
    let rgb = clamp(rgb_edged * exposure_scale, vec3<f32>(0.0), vec3<f32>(1000.0));
    return hgrp_debug_view(vec4<f32>(rgb * alpha, alpha * (1.0 - p.blend_mode)), input.texcoord0.xy);
}
