// HGRP/CharacterNPR (cloth / general): normal-mapped shade blend under the NPR lighting
// multiplier (lighting/hgrp_npr.wgsl), a GGX specular colored by the spec ramp, the split-sum
// IBL that gives the metal zones their reflected environment, HDR emission (rolls off
// through the tonemap shoulder), the character VFX layer (lighting/hgrp/vfx_special.wgsl),
// the fur shells (lighting/hgrp/fur.wgsl: coverage, root AO, transmission lift) and on tights
// the silk-stockings coverage and anisotropic lobe (lighting/hgrp/silk_stockings.wgsl). The surface map (_MetallicGlossMap) supplies
// metallic, specular amount, occlusion and smoothness; without it the material's scalars
// stand in. Group-2 bindings and the subsystem hooks come from the permutation's generated
// fragments (render/material). The weather (lighting/hgrp_weather.wgsl) wets and snows the
// surface before any of it is lit.

//
// The lighting that varies slowly over the surface — the character shadow, the ambient tint, the
// environment along the reflection and the light rig — comes through hgrp_surface_*: evaluated
// here per fragment (lighting/hgrp_fragment_light.wgsl), or interpolated from the vertices on the
// transparent fur shells (lighting/hgrp_vertex_light.wgsl).

fn hgrp_npr_surface(raw: GLTFVertexOutput, front_facing: bool) -> vec4<f32> {
    let input = hgrp_face_frame(raw, front_facing);
    let dissolve_edge = hgrp_character_dissolve(
        input.uv0,
        input.uv1,
        input.world_position,
        mvp.view_matrix,
        hgrp_object_origin(),
    );
    let surface_uv = hgrp_uv2_surface_uv(input.uv0, input.uv1);
    let view_dir = normalize(mvp.camera_pos - input.world_position);
    var surface = hgrp_metallic_gloss(surface_uv);
    // The UV2 color (hgrp-shading-model §1.20) rewrites the base before anything reads it
    let uv2_colored = hgrp_uv2_color(
        hgrp_base_sample(input.uv0),
        input.uv1,
        normalize(input.world_normal),
        view_dir,
    );
    let base = hgrp_fur_tint(uv2_colored, input.uv1.x);
    let n_dry = hgrp_shading_normal(
        input.world_normal,
        input.world_tangent,
        input.world_bitangent,
        surface_uv,
    );
    // The weather (lighting/hgrp_weather.wgsl) beads and darkens the surface before it is lit.
    // The drops tilt the specular normal only (`ns`: the GGX lobe, its n.v and the reflection);
    // the ramp, the rim and the light rig's diffuse read the dry normal.
    let wet = hgrp_weather_cloth(
        n_dry,
        input.world_position.y,
        input.rest_position,
        input.rest_normal,
        base.rgb,
        surface.r,
        1.0 - surface.a,
    );
    let ns = wet.normal;
    // The snow then lays its own normal over the diffuse one and roughens the surface the rain
    // left; its colors land on the inputs below
    let snow = hgrp_snow_cloth(
        n_dry,
        input.rest_position,
        input.rest_normal,
        front_facing,
        base.rgb,
        surface.r,
    );
    let n = snow.normal;
    surface.a = 1.0 - hgrp_snow_roughness(wet.roughness, snow);
    surface.r = mix(surface.r, 0.0, snow.coverage);
    let ndotv = clamp(dot(ns, view_dir), 0.0, 1.0);
    // The fur shells (hgrp-shading-model §6.2): the layer fraction rides in uv1.x; the root AO
    // multiplies the surface occlusion and the transmission lift enters the ramp coordinate.
    let fur = hgrp_fur(
        input.uv0,
        input.uv1.x,
        normalize(input.world_normal),
        n,
        view_dir,
    );
    // The lighting ceiling is the surface map's authored occlusion times the fur root's times
    // the character's own shadow — `P.b x _ScreenSpaceShadowMask.y` (hgrp-shading-model §1.5)
    let character_shadow =
        hgrp_surface_shadow(input.world_position, n, input.position.xy);
    surface.b = surface.b * fur.ao * character_shadow;

    // The silk coverage rewrites the albedo and the shadow color as a pair before the shade
    // blend (hgrp-shading-model §1.12); with _SilkStockings off it is the identity.
    let fresnel = hgrp_stylized_fresnel(input.uv0, input.uv1, normalize(input.world_normal), n, view_dir);
    var inputs = hgrp_shade_inputs(input.uv0, base, n, view_dir, fur.shade_bias, fresnel);
    inputs.albedo = hgrp_wet_albedo(inputs.albedo, wet);
    inputs.shadow_color = hgrp_snow_shadow_color(inputs.shadow_color * wet.darken, snow);
    inputs.albedo = hgrp_snow_albedo(inputs.albedo, snow);
    let silk = hgrp_silk_coverage(inputs.albedo, inputs.shadow_color, inputs.base.a, ndotv);
    inputs.albedo = silk.albedo;
    inputs.shadow_color = silk.shadow_color;
    let ambient_tint = hgrp_surface_ambient(n);
    let core = hgrp_shade_lit(inputs, n, ambient_tint, surface);

    // Specular (hgrp-shading-model §1.9): F0 = lerp(0.04 x specular amount, albedo, metallic),
    // colored by the spec ramp read at the normalized GGX lobe and roughness x (1 - metallic). The
    // GGX term and the silk lobe share that color, the shadow-side attenuation and light(N).
    let metallic = surface.r;
    let roughness = 1.0 - surface.a;
    let alpha = hgrp_ggx_alpha(roughness);
    let h = hgrp_half_vector(view_dir);
    let handedness = hgrp_tangent_handedness(
        normalize(input.world_normal),
        input.world_tangent,
        input.world_bitangent,
    );
    // Anisotropy (hgrp-shading-model §1.15) stretches D along the tangent frame and reinterprets
    // the surface map's G; without it the frame is inert and G is the specular amount
    let aniso = hgrp_anisotropy(
        ns,
        normalize(input.world_normal),
        input.world_tangent,
        handedness,
        surface.g,
    );
    let d = hgrp_aniso_ggx_d(aniso, aniso.main, ns, h, alpha);
    let f0 = mix(vec3<f32>(0.04 * aniso.dielectric), core.albedo, metallic);
    // The clear coat (hgrp-shading-model §1.14) takes the spec ramp for its own F0 on a coated
    // material
    let coat = hgrp_clear_coat(input.uv0, normalize(input.world_normal), n, view_dir);
    let rs = mix(
        vec3<f32>(1.0),
        hgrp_spec_ramp_color(d * (alpha * alpha + 1e-4), roughness * (1.0 - metallic)),
        coat.base_spec_ramp,
    );
    let silk_lobe = hgrp_silk_spec_term(
        input.uv0,
        ns,
        input.world_tangent,
        handedness,
        view_dir,
        h,
        alpha,
        inputs.base.a,
        silk.sheer,
    );
    // The clear coat (hgrp-shading-model §1.14) reflects its Fresnel off the key light before the
    // base does: the base highlight keeps (1 - Fc)^2, the diffuse lerp(1, 1 - Fc, mask), and the
    // coat's own lobe joins the highlight under the same shade-side and light factors.
    let coat_fresnel = hgrp_clear_coat_fresnel(coat, view_dir, h);
    let coat_keep = vec3<f32>(1.0) - coat_fresnel;
    let base_spec = f0 * rs * (hgrp_spec_term(d, alpha, ndotv) + silk_lobe) +
        hgrp_aniso_second_lobe(aniso, f0, ns, h, view_dir, alpha);
    let spec = (base_spec * coat_keep * coat_keep +
        hgrp_clear_coat_lobe(coat, coat_fresnel, view_dir, h)) *
        (hgrp_shade_spec(core.w2) * core.light);
    let lit = core.lit * mix(vec3<f32>(1.0), coat_keep, coat.mask);

    let emission = hgrp_emission(input.uv0);
    // The parallax glow (hgrp-shading-model §1.17) is emissive, weighted by the base alpha
    let parallax = hgrp_parallax_glow(
        input.uv0,
        normalize(input.world_normal),
        n,
        input.world_tangent,
        handedness,
        view_dir,
    ) * inputs.base.a;
    let vfx = hgrp_vfx_special(input.uv0, input.uv1, normalize(input.world_normal), n, view_dir);

    // Environment reflection (hgrp-shading-model §1.10) for every material through its F0: on the
    // silver hardware (metallic 1) it is the whole look, since a metal has no diffuse.
    let ibl = hgrp_ibl(
        f0,
        hgrp_snow_roughness(wet.ibl_roughness, snow),
        ndotv,
        hgrp_surface_env(
            hgrp_aniso_reflect_normal(aniso, ns, view_dir),
            view_dir,
            hgrp_snow_roughness(wet.ibl_roughness, snow),
        ),
        core.w2,
        ambient_tint,
    ) +
        hgrp_ibl(
            coat.f0,
            coat.roughness,
            clamp(dot(coat.normal, view_dir), 0.0, 1.0),
            hgrp_surface_env(coat.normal, view_dir, coat.roughness),
            core.w2,
            ambient_tint,
        ) * coat.mask;

    // The character light rig closes the pixel (hgrp-shading-model §1.11)
    let color = hgrp_surface_rig(
        hgrp_bright_saturation(lit + spec) + emission + fresnel.emission + parallax + vfx + ibl +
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
            f0 * rs,
            alpha,
            roughness,
            metallic,
            coat,
            aniso,
            character_shadow,
            hgrp_no_sdf_rim(),
        ),
    );

    let out_alpha = mix(core.alpha, fur.coverage, fur.alpha_weight);
    return hgrp_debug_term_view(
        hgrp_debug_view(vec4<f32>(hgrp_color_adjust(color, n, view_dir), out_alpha), input.uv0),
        HGRPDebugTerms(character_shadow, surface.b, lit, spec, ibl),
    );
}
