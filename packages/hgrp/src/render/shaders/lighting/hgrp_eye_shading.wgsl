// Shared Eye-variant fragment shading (brow + iris), used by the material shader
// (materials/HGRPEye.wgsl), the eye overlay shader (passes/hgrp_eye_overlay.wgsl) and the
// brow-through shader. The eye model (hgrp-shading-model.md §4): the card's
// UV square holds a disc of radius 0.5; inside it the shading normal is a gently domed sphere
// normal and the matcap normal a full one, outside it both are flat. The iris shades through
// the same ramp path as everything else — the HDR _EyeHighLightColor multiplies the albedo
// outside the disc and _EyeScatteringColor where the base alpha is set, under the catchlight
// gate — with the light flattened to the object's horizontal plane, the hemisphere read
// through the horizontal normal and the cloth environment color. References the common HGRP
// bindings, the shading core (hgrp_shade_blend, hgrp_light, hgrp_object_to_world) and the
// permutation's hooks (hgrp_shadow_color, hgrp_ramp, hgrp_eye_matcap, hgrp_emission — sampled
// at the iris's parallax-shifted UV, as the base color is).

fn hgrp_shade_eye(
    uv0: vec2<f32>,
    world_normal: vec3<f32>,
    world_tangent: vec3<f32>,
    world_bitangent: vec3<f32>,
    world_position: vec3<f32>,
    dissolve_edge: vec3<f32>,
) -> vec4<f32> {
    let n = normalize(world_normal);
    let t = normalize(world_tangent);
    let b = normalize(world_bitangent);
    let tbn = mat3x3<f32>(t, b, n);
    let view_dir = normalize(mvp.camera_pos - world_position);
    let view_tangent = normalize(vec3<f32>(dot(view_dir, t), dot(view_dir, b), dot(view_dir, n)));

    // The UV disc and the two sphere normals derived from it
    let p = fract(uv0) - 0.5;
    let r2 = dot(p, p);
    let outside = step(0.25, r2);
    let q = p * 2.0;
    let qz = max(1e-8, sqrt(1.0 - clamp(dot(q, q), 0.0, 1.0)));
    let s = hgrp_material.matcap_normal_scale;
    let n_matcap = normalize(tbn * vec3<f32>(-s * q, qz));
    let n_shade = normalize(tbn * mix(vec3<f32>(0.125 * s * q, qz), vec3<f32>(0.0, 0.0, 1.0), outside));

    let matcap = hgrp_eye_matcap(view_tangent, r2, n_matcap);
    let uv = uv0 - matcap.uv_offset;
    let base = hgrp_base_color_sampled(uv, ramp_sampler);
    // The shadow color grades the base color; the HDR multipliers apply to the lit albedo only
    let shadow_color = hgrp_shadow_color(base.rgb);
    let gate = hgrp_material.eye_highlight;
    // _EyeHighLightColor outside the iris disc, _EyeScatteringColor inside where base.a > 0.
    // Applied directly to albedo; char_eye_params acts purely as additive emissive boost after shading.
    let albedo = base.rgb *
        mix(vec3<f32>(1.0), hgrp_material.eye_highlight_color.rgb, outside * gate) *
        mix(vec3<f32>(1.0), hgrp_material.eye_scattering_color.rgb, base.a * gate);

    // The ramp reads the light flattened to the object's horizontal plane
    let to_world = hgrp_object_to_world();
    let light_object = transpose(to_world) * key_light_dir();
    let light_h = normalize(to_world * normalize(vec3<f32>(light_object.x, 6.1e-5, light_object.z)));
    let shade_nl = clamp(dot(n_shade, light_h) + scene_lighting.char_light_params.x, -1.0, 1.0);
    let ramp = hgrp_ramp(shade_nl);
    let ramp_view = hgrp_ramp(dot(n_shade, hgrp_cam_dir())).a;
    // The eye shader reads no occlusion at all (w2 = min(1, ramp.a)) — neither a surface
    // map nor the character shadow. The hair's shadow on the iris is the OverlayShadow shell's
    // stroke over the eye stencil; sampling the shadow map here as well darkens the iris twice
    // and, through w2, takes its matcap catchlight with it. Metallic 0.
    let blend = hgrp_shade_blend(albedo, shadow_color, ramp, ramp_view, 1.0, 0.0);
    let light = hgrp_light(hgrp_horizontal(n_shade), hgrp_ambient_tint(n_shade), blend.w2);

    // Iris matcap uses shadow-side attenuation without specular multiplier, and char_eye_params
    // (eyeBaseLight, eyeHighlight, eyeScatterLight; default 0) adds emissive lift scaled by blend.w2.
    let eye_spec_atten = (0.5 * blend.w2 + 0.5) * mix(scene_lighting.char_light_params.z, 1.0, blend.w2);
    let color = light * blend.col + matcap.color * (light * eye_spec_atten);
    let eye_boost = (
        base.rgb * scene_lighting.char_eye_params.x +
        (hgrp_material.eye_highlight_color.rgb * (outside * gate)) * scene_lighting.char_eye_params.y +
        (hgrp_material.eye_scattering_color.rgb * (base.a * gate)) * scene_lighting.char_eye_params.z
    ) * blend.w2;
    // The rig's lights reach the iris too; the eye has no GGX lobe of its own, so they add no
    // highlight (a zero specular color) and the matcap stays the only reflection.
    let lit = hgrp_punctual_lights(
        hgrp_bright_saturation(color) + eye_boost + hgrp_emission(uv) + dissolve_edge,
        HGRPPunctualInputs(
            world_position,
            n_shade,
            n_shade,
            n,
            view_dir,
            clamp(dot(n_shade, view_dir), 0.0, 1.0),
            blend.col,
            blend.albedo_d,
            blend.shadow_d,
            vec3<f32>(0.0),
            hgrp_ggx_alpha(1.0),
            1.0,
            0.0,
            hgrp_no_clear_coat(n_shade),
            hgrp_no_anisotropy(n_shade, 0.0),
            1.0,
            hgrp_no_sdf_rim(),
        ),
    );
    return vec4<f32>(lit, base.a);
}
