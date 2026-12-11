// HGRP/Effect/VFXBaseV2 — the general effect shader: weapon trails, skill sheets, scene
// effects, on mesh renderers and on particles alike. The `vfxbasev2`
// ForwardOnly pass (a base form, and one
// to six sampled layers). Its keywords are static subsystems here (render/material/subsystems.ts):
// each enabled hook samples its texture, a disabled one is a generated stub; its float toggles
// are uniform fields (HGRPVfxBaseParams).
//
//   streams   TEXCOORD0/1 are float4. uv0 = T0.xy; uv1 = lerp(T1.xy, T0.zw, InParticle);
//             custom1 = T1 × InParticle (the particle custom-data stream). On a particle the
//             renderer vertex streams fill T0/T1 (render/material/particle.ts), on a mesh uv0/uv1
//   vertex    world position + vertex offset + the pull toward the camera by
//             min(max(0, distance − 1), VertCameraOffset) + 0.001
//   UV space  every UV formula below runs in Unity's v-up UV space, as the material's _ST offsets,
//             V scroll speeds and rotations are authored in it; the engine's v-down UVs are
//             flipped in (unity_uv) and the result flipped back where it is sampled
//   uv(layer) = rotate(uv0·w.x + uv1·w.y + polar·w.z + screen·w.w + speed.xy·t + speed.zw·c − ½) + ½,
//               × ST.xy + ST.zw; c = custom1.x for the main map, custom1.y for a sampled layer;
//             polar = ((atan2(q.x, q.y) + π) / 2π, |q|·2), q = uv0 − ½; screen: the pixel as
//             −1..1 (or the view offset to the object origin), × the origin's depth
//   layers    each texel (read AsAlpha: (1, 1, 1, r)) is added into the accumulators of the roles
//             it feeds, by weight — disturb1, disturb2, weight, mask, blend, dissolve — starting
//             from 1 − Use<role> (blend and dissolve from 0); a one-role layer stores instead
//   disturb   from disturb1 after layer 0 (and plus disturb2 after layer 1): s = x·(bi+1) − bi,
//             as a normal map ((w·s, y)·2 − 1)·U1, else (s·U1, s·V1); × custom1.w with
//             UseParticleDisturb; then × lerp(1, weight.x, WeightTexIntensity·w·DisturbUseWeight)
//             after layers 1 and 2. Layer n > 0 and the main map sample at uv + d·UseDisturb
//   color     tint = TintColor × vertex color, rgb × Intensity, a × Alpha;
//             col = tint × main' × mask; rgb += blend × sat((col.a + blend.a)·BlendTint.a)·BlendTint
//   dissolve  x = dissolve.x − lerp(−1, (schedule + custom1.z)·2.02 − 1.01, lerp(1, weight.x, WTI·use));
//             α × sat(x·sharp); edge e = sat((EmissiveEdge − x)·sharp) blends in the edge color
//   fresnel   f = pow(sat(V·N + bias), power), fres = lerp(1 − f, f, flip):
//             rgb → lerp(rgb, FresnelColor, FresnelColor.a·fres); α → sat(α)·lerp(1, fres, affect)
//   edge      e = EdgeColor.a·sat(EdgeDistance / max(sceneDepth − depth, 0.001) − Offset):
//             additive col + (EdgeColor.rgb, TintAlpha)·e, multiply col × (EdgeColor.rgb, e)
//   out       rgb += max(rgb − ExpThreshold, 0)·ExpIntensity, then ÷ exposure (IgnorePostExposure);
//             α = sat(α × soft × nearFade), soft = sat((sceneDepth − depth + SoftBias) / SoftDistance);
//             premultiplied (rgb·α, α·(1 − BlendMode)) — alpha blend at
//             BlendMode 0, additive at 1; at 2 (multiply, DstColor / Zero) rgb = 1 − α + rgb·α
//
// Left out: fog and lighting (_USE_FOG / _USE_LIGHTING), the trail / VAT / water /
// ink-wash / breathing variants, the motion-vector and responsive targets, the LOD cross-fade
// dither, the scene-effect grading (_IsSceneEffect) and _PaintOnVFX's per-object opacity.
// Engine globals the export does not carry are read as their neutral values: the effect clock
// is the frame time, _GlobalMipBias 0, _DisableAnimateVert 0.

struct HGRPVfxBaseVaryings {
    @builtin(position) position: vec4<f32>,
    @location(0) world_position: vec3<f32>,
    // Normalized per vertex and not again per fragment, as the fresnel reads it
    @location(1) world_normal: vec3<f32>,
    @location(2) texcoord0: vec4<f32>,
    @location(3) texcoord1: vec4<f32>,
    @location(4) color: vec4<f32>,
}

// The vertex stage both entry points share (core/hgrp_vfxbase_mesh_vertex.wgsl,
// core/hgrp_vfxbase_particle_vertex.wgsl): the vertex offset and the pull toward the camera
// by _VertCameraOffset, both measured from the unmoved vertex and added in world space, then
// the projection. `normal_dir` is the object normal through the model's 3x3 (the offset's
// normal mode reads it unnormalized).
fn hgrp_vfxbase_vertex(
    world_position: vec3<f32>,
    world_normal: vec3<f32>,
    normal_dir: vec3<f32>,
    texcoord0: vec4<f32>,
    texcoord1: vec4<f32>,
    color: vec4<f32>,
) -> HGRPVfxBaseVaryings {
    let p = hgrp_vfxbase;
    let uv1 = mix(texcoord1.xy, texcoord0.zw, p.in_particle);
    let custom1_y = texcoord1.y * p.in_particle;
    let offset_uv = mix(texcoord0.xy, uv1, p.offset_uv_set);
    let offset = hgrp_vfxbase_vertex_offset(
        normal_dir,
        offset_uv,
        custom1_y,
        hgrp_vfxbase_vertex_offset_mask(offset_uv, custom1_y),
        mix(1.0, color.a, p.offset_vertex_alpha_weight),
    );

    let to_camera = mvp.camera_pos - world_position;
    let distance = length(to_camera);
    let units = hgrp_vfx_units_per_metre();
    let camera_offset = to_camera / distance
        * (min(max(0.0, distance - units), p.vert_camera_offset * units) + 0.001 * units);
    let placed = world_position + offset + camera_offset;

    var out: HGRPVfxBaseVaryings;
    out.position = mvp.projection_matrix * mvp.view_matrix * vec4<f32>(placed, 1.0);
    out.world_position = placed;
    out.world_normal = world_normal;
    out.texcoord0 = texcoord0;
    out.texcoord1 = texcoord1;
    out.color = color;
    return out;
}

// The UV sets a layer combines (its uv weights x / y / z / w), and the custom data.
struct HGRPVfxBaseUvSets {
    uv0: vec2<f32>,
    uv1: vec2<f32>,
    polar: vec2<f32>,
    screen: vec2<f32>,
    custom1: vec4<f32>,
}

fn hgrp_vfxbase_uv(
    sets: HGRPVfxBaseUvSets,
    weights: vec4<f32>,
    speed: vec4<f32>,
    rotate: vec4<f32>,
    st: vec4<f32>,
    custom: f32,
) -> vec2<f32> {
    let uv = sets.uv0 * weights.x + sets.uv1 * weights.y + sets.polar * weights.z
        + sets.screen * weights.w + speed.xy * time_data.time + speed.zw * custom;
    return hgrp_vfx_rotate(uv, rotate) * st.xy + st.zw;
}

// The role accumulators the sampled layers feed.
struct HGRPVfxBaseRoles {
    disturb1: vec4<f32>,
    disturb2: vec4<f32>,
    weight: vec4<f32>,
    mask: vec4<f32>,
    blend: vec4<f32>,
    dissolve: vec4<f32>,
}

fn hgrp_vfxbase_texel(sampled: vec4<f32>, as_alpha: f32) -> vec4<f32> {
    return hgrp_vfx_as_alpha(sampled, as_alpha);
}

fn hgrp_vfxbase_feed_role(acc: vec4<f32>, texel: vec4<f32>, weight: f32, assign: f32) -> vec4<f32> {
    return acc * (1.0 - assign * weight) + texel * weight;
}

fn hgrp_vfxbase_feed(
    roles: ptr<function, HGRPVfxBaseRoles>,
    texel: vec4<f32>,
    weights: vec4<f32>,
    weights_blend: vec2<f32>,
    assign: f32,
) {
    (*roles).disturb1 = hgrp_vfxbase_feed_role((*roles).disturb1, texel, weights.x, assign);
    (*roles).disturb2 = hgrp_vfxbase_feed_role((*roles).disturb2, texel, weights.y, assign);
    (*roles).weight = hgrp_vfxbase_feed_role((*roles).weight, texel, weights.z, assign);
    (*roles).mask = hgrp_vfxbase_feed_role((*roles).mask, texel, weights.w, assign);
    (*roles).blend = hgrp_vfxbase_feed_role((*roles).blend, texel, weights_blend.x, assign);
    (*roles).dissolve = hgrp_vfxbase_feed_role((*roles).dissolve, texel, weights_blend.y, assign);
}

// The UV offset a disturb accumulator gives: a scalar noise, or a normal map's (a, g).
fn hgrp_vfxbase_disturb(acc: vec4<f32>, is_normal: f32, intensity: vec2<f32>, scale: f32) -> vec2<f32> {
    let bi = hgrp_vfxbase.bi_disturb;
    let s = acc.x * (bi + 1.0) - bi;
    let normal_offset = (vec2<f32>(acc.w * s, acc.y) * 2.0 - vec2<f32>(1.0)) * intensity.x;
    let plain_offset = vec2<f32>(s * intensity.x, s * intensity.y);
    return select(plain_offset, normal_offset, is_normal != 0.0) * scale;
}

// How far the weight role lets the disturb through, after a layer that feeds the weight.
fn hgrp_vfxbase_disturb_weight(gate: f32, weight: vec4<f32>) -> f32 {
    let f = hgrp_vfxbase.weight_tex_intensity * gate * hgrp_vfxbase.disturb_use_weight;
    return (1.0 - f) + weight.x * f;
}

@fragment
fn fs_main(input: HGRPVfxBaseVaryings) -> @location(0) vec4<f32> {
    let p = hgrp_vfxbase;
    let custom1 = input.texcoord1 * p.in_particle;
    var sets: HGRPVfxBaseUvSets;
    sets.uv0 = unity_uv(input.texcoord0.xy);
    sets.uv1 = unity_uv(mix(input.texcoord1.xy, input.texcoord0.zw, p.in_particle));
    sets.polar = hgrp_vfxbase_polar_uv(sets.uv0);
    sets.screen = hgrp_vfxbase_screen_uv(input.position, input.world_position);
    sets.custom1 = custom1;

    var roles = HGRPVfxBaseRoles(
        vec4<f32>(1.0 - p.use_disturb),
        vec4<f32>(1.0 - p.use_disturb * p.use_disturb2),
        vec4<f32>(1.0 - p.use_weight_tex),
        vec4<f32>(1.0 - p.use_mask),
        vec4<f32>(0.0),
        vec4<f32>(0.0),
    );
    let particle_scale = select(1.0, custom1.w, p.use_particle_disturb != 0.0);

    // Layer 0 is read undisturbed: its disturb role is the offset's source
    let uv_s0 = hgrp_vfxbase_uv(sets, p.sample_tex0_uv_weights, p.sample_tex0_uv_speed, p.sample_tex0_uv_rotate, p.sample_tex0_st, custom1.y);
    let t0 = hgrp_vfxbase_texel(hgrp_vfxbase_sample_tex0(unity_uv(uv_s0), p.sample_tex0_mip_bias), p.sample_tex0_as_alpha);
    hgrp_vfxbase_feed(&roles, t0, p.sample_tex0_roles, p.sample_tex0_roles_blend, p.sample_tex0_assign);
    var disturb = select(
        vec2<f32>(0.0),
        hgrp_vfxbase_disturb(roles.disturb1, p.disturb_tex1_normal, p.disturb_intensity.xy, particle_scale),
        p.disturb_gates.x != 0.0,
    );

    let uv_s1 = hgrp_vfxbase_uv(sets, p.sample_tex1_uv_weights, p.sample_tex1_uv_speed, p.sample_tex1_uv_rotate, p.sample_tex1_st, custom1.y);
    let t1 = hgrp_vfxbase_texel(hgrp_vfxbase_sample_tex1(unity_uv(uv_s1 + disturb * p.sample_tex1_use_disturb), p.sample_tex1_mip_bias), p.sample_tex1_as_alpha);
    hgrp_vfxbase_feed(&roles, t1, p.sample_tex1_roles, p.sample_tex1_roles_blend, p.sample_tex1_assign);
    disturb += select(
        vec2<f32>(0.0),
        hgrp_vfxbase_disturb(roles.disturb2, p.disturb_tex2_normal, p.disturb_intensity.zw, particle_scale),
        p.disturb_gates.y != 0.0,
    );
    disturb *= hgrp_vfxbase_disturb_weight(p.disturb_gates.z, roles.weight);

    let uv_s2 = hgrp_vfxbase_uv(sets, p.sample_tex2_uv_weights, p.sample_tex2_uv_speed, p.sample_tex2_uv_rotate, p.sample_tex2_st, custom1.y);
    let t2 = hgrp_vfxbase_texel(hgrp_vfxbase_sample_tex2(unity_uv(uv_s2 + disturb * p.sample_tex2_use_disturb), p.sample_tex2_mip_bias), p.sample_tex2_as_alpha);
    hgrp_vfxbase_feed(&roles, t2, p.sample_tex2_roles, p.sample_tex2_roles_blend, p.sample_tex2_assign);
    disturb *= hgrp_vfxbase_disturb_weight(p.disturb_gates.w, roles.weight);

    let uv_s3 = hgrp_vfxbase_uv(sets, p.sample_tex3_uv_weights, p.sample_tex3_uv_speed, p.sample_tex3_uv_rotate, p.sample_tex3_st, custom1.y);
    let t3 = hgrp_vfxbase_texel(hgrp_vfxbase_sample_tex3(unity_uv(uv_s3 + disturb * p.sample_tex3_use_disturb), p.sample_tex3_mip_bias), p.sample_tex3_as_alpha);
    hgrp_vfxbase_feed(&roles, t3, p.sample_tex3_roles, p.sample_tex3_roles_blend, p.sample_tex3_assign);

    let uv_s4 = hgrp_vfxbase_uv(sets, p.sample_tex4_uv_weights, p.sample_tex4_uv_speed, p.sample_tex4_uv_rotate, p.sample_tex4_st, custom1.y);
    let t4 = hgrp_vfxbase_texel(hgrp_vfxbase_sample_tex4(unity_uv(uv_s4 + disturb * p.sample_tex4_use_disturb), p.sample_tex4_mip_bias), p.sample_tex4_as_alpha);
    hgrp_vfxbase_feed(&roles, t4, p.sample_tex4_roles, p.sample_tex4_roles_blend, p.sample_tex4_assign);

    let uv_s5 = hgrp_vfxbase_uv(sets, p.sample_tex5_uv_weights, p.sample_tex5_uv_speed, p.sample_tex5_uv_rotate, p.sample_tex5_st, custom1.y);
    let t5 = hgrp_vfxbase_texel(hgrp_vfxbase_sample_tex5(unity_uv(uv_s5 + disturb * p.sample_tex5_use_disturb), p.sample_tex5_mip_bias), p.sample_tex5_as_alpha);
    hgrp_vfxbase_feed(&roles, t5, p.sample_tex5_roles, p.sample_tex5_roles_blend, p.sample_tex5_assign);

    let bright_distort = hgrp_vfxbase_bright_distort(input.world_position, sets.uv0);
    let main_uv = hgrp_vfxbase_uv(sets, p.main_uv_weights, p.main_uv_speed, p.main_uv_rotate, p.main_st, custom1.x);
    let main_sample = textureSampleBias(main_tex, main_tex_sampler, unity_uv(main_uv + disturb * p.main_use_disturb + bright_distort), trunc(p.main_mip_bias));

    let vertex_color = mix(input.color, vec4<f32>(1.0), p.disable_vert_color);
    let tint_color = p.tint_color * vertex_color;
    let tint = vec4<f32>(tint_color.rgb * p.tint_intensity, tint_color.a * p.tint_alpha);
    let base = tint * hgrp_vfxbase_texel(main_sample, p.use_main_as_alpha) * roles.mask;
    var rgb = base.rgb
        + roles.blend.rgb * clamp((base.a + roles.blend.a) * p.blend_tint.a, 0.0, 1.0) * p.blend_tint.rgb;
    var alpha = base.a;

    if p.use_dissolve != 0.0 {
        let dissolve_weight = p.weight_tex_intensity * p.dissolve_use_weight;
        let x = roles.dissolve.x - mix(
            -1.0,
            (p.dissolve_schedule_offset + custom1.z) * 2.02 - 1.01,
            (1.0 - dissolve_weight) + roles.weight.x * dissolve_weight,
        );
        alpha *= clamp(x * p.dissolve_edge_sharp, 0.0, 1.0);
        let edge = clamp((p.dissolve_emissive_edge - x) * p.dissolve_edge_sharp, 0.0, 1.0);
        rgb = mix(rgb, p.dissolve_emissive_color.rgb * edge * p.tint_intensity, vec3<f32>(edge));
    }

    let rimmed = hgrp_vfxbase_fresnel(
        vec4<f32>(rgb, alpha),
        normalize(mvp.camera_pos - input.world_position),
        input.world_normal,
    );
    let view_depth = hgrp_vfx_view_metres(input.world_position);
    let edged = hgrp_vfxbase_edge_color(rimmed, input.position, view_depth);
    let brightened = hgrp_vfxbase_bright_color(edged, input.world_position, sets.uv0, input.color.a);
    rgb = hgrp_vfxbase_lighting(brightened.rgb, input.world_normal, input.world_position);
    alpha = brightened.a;

    let exposure_scale = post_exposure_scale(p.ignore_post_exposure);
    rgb = clamp(
        (rgb + max(rgb - vec3<f32>(p.exp_threshold), vec3<f32>(0.0)) * p.exp_intensity) * exposure_scale,
        vec3<f32>(0.0),
        vec3<f32>(1000.0),
    );

    let near_fade = hgrp_vfx_near_fade(view_depth, p.near_fade, p.use_near_fade);
    alpha = clamp(alpha * hgrp_vfxbase_soft_blend(input.position, view_depth) * near_fade, 0.0, 1.0);

    let luma = dot(rgb, vec3<f32>(0.212673, 0.715152, 0.072175));
    let graded = (vec3<f32>(luma) + (rgb - vec3<f32>(luma)) * p.vfx_params1.w) * p.vfx_params1.rgb;
    rgb = mix(rgb, graded, p.is_scene_effect);
    let premultiplied = rgb * alpha;
    var out_rgb = select(premultiplied, vec3<f32>(1.0 - alpha) + premultiplied, p.blend_mode == 2.0);
    out_rgb = hgrp_vfxbase_fog(out_rgb, view_depth);
    return hgrp_debug_view(vec4<f32>(out_rgb, alpha * max(0.0, 1.0 - p.blend_mode)), input.texcoord0.xy);
}
