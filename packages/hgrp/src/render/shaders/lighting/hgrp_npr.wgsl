// Shared HGRP NPR shading core. References the common HGRP bindings (hgrp_material, base_map,
// base_sampler, ramp_sampler — declared by the permutation's generated group-2 fragment;
// scene_lighting from group 3), the sRGB helpers from math/color.wgsl, and the subsystem hooks
// (lighting/hgrp/*.wgsl, or their generated off-stubs): hgrp_shadow_color, hgrp_shade_coord,
// hgrp_ramp, hgrp_metallic_gloss, hgrp_spec_ramp_color. The hook-free formulas — light(N), the
// shade blend, the specular and IBL terms, the object frame — live in lighting/hgrp_lighting.wgsl
// so a pass that lights through the material's bindings without the hooks (the outline) can
// include them alone.
//
// Shading model: this renderer's stylized character model (learnings hgrp-shading-model.md,
// §1 Standard — the section numbers below refer to it). The shaded color is a lighting
// multiplier light(N) times a shade blend col'. The blend picks between the albedo, a shadow
// color and a deep-shadow color by the diffuse ramp's ALPHA capped by the surface map's
// occlusion, and light(N) carries the key light's luma on both sides of the terminator plus a
// hemisphere-shaped environment color — so the dark side sits at its shadow color under the
// same light as the lit side, never at black, and the terminator's hue comes from the ramp's
// rgb. On top, a GGX specular with the shader's stylized half vector and a split-sum IBL with
// multiple-scattering compensation, both scaled by the same lit weight. The shadow color comes
// from a 32^3 color-grading LUT (_UseShadowLutTex) or a luminance/saturation adjustment of the
// base color for everything else. The ramp coordinate is n.l biased by _CharacterParams11.w;
// the SDF subsystem substitutes its face-shadow factor.

// A two-sided material shades a back face with the reversed frame unless _BackFaceNormalFlip is
// Off (Unity enum On = 0 / Off = 1): every CharacterNPR-family fragment multiplies both the
// mapped and the geometric normal by -1 there (cloth, skin, hair, eye alike).
// Negating the whole TBN frame is the same operation, so every later read of the input sees the
// face it is shading. Without it the back of every card, cape and skirt is lit as if facing
// away — fur cards turn half dark.
fn hgrp_face_frame(input: GLTFVertexOutput, front_facing: bool) -> GLTFVertexOutput {
    var faced = input;
    let s = select(2.0 * hgrp_material.back_face_normal_flip - 1.0, 1.0, front_facing);
    faced.world_normal = input.world_normal * s;
    faced.world_tangent = input.world_tangent * s;
    faced.world_bitangent = input.world_bitangent * s;
    return faced;
}

// Base sample, before the alpha clip: a subsystem that rewrites the base (the UV2 color's
// alpha) runs between the two, so the clip reads the alpha the material ends up with.
fn hgrp_base_sample(uv0: vec2<f32>) -> vec4<f32> {
    return textureSample(base_map, base_sampler, uv0) * hgrp_material.base_color;
}

// Alpha clip (alpha_cutoff 0 = disabled).
fn hgrp_alpha_clip(base: vec4<f32>) {
    if hgrp_material.alpha_cutoff > 0.0 && base.a < hgrp_material.alpha_cutoff {
        discard;
    }
}

// Base sample with the alpha clip through a caller-chosen sampler: the eye shader reads its base
// map clamped, because the parallax pushes the lookup past the card's edge.
fn hgrp_base_color_sampled(uv0: vec2<f32>, s: sampler) -> vec4<f32> {
    let base = textureSample(base_map, s, uv0) * hgrp_material.base_color;
    hgrp_alpha_clip(base);
    return base;
}

// The eye matcap subsystem's outputs (lighting/hgrp/eye_matcap.wgsl): the parallax offset the
// base lookup subtracts, the matcap term added on top of the shaded iris and the shading normal.
struct HGRPEyeMatcap {
    uv_offset: vec2<f32>,
    color: vec3<f32>,
    n_shade: vec3<f32>,
}

// The fur subsystem's fragment outputs (lighting/hgrp/fur.wgsl): the shell's coverage (its
// alpha when the material is transparent — alpha_weight 1 selects it over the base alpha, the
// off-stub's 0 keeps the base alpha), the root AO that multiplies the surface occlusion, and
// the lift of the ramp coordinate toward the tips.
struct HGRPFur {
    coverage: f32,
    alpha_weight: f32,
    ao: f32,
    shade_bias: f32,
}

// The silk stockings' coverage (lighting/hgrp/silk_stockings.wgsl): the albedo and the shadow
// color pulled toward the stocking color, and the sheerness the anisotropic lobe also reads.
struct HGRPSilkCoverage {
    albedo: vec3<f32>,
    shadow_color: vec3<f32>,
    sheer: f32,
}

// The stylized fresnel (lighting/hgrp/stylized_fresnel.wgsl) as the shade inputs take it: the
// rim color, its weight on the albedo and on the shadow color, and what it emits.
// hgrp_no_stylized_fresnel leaves every input as sampled.
struct HGRPStylizedFresnel {
    color: vec3<f32>,
    weight: f32,
    shadow_weight: f32,
    emission: vec3<f32>,
}

fn hgrp_no_stylized_fresnel() -> HGRPStylizedFresnel {
    return HGRPStylizedFresnel(vec3<f32>(0.0), 0.0, 0.0, vec3<f32>(0.0));
}

// A two-channel tangent-space normal (the halves of the hair's _SplitNormalMap): z rebuilt from
// xy before the scale is applied, so the scale only tilts the normal and the reconstruction
// never leaves the unit disc, then taken to world space.
fn hgrp_split_normal(tbn: mat3x3<f32>, encoded: vec2<f32>, scale: f32) -> vec3<f32> {
    let xy = encoded * 2.0 - 1.0;
    let z = max(1e-8, sqrt(1.0 - clamp(dot(xy, xy), 0.0, 1.0)));
    return normalize(tbn * vec3<f32>(xy * scale, z));
}

// Result of the shading core: the shaded color light(N) x col', the lighting multiplier
// light(N) on its own, the albedo after the SDF tint (what F0 reads) and the alpha, the lit
// weight w2 (the specular attenuation and the IBL read it) and the specular gate (the SDF
// mask's G on the face, 1 elsewhere) that scales the dielectric F0.
struct HGRPShade {
    lit: vec3<f32>,
    light: vec3<f32>,
    albedo: vec3<f32>,
    alpha: f32,
    w2: f32,
    spec_gate: f32,
    // The shade blend before light(N) and its two diffuse tiers: what the additional-light
    // formulas read (lighting/hgrp_punctual.wgsl), each light supplying its own light(N).
    col: vec3<f32>,
    albedo_d: vec3<f32>,
    shadow_d: vec3<f32>,
}

// The texture-driven half of the shading core, everything the shade blend reads: the base
// sample, the albedo (base x the SDF tint), the shadow color, the two ramp reads and the
// SDF's specular gate. A surface model that rewrites the albedo and the shadow color as a pair
// before they are blended — the silk stockings' coverage lerp (lighting/hgrp/silk_stockings.wgsl)
// — runs this stage, edits both, and hands the result to hgrp_shade_lit.
struct HGRPShadeInputs {
    base: vec4<f32>,
    albedo: vec3<f32>,
    shadow_color: vec3<f32>,
    ramp: vec4<f32>,
    ramp_view: f32,
    spec_gate: f32,
    // How much of the character's own shadow this pixel takes: 1 except on an SDF face, where
    // the face lets it through only on the mask's G area, or its B area from the side
    // (lighting/hgrp/sdf.wgsl)
    shadow_gate: f32,
}

// Base + ramp reads for a given (already normalized) shading normal `n`. The shadow color, the
// shade value and the ramp come from the permutation's hooks. The shadow color is graded from
// the untinted albedo (after the fur dye, which recolors the base itself); the SDF subsystem's
// _SDFRimColor tint applies to the albedo the lit tier and F0 read (§2). `nl_bias` is added to
// n.l ahead of the ramp bias — the fur's transmission lift (§6.2); 0 elsewhere.
fn hgrp_shade_inputs(
    uv0: vec2<f32>,
    // The caller's base sample (hgrp_base_sample, after any subsystem that rewrites it)
    sampled: vec4<f32>,
    n: vec3<f32>,
    view_dir: vec3<f32>,
    nl_bias: f32,
    fresnel: HGRPStylizedFresnel,
) -> HGRPShadeInputs {
    let base = sampled;
    hgrp_alpha_clip(base);
    let dyed = hgrp_fur_dye(base.rgb, uv0);
    // The stylized fresnel repaints the albedo before anything reads it, and the shadow color's
    // source by its own weight (hgrp-shading-model §1.16)
    let base_rgb = mix(dyed, fresnel.color, fresnel.weight);
    let ndotl = clamp(dot(n, key_light_dir()) + nl_bias, -1.0, 1.0);
    // §1.5: the ramp reads n.l biased by _CharacterParams11.w (-0.4 studio default, or m_RampBias when overridden)
    let shade_nl = clamp(ndotl + scene_lighting.char_light_params.x, -1.0, 1.0);
    let shade = hgrp_shade_coord(uv0, shade_nl, n, view_dir);
    let ramp = hgrp_ramp(shade.x);
    let ramp_view = hgrp_ramp(dot(n, hgrp_cam_dir())).a;

    let shadow_color = hgrp_shadow_color(mix(dyed, fresnel.color, fresnel.shadow_weight));
    let albedo = base_rgb * mix(vec3<f32>(1.0), hgrp_material.sdf_rim_color.rgb, shade.y);
    return HGRPShadeInputs(base, albedo, shadow_color, ramp, ramp_view, shade.z, shade.w);
}

fn hgrp_shade_lit_for(
    inputs: HGRPShadeInputs,
    hemi_n: vec3<f32>,
    ambient_tint: vec3<f32>,
    surface: vec4<f32>,
    skin: bool,
) -> HGRPShade {
    // The deep tier's occlusion: ao through the view ramp, which the SDF face only applies on
    // its mask's G area — (1 - G) + ao x G (hgrp-shading-model §2); G is 1
    // off the face, where this is the plain ao x rampV
    let blend = hgrp_shade_blend(
        inputs.albedo,
        inputs.shadow_color,
        inputs.ramp,
        mix(1.0, surface.b * inputs.ramp_view, inputs.spec_gate),
        surface.b,
        surface.r,
    );
    var light: vec3<f32>;
    if skin {
        light = hgrp_light_skin(hemi_n, ambient_tint, blend.w2);
    } else {
        light = hgrp_light(hemi_n, ambient_tint, blend.w2);
    }
    return HGRPShade(
        light * blend.col,
        light,
        inputs.albedo,
        inputs.base.a,
        blend.w2,
        inputs.spec_gate,
        blend.col,
        blend.albedo_d,
        blend.shadow_d,
    );
}

// Shade blend + lighting of the inputs: the normal the hemisphere reads (`hemi_n`), the
// probe path's ambient tint and its surface parameters (hgrp_metallic_gloss: metallic,
// specular, occlusion, smoothness).
fn hgrp_shade_lit(
    inputs: HGRPShadeInputs,
    hemi_n: vec3<f32>,
    ambient_tint: vec3<f32>,
    surface: vec4<f32>,
) -> HGRPShade {
    return hgrp_shade_lit_for(inputs, hemi_n, ambient_tint, surface, false);
}

// Skin variant of hgrp_shade_lit: reads _CharacterParams4 (charSkinMainLightOverrideColor) and
// _CharacterParams3 (charSkinShadowTintColor) via hgrp_light_skin.
fn hgrp_shade_lit_skin(
    inputs: HGRPShadeInputs,
    hemi_n: vec3<f32>,
    ambient_tint: vec3<f32>,
    surface: vec4<f32>,
) -> HGRPShade {
    return hgrp_shade_lit_for(inputs, hemi_n, ambient_tint, surface, true);
}
