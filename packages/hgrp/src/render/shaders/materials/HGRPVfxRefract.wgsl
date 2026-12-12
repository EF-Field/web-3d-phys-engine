// HGRP/Effect/VFXRefract — a screen refraction: the scene color as it stood before the
// distortion phase (group 3 scene_color_copy), read at an offset a scrolling _RefractTex gives.
// Drawn in the distortion phase (render/material/descriptor.ts hgrpRenderPhase), so refractions
// never see one another. The `vfxrefract` Distortion pass (base, _USE_MASK, _USE_RBOFFSET,
// _USE_DISSOLVE and their combinations; a motion-vector second target is left out).
//
//   streams   TEXCOORD0.xy = uv; TEXCOORD1 = custom1 (.x refract scroll, .y mask / blend scroll,
//             .z dissolve progress); only the vertex alpha is read
//   vertex    the world position pulled 1 mm toward the camera
//   offset    k = Intensity × TintColorAlpha × vertex alpha; r = RefractTex(rotate(uv + speed.xy·t
//             + speed.zw·c.x) × ST); h = r.x·(1 + Bi) − Bi; normal mode ((r.w·h, r.y)·2 − 1)·k·Dir,
//             else Dir·h·k; × the dissolve coverage
//   color     scene(screen uv + offset) → chromatic split (RBOFFSET) → × mask (rgba, scene a = 1)
//             → saturation / color ramp (SATURATION) → × blend factor; clamped to 0..1000
//   alpha     mask.a × blend.a × soft × near fade × lerp(1, dissolve, DissolveAffectBlend)
//
// The layer UVs run in Unity's v-up space (core/unity_uv.wgsl), the screen UV top-down (the
// fragment position is top-left based too); the refract offset is added to both
// unchanged. Rotations are the material's degrees packed as matrices
// (params.ts). A layer whose _<Layer>SwitchUV is 2 reads the polar UV set (_UsePolarUV). Left
// out: the fresnel-mask (one shipped material), spread and trail variants (none), _DISABLE_OCCLUDED_REFRACT (none does either), and the stencil test (every material's
// _StencilComp is Always). Engine globals read as their neutral values: the effect clock is the
// frame time, _GlobalMipBias 0, unity_LODFade.y 0, _DisableAnimateVert 0.

struct HGRPEffectVaryings {
    @builtin(position) position: vec4<f32>,
    @location(0) world_position: vec3<f32>,
    @location(1) texcoord0: vec4<f32>,
    @location(2) texcoord1: vec4<f32>,
    @location(3) color: vec4<f32>,
}

fn hgrp_effect_vertex(
    world_position: vec3<f32>,
    texcoord0: vec4<f32>,
    texcoord1: vec4<f32>,
    color: vec4<f32>,
) -> HGRPEffectVaryings {
    let placed = world_position + normalize(mvp.camera_pos - world_position) * (0.001 * hgrp_vfx_units_per_metre());
    var out: HGRPEffectVaryings;
    out.position = mvp.projection_matrix * mvp.view_matrix * vec4<f32>(placed, 1.0);
    out.world_position = placed;
    out.texcoord0 = texcoord0;
    out.texcoord1 = texcoord1;
    out.color = color;
    return out;
}

fn hgrp_vfxrefract_scene(uv: vec2<f32>) -> vec3<f32> {
    return textureSampleLevel(scene_color_copy, scene_color_sampler, uv, 0.0).rgb;
}

// A layer's UV: scrolled by time and a custom-data channel, rotated about the centre, tiled.
fn hgrp_vfxrefract_layer_uv(uv: vec2<f32>, speed: vec4<f32>, custom: f32, rotate: vec4<f32>, st: vec4<f32>) -> vec2<f32> {
    return hgrp_vfx_rotate(uv + speed.xy * time_data.time + speed.zw * custom, rotate) * st.xy + st.zw;
}

@fragment
fn fs_main(input: HGRPEffectVaryings) -> @location(0) vec4<f32> {
    let p = hgrp_vfxrefract;
    let uv = unity_uv(input.texcoord0.xy);
    let custom1 = input.texcoord1;
    let screen_uv = input.position.xy / vec2<f32>(textureDimensions(scene_color_copy));

    let fresnel_mask = hgrp_vfxrefract_fresnel_mask(input.world_position);

    let k = p.intensity * p.tint_alpha * input.color.a;
    let r = textureSample(
        refract_tex,
        refract_tex_sampler,
        unity_uv(hgrp_vfxrefract_layer_uv(hgrp_vfxrefract_layer_base(uv, p.refract_switch_uv), p.refract_uv_speed, custom1.x, p.refract_uv_rotate, p.refract_st)),
    );
    let h = r.x * (1.0 + p.bi_refract) - p.bi_refract;
    let normal_offset = ((vec2<f32>(r.w * h, r.y) * 2.0 - vec2<f32>(1.0)) * k) * p.refract_dir.xy;
    let dissolve = hgrp_vfxrefract_dissolve(uv, custom1.z);
    let offset = mix(p.refract_dir.xy * h * k, normal_offset, p.refract_is_normal) * dissolve * fresnel_mask;

    let refracted_uv = screen_uv + offset;
    let base = hgrp_vfxrefract_scene(refracted_uv);
    let split_scale = (1.0 - p.use_main_as_mask)
        + mix(h, length(normal_offset), p.refract_is_normal) * p.use_main_as_mask;
    let split_offset = p.rb_offset.xy * 0.01 * (p.intensity * input.color.a) * split_scale;
    let color = hgrp_vfxrefract_rb_offset(refracted_uv, base, split_offset);

    let mask_uv = hgrp_vfxrefract_layer_base(uv, p.mask_switch_uv);
    let masked = vec4<f32>(color, 1.0) * hgrp_vfxrefract_mask(mask_uv, custom1.y, offset);
    let blend = hgrp_vfxrefract_blend(hgrp_vfxrefract_layer_base(uv, p.blend_switch_uv), custom1.y, offset);
    let rgb = clamp(hgrp_vfxrefract_saturation(masked.rgb) * blend.rgb, vec3<f32>(0.0), vec3<f32>(1000.0));

    let view_depth = hgrp_vfx_view_metres(input.world_position);
    let alpha = clamp(
        masked.a * blend.a
            * hgrp_vfxrefract_soft_blend(input.position, view_depth)
            * hgrp_vfx_near_fade(view_depth, p.near_fade, p.use_near_fade)
            * mix(1.0, dissolve, p.dissolve_affect_blend),
        0.0,
        1.0,
    );
    return hgrp_debug_view(vec4<f32>(rgb, alpha), input.texcoord0.xy);
}
