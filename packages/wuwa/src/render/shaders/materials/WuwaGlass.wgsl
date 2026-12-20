// Translucent glass (M_Char_BlurTransLucentGlass, and M_Char_Glass read onto it): the toon-lit
// surface blended over what is behind it. The game's pass refracts and blurs a copy of the scene
// color and tints it by EdgeFresnelColor / ThickColor; here what is behind shows through the
// blend untinted and unbent. Opacity and the edge's brightening follow the dump's translucent
// base pass (kb design/wuwa-assets/material-family.md §3).

@fragment
fn fs_main(input: GLTFVertexOutput) -> @location(0) vec4<f32> {
    let main = textureSample(main_tex, main_tex_sampler, input.uv0);
    let mask = wuwa_toon_mask(input.uv0);

    let n = wuwa_shading_normal(
        input.world_normal,
        input.world_tangent,
        input.world_bitangent,
        input.uv0,
    );
    let view_dir = normalize(mvp.camera_pos - input.world_position);
    let l = wuwa_key_light();
    let skin = wuwa_skin_factor(input.color, input.uv0, wuwa_material.use_type_mask >= 0.5);

    // The edge: 1 - n.v smoothstepped from FresnelMaskOffset over FresnelMaskWidth, the band
    // narrowed by Thickness where vertex alpha is set
    let fresnel = max(abs(1.0 - max(dot(n, view_dir), 0.0)), 1e-4);
    let band = max(
        wuwa_material.fresnel_mask_width - wuwa_material.glass_thickness * input.color.a,
        1e-4,
    );
    let edge = wuwa_smooth01(clamp((fresnel - wuwa_material.fresnel_mask_offset) / band, 0.0, 1.0));
    let opacity = clamp(
        max(main.a * wuwa_material.opacity_intensity, edge * 0.2 + wuwa_material.glass_opacity),
        0.0,
        1.0,
    );

    var base = wuwa_base_color(main, skin);
    base = base * mix(wuwa_material.shadow_color_dark, wuwa_material.shadow_color_bright, mask.z);
    // The glass is half its base color at its face, its full color at the edge
    base = wuwa_desaturate(base, wuwa_material.desaturation) * 0.5 * (1.0 + edge);

    let terms = wuwa_toon_terms(n, l, mask.y);
    let ramp_u = wuwa_ramp_u(terms);
    let shadow_color = wuwa_shadow_color(ramp_u, skin, wuwa_ramp_weight(input.uv0));
    let self_shadow = sample_character_shadow(input.world_position, n, input.position.xy);
    let lit = wuwa_lit_from_terms(terms);

    let color = wuwa_toon_combine(
        base,
        shadow_color,
        lit,
        self_shadow,
        wuwa_ambient_occlusion(terms),
    );
    return vec4<f32>(color, opacity);
}
