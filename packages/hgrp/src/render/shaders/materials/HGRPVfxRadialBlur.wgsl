// HGRP/Effect/VFXRadialBlur — a zoom blur of the scene color (group 3 scene_color_copy, the
// picture before the distortion phase) toward a projected centre. Drawn in the distortion phase
// (render/material/descriptor.ts hgrpRenderPhase). The `vfxradialblur` Distortion
// pass (_USE_MASK — every shipped material's only keyword; a motion-vector
// target is left out).
//
//   streams   TEXCOORD0.xy = uv; TEXCOORD1.xyz = the blur centre in world space (InParticle; the
//             object origin otherwise), TEXCOORD1.w the mask's custom scroll
//   centre    projected to a top-left screen uv c; n = 2c − 1; outside when
//             sqrt(n.x² + n.y + n.y) > 1.414 — n.y + n.y, not n.y², kept to match the reference
//             look — then (1 + norm(n))/2, else sat(c); plus _CanterOffset.xy
//   blur      v = suv − centre; d = v·|v|^(Power / dz), dz = the centre's view depth (metres) past the
//             near plane (RadialBlurWithScreenDepth) or 1; s = Intensity (× vertex alpha in a
//             particle); rgb = (c0 + Σ_{i=1,2} ½(S(suv − d·i·s) + S(suv − d·(i − ½)·s))) / 3
//   out       (rgb, TintColorAlpha) × mask; alpha × near fade
//
// The reference scene color target is R11G11B10 (URP's default colorBufferFormat),
// so the alpha its first read contributes is 1. The mask reads the polar UV set when
// _MaskSwitchUV is 2 (_UsePolarUV); the alpha takes the soft fade (_UseSoftBlend). Left out:
// _USE_DIRECTIONAL_BLUR (no shipped material enables it).

struct HGRPEffectVaryings {
    @builtin(position) position: vec4<f32>,
    @location(0) world_position: vec3<f32>,
    @location(1) texcoord0: vec4<f32>,
    @location(2) texcoord1: vec4<f32>,
    @location(3) color: vec4<f32>,
}

// No pull toward the camera, unlike the other effect shaders.
fn hgrp_effect_vertex(
    world_position: vec3<f32>,
    texcoord0: vec4<f32>,
    texcoord1: vec4<f32>,
    color: vec4<f32>,
) -> HGRPEffectVaryings {
    var out: HGRPEffectVaryings;
    out.position = mvp.projection_matrix * mvp.view_matrix * vec4<f32>(world_position, 1.0);
    out.world_position = world_position;
    out.texcoord0 = texcoord0;
    out.texcoord1 = texcoord1;
    out.color = color;
    return out;
}

fn hgrp_vfxradialblur_scene(uv: vec2<f32>) -> vec3<f32> {
    return textureSampleLevel(scene_color_copy, scene_color_sampler, uv, 0.0).rgb;
}

@fragment
fn fs_main(input: HGRPEffectVaryings) -> @location(0) vec4<f32> {
    let p = hgrp_vfxradialblur;
    let screen_uv = input.position.xy / vec2<f32>(textureDimensions(scene_color_copy));
    let in_particle = p.in_particle != 0.0;

    let origin = (mvp.model_matrix * vec4<f32>(0.0, 0.0, 0.0, 1.0)).xyz;
    let centre = select(origin, input.texcoord1.xyz, in_particle);
    let clip = mvp.projection_matrix * mvp.view_matrix * vec4<f32>(centre, 1.0);
    let ndc = clip.xy / clip.w;
    let centre_uv = vec2<f32>(ndc.x * 0.5 + 0.5, 0.5 - ndc.y * 0.5);
    let n = centre_uv * 2.0 - vec2<f32>(1.0);
    // sqrt(q) > 1.414 without the sqrt: equal for q >= 0, and false for q < 0, where the
    // sqrt is NaN and the comparison fails
    let outside = n.x * n.x + n.y + n.y > 1.414 * 1.414;
    let clamped_centre = select(
        clamp(centre_uv, vec2<f32>(0.0), vec2<f32>(1.0)),
        (vec2<f32>(1.0) + normalize(n)) * 0.5,
        outside,
    );
    let v = screen_uv - (clamped_centre + p.canter_offset.xy);
    let near = mvp.projection_matrix[3][2] / mvp.projection_matrix[2][2] / hgrp_vfx_units_per_metre();
    let dz = select(
        1.0,
        max(0.01, hgrp_vfx_view_metres(centre) - near),
        p.with_screen_depth != 0.0,
    );
    let d = v * pow(abs(v), vec2<f32>(p.power / dz));
    let s = p.intensity * select(1.0, input.color.a, in_particle);

    var sum = hgrp_vfxradialblur_scene(screen_uv);
    for (var i = 1; i <= 2; i++) {
        let fi = f32(i);
        sum += 0.5 * (hgrp_vfxradialblur_scene(screen_uv - d * fi * s)
            + hgrp_vfxradialblur_scene(screen_uv - d * (fi - 0.5) * s));
    }
    let blurred = vec4<f32>(sum / 3.0, p.tint_alpha)
        * hgrp_vfxradialblur_mask(
            hgrp_vfxradialblur_layer_base(unity_uv(input.texcoord0.xy), p.mask_switch_uv),
            input.texcoord1.w,
        );

    let view_depth = hgrp_vfx_view_metres(input.world_position);
    let alpha = clamp(
        blurred.a
            * hgrp_vfxradialblur_soft_blend(input.position, view_depth)
            * hgrp_vfx_near_fade(view_depth, p.near_fade, p.use_near_fade),
        0.0,
        1.0,
    );
    return hgrp_debug_view(
        vec4<f32>(clamp(blurred.rgb, vec3<f32>(0.0), vec3<f32>(1000.0)), alpha),
        input.texcoord0.xy,
    );
}
