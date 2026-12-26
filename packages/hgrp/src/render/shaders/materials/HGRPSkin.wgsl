// HGRP/CharacterNPR_Skin (face + body): normal-mapped shade blend under the NPR lighting
// multiplier, with the skin shader's own environment color (_CharacterParams3) read through the
// horizontal normal (hgrp-shading-model §2); the shadow color comes from the skin color-grading LUT
// (_UseShadowLutTex) when that subsystem is on, else from the luminance/saturation adjustment. With
// the SDF subsystem on (face), the shade value is the SDF face-shadow factor instead of the biased
// n.l and _SDFRimColor tints the albedo at grazing view (lighting/hgrp/sdf.wgsl). The specular slot
// holds a GGX lobe gated by the SDF mask plus the nose highlight; emission layers on top. The
// weather (lighting/hgrp_weather.wgsl) beads the body, drips down the face and snows on both. The
// emotion atlas is still to come. Group-2 bindings and the subsystem hooks come from the
// permutation's generated fragments (render/material).

@fragment
fn fs_main(
    raw: GLTFVertexOutput,
    @builtin(front_facing) front_facing: bool,
) -> @location(0) vec4<f32> {
    let input = hgrp_face_frame(raw, front_facing);
    let dissolve_edge = hgrp_character_dissolve(
        input.uv0,
        input.uv1,
        input.world_position,
        mvp.view_matrix,
        hgrp_object_origin(),
    );
    let n_dry = hgrp_shading_normal(
        input.world_normal,
        input.world_tangent,
        input.world_bitangent,
        input.uv0,
    );
    let view_dir = normalize(mvp.camera_pos - input.world_position);
    var surface = hgrp_metallic_gloss(input.uv0);
    // The body's beads add a glint and leave both normals dry; the face's drips tilt the
    // specular normal
    let wet = hgrp_skin_weather(input, raw, n_dry, view_dir, surface.g, 1.0 - surface.a);
    // The snow lays its normal over the diffuse one, under the drips' lighting ceiling
    let snow = hgrp_snow_skin(
        n_dry,
        input.rest_position,
        input.rest_normal,
        front_facing,
        hgrp_skin_snow_weight(input.uv0),
        wet.occlusion,
    );
    let n = snow.normal;
    let fresnel = hgrp_stylized_fresnel(input.uv0, input.uv1, normalize(input.world_normal), n, view_dir);
    // From the nape's tint to the throat's, by where between the two (their alphas) this is
    let nape = hgrp_material.neck_tint_back;
    let throat = hgrp_material.neck_tint;
    let forward = saturate((input.rest_position.z - nape.a) / max(throat.a - nape.a, 1e-4));
    let neck_end = mix(nape.rgb, throat.rgb, forward);
    let neck = mix(neck_end, vec3<f32>(1.0), input.color.a);
    var inputs = hgrp_shade_inputs(
        input.uv0,
        hgrp_base_sample(input.uv0) * vec4<f32>(neck, 1.0),
        n,
        view_dir,
        0.0,
        fresnel,
    );
    inputs.albedo = hgrp_body_rim_tint(inputs.albedo, n, view_dir);
    inputs.albedo = hgrp_snow_albedo(inputs.albedo * wet.shade, snow);
    inputs.shadow_color = hgrp_snow_shadow_color(inputs.shadow_color * wet.shade, snow);
    // The skin variants sample the diffuse ramp ONCE: there is no view ramp on
    // skin, only on cloth, and their blend reads `clamp(ao + ramp.a, 0, 1)` where cloth reads
    // `clamp(ao x rampV + ramp.a, 0, 1)`. A view ramp of 1 makes the shared blend that, which
    // with ao 1 keeps skin off the deep tier entirely — bare skin never darkens
    // at grazing angles.
    inputs.ramp_view = 1.0;
    // No surface map on skin: the hook's off-stub yields the material's scalars, so the lighting
    // ceiling stays 1. The skin shading model puts _BaseMap.a where cloth has _MetallicGlossMap.b
    // (ao = base.a x screen shadow), but the exported D maps' alpha is NOT that input: it is
    // authoring leftover (Yvonne's is 0 over 41% of the body mesh, Pelica's a two-level region
    // mask, both with a uniform light albedo underneath), and the reference renders show no shadow
    // on forward-facing bare skin — the texture import drops the alpha, so the shader reads 1.
    // Learnings hgrp-shading-model §2. ...which leaves the ceiling to the character's own shadow,
    // the term the shading model reads there (lighting/character_shadow.wgsl): hair onto the face, a
    // sleeve onto an arm.
    let character_shadow =
        sample_character_shadow(input.world_position, n, input.position.xy);
    surface.b = mix(1.0, character_shadow, inputs.shadow_gate) * wet.occlusion;
    surface.a = 1.0 - hgrp_snow_roughness(wet.roughness, snow);
    surface.r = mix(surface.r, 0.0, snow.coverage);
    let core = hgrp_shade_lit(inputs, hgrp_horizontal(n), hgrp_skin_ambient_tint(n), surface);

    // Specular slot (hgrp-shading-model §2): F0 = lerp(0.04 x _Specular x SDF mask G, albedo,
    // _Metallic), no spec ramp; the nose highlight is added into the same slot so it is lit like a
    // highlight. The SDF mask's gate is already in the weather's specular amount.
    let ns = wet.spec_normal;
    let roughness = 1.0 - surface.a;
    let alpha = hgrp_ggx_alpha(roughness);
    let h = hgrp_half_vector(view_dir);
    let d = hgrp_ggx_d(dot(ns, h), alpha);
    let ndotv = clamp(dot(ns, view_dir), 0.0, 1.0);
    let f0 = mix(vec3<f32>(0.04 * wet.specular), core.albedo, surface.r);
    let highlight = hgrp_face_highlight(input.uv0, view_dir);
    let spec_light = hgrp_shade_spec(core.w2) * core.light;
    let spec = (f0 * hgrp_spec_term(d, alpha, ndotv) + highlight) * spec_light;
    let lit = hgrp_wet_bead_color(core.lit, spec, spec_light, h, wet) +
        hgrp_wet_face_matcap(wet, surface.b);

    let emission = hgrp_emission(input.uv0);
    let color = hgrp_punctual_lights(
        hgrp_bright_saturation(lit) + emission + fresnel.emission +
            hgrp_vfx_special(input.uv0, input.uv1, normalize(input.world_normal), n, view_dir) +
            dissolve_edge,
        HGRPPunctualInputs(
            input.world_position,
            n,
            ns,
            normalize(input.world_normal),
            view_dir,
            ndotv,
            core.col,
            core.albedo_d,
            core.shadow_d,
            f0,
            alpha,
            roughness,
            surface.r,
            hgrp_no_clear_coat(n),
            hgrp_no_anisotropy(n, 0.0),
        ),
    );

    return hgrp_debug_term_view(
        hgrp_debug_view(vec4<f32>(color, core.alpha), input.uv0),
        HGRPDebugTerms(character_shadow, surface.b, core.lit, spec, vec3<f32>(0.0)),
    );
}
