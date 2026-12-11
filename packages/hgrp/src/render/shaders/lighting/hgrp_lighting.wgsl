// The hook-free half of the HGRP shading model (hgrp-shading-model.md §1): the lighting
// multiplier light(N), the shade blend, the GGX specular and split-sum IBL terms, the object
// frame and the small helpers they share. Everything here reads only the common bindings
// (hgrp_material, scene_lighting, mvp, joint_matrices) — never a subsystem hook or a texture
// slot — so both the material shaders (through lighting/hgrp_npr.wgsl) and the outline pass
// include it.
// The key light and the baked environment it reads come from scene_light.wgsl, which
// every includer of this file includes first.

// The character shader's engine globals as captured from a reference frame (learnings
// hgrp-shading-model §0, the `_CharacterParams*` table), under their authored names: constants,
// not knobs — a value here changes only when a capture says so.
// _CharacterParams0: y lighting multiplier, z shadow multiplier, w IBL multiplier (x unread)
const HGRP_CHARACTER_PARAMS0: vec4<f32> = vec4<f32>(0.0, 0.9, 0.8, 0.8);
// _CharacterParams6 (xyz): hemisphere axis
const HGRP_HEMI_AXIS: vec3<f32> = vec3<f32>(0.0, 1.0, 0.0);
// _CharacterParams7 (xyz): hemisphere bias, scale, floor
const HGRP_HEMI_PARAMS: vec3<f32> = vec3<f32>(0.15, 1.5, 0.5);

// Rec.709 luma weights (§0).
const HGRP_LUMA: vec3<f32> = vec3<f32>(0.212673, 0.715152, 0.072175);

fn hgrp_luma(c: vec3<f32>) -> f32 {
    return dot(c, HGRP_LUMA);
}

// The view axis toward the camera (the shader's `camDir`, InvView x (0, 0, 1)): the
// view-dependent ramp and the stylized half vector read it in place of the per-fragment view
// vector.
fn hgrp_cam_dir() -> vec3<f32> {
    return -normalize(mvp.camera_forward);
}

// The material's object frame in world space (rotation and scale): the model matrix, composed
// with the posed frame of the joint the material names — hgrp_material.object_frame_joint,
// -1 for the model's own frame. The face shader reads the light and the camera in this frame
// for the SDF face shadow and the highlight offset (§2); for a face that frame is the head
// joint, so the shadow turns with the head (guess ledger D5). The
// palette entry maps bind-pose model space to posed model space, so the bind-pose axes come
// out as the posed head's axes.
// The draw's own origin in world space. The additional lights' shadow stand-in reads the
// direction out of it (`normalize(posWS - objectOrigin)`), so a light near the body does
// not light its far side.
fn hgrp_object_origin() -> vec3<f32> {
    return mvp.model_matrix[3].xyz;
}

fn hgrp_object_to_world() -> mat3x3<f32> {
    let model = mat3x3<f32>(
        mvp.model_matrix[0].xyz,
        mvp.model_matrix[1].xyz,
        mvp.model_matrix[2].xyz,
    );
    let joint = i32(hgrp_material.object_frame_joint);
    if joint < 0 {
        return model;
    }
    let palette = joint_matrices[u32(joint)];
    return model * mat3x3<f32>(palette[0].xyz, palette[1].xyz, palette[2].xyz);
}

// Horizontal projection of a normal, the hemisphere input of the skin and eye shaders (§2,
// §4) — with the reference scene's hemisphere axis it makes their environment term a constant 0.725. The tiny y
// guards against a vertical normal normalizing to NaN.
fn hgrp_horizontal(n: vec3<f32>) -> vec3<f32> {
    return normalize(vec3<f32>(n.x, 6.1e-5, n.z));
}

// Handedness of the mesh tangent frame (the shader's tangent.w), recovered from the interpolated
// bitangent since the vertex stream carries no sign: +1 where n x t runs along b, -1 for a
// mirrored UV island.
fn hgrp_tangent_handedness(n: vec3<f32>, t: vec3<f32>, b: vec3<f32>) -> f32 {
    return sign(dot(cross(n, t), b));
}

// Hemisphere shape of the environment term (§1.4): clamp(n.P6 + P7.x, 0, 1) x P7.y + P7.z —
// 2.225 facing up, 0.725 horizontal, 0.5 facing down.
fn hgrp_hemi(n: vec3<f32>) -> f32 {
    let p7 = HGRP_HEMI_PARAMS;
    return clamp(dot(n, HGRP_HEMI_AXIS) + p7.x, 0.0, 1.0) * p7.y + p7.z;
}

// light(N) (§1.8), the multiplier on the shade blend. The key light contributes its luma on
// both sides of the terminator and its chroma only on the lit side (w2); the environment
// contributes its color shaped by the hemisphere, intensity clamped at 1.5; P0.y scales the
// sum. `hemi_n` is the normal the hemisphere reads and `ambient_tint` the probe path's tint
// (hgrp_ambient_tint).
// With a white key light the first term is a constant, so light(N) is nearly flat and the
// shading comes from the shade blend — the hemisphere only breathes with the environment
// intensity, which is why that intensity decides whether up-facing cloth saturates.
fn hgrp_light_for(
    hemi_n: vec3<f32>,
    probe_ambient_tint: vec3<f32>,
    w2: f32,
    lc: vec3<f32>,
    custom_tint: vec3<f32>,
) -> vec3<f32> {
    let env_intensity = clamp(scene_lighting.light_color.w, 0.0, 1.5);
    let tint_control = scene_lighting.char_shadow_tint.w;
    let override_active = scene_lighting.light_dir.w;
    // Custom shadow tint: when charShadowTintControl = 1, ambient tint
    // comes from AutoTintColor(shadowTint) on the shadow side and lerps to white on the lit side;
    // when charMainLightOverrideColor is active, ambient is also tinted by the override key color,
    // and charMainLightMultiplier (_CharacterParams0.y) scales (key + ambient) together.
    let base_tint = mix(probe_ambient_tint, custom_tint, tint_control);
    let ambient_tint = mix(base_tint, vec3<f32>(1.0), w2 * tint_control);
    let ambient_color = mix(vec3<f32>(1.0), lc, override_active);
    let key = mix(vec3<f32>(hgrp_luma(lc)), lc, w2);
    return (key + ambient_tint * (hgrp_hemi(hemi_n) * env_intensity) * ambient_color) *
        scene_lighting.char_light_params.w;
}

fn hgrp_light(hemi_n: vec3<f32>, ambient_tint: vec3<f32>, w2: f32) -> vec3<f32> {
    return hgrp_light_for(
        hemi_n,
        ambient_tint,
        w2,
        scene_lighting.light_color.rgb,
        scene_lighting.char_shadow_tint.rgb,
    );
}

fn hgrp_light_skin(hemi_n: vec3<f32>, ambient_tint: vec3<f32>, w2: f32) -> vec3<f32> {
    return hgrp_light_for(
        hemi_n,
        ambient_tint,
        w2,
        scene_lighting.char_skin_light_color.rgb,
        scene_lighting.char_skin_shadow_tint.rgb,
    );
}

// Shadow color for materials without a LUT (§1.6): the base color darkened by
// _ShadowColorBrightness, then its saturation scaled by _ShadowColorSaturation around its own
// luma — in linear RGB, not HSV. The outline and hair-line colors use the same adjustment.
fn hgrp_shadow_color_adjust(base: vec3<f32>, brightness: f32, saturation: f32) -> vec3<f32> {
    let sc = base * brightness;
    return mix(vec3<f32>(hgrp_luma(sc)), sc, saturation);
}

// Result of the shade blend: col' and the lit weight w2 the lighting multiplier, the specular
// term and the IBL all read.
struct HGRPBlend {
    col: vec3<f32>,
    w2: f32,
    // The two diffuse tiers the blend interpolates, kept because the additional-light formulas
    // read them directly rather than the blended result (lighting/hgrp_punctual.wgsl)
    albedo_d: vec3<f32>,
    shadow_d: vec3<f32>,
}

// col' (§1.7), the shade blend. w2 = min(ao, ramp.a) is the lit weight: the ramp's alpha
// capped by the surface map's occlusion (B, the authored shadow of seams and folds). Three
// tiers: the albedo where w2 is high, the shadow color (x P0.z) below the terminator, and a
// deep shadow — 0.65 x shadow, saturation x 1.2 — only where `deep_ao` + ramp.a is low:
// the caller's occlusion through the view ramp (cloth: ao x rampV; surfaces turned away from
// both light and camera, or occluded), see hgrp_shade_lit. The ramp's rgb then tints
// the result, weighted by its own chroma and normalized back to the untinted luma (ratio
// clamped at 1.5), so a grey ramp is a no-op and a warm one only recolors. kd = 0.96 (1 - m)
// is the diffuse fraction: a metal has none, its look comes from the IBL.
fn hgrp_shade_blend(
    albedo: vec3<f32>,
    shadow_color: vec3<f32>,
    ramp: vec4<f32>,
    deep_ao: f32,
    ao: f32,
    metallic: f32,
) -> HGRPBlend {
    let kd = 0.96 * (1.0 - metallic);
    let w2 = min(ao, ramp.a);
    let albedo_d = albedo * kd;
    let shadow_mul = scene_lighting.char_light_params.z;
    let shadow = shadow_color * (kd * shadow_mul);
    let deep_base = shadow * 0.65;
    let deep = mix(vec3<f32>(hgrp_luma(deep_base)), deep_base, 1.2);
    let col = mix(mix(deep, shadow, clamp(deep_ao + ramp.a, 0.0, 1.0)), albedo_d, w2);
    let chroma = max(ramp.r, max(ramp.g, ramp.b)) - min(ramp.r, min(ramp.g, ramp.b));
    let tinted = col * mix(vec3<f32>(1.0), ramp.rgb, chroma);
    let normalized = tinted * clamp(hgrp_luma(col) / max(hgrp_luma(tinted), 0.001), 0.0, 1.5);
    return HGRPBlend(normalized, w2, albedo_d, shadow_color * kd);
}

// Saturation lift of the bright range (§1.11), applied to diffuse + specular before the
// additive terms: c' = l + (1 + k^2)(c - l), k = clamp(l - 0.5, 0, 0.5) — a pixel at luma 1
// gains 25% saturation, anything below 0.5 is untouched.
fn hgrp_bright_saturation(c: vec3<f32>) -> vec3<f32> {
    let l = hgrp_luma(c);
    let k = clamp(l - 0.5, 0.0, 0.5);
    return vec3<f32>(l) + (c - vec3<f32>(l)) * (1.0 + k * k);
}

// --- Specular (§1.9) -------------------------------------------------------------------

// The stylized half vector: L + 2 x normalize(camDir.x, L.y, camDir.z) + 3 V. The middle term
// is the camera axis lifted to the light's elevation, so the highlight sits where a
// camera-facing light would put it and only slides with the real light's height.
fn hgrp_half_vector(view_dir: vec3<f32>) -> vec3<f32> {
    let l = key_light_dir();
    let cam = hgrp_cam_dir();
    return normalize(l + 2.0 * normalize(vec3<f32>(cam.x, l.y, cam.z)) + 3.0 * view_dir);
}

// GGX alpha = roughness^2, floored at 1/128 so a mirror-smooth surface keeps a visible lobe.
fn hgrp_ggx_alpha(roughness: f32) -> f32 {
    return max(roughness * roughness, 1.0 / 128.0);
}

// GGX / Trowbridge-Reitz normal distribution D = alpha^2 / (n.h^2 (alpha^2 - 1) + 1)^2
// (without 1/pi), with a divide guard that returns 1 where the quotient would be 0/0.
fn hgrp_ggx_d(ndoth: f32, alpha: f32) -> f32 {
    let a2 = alpha * alpha;
    let denom = ndoth * ndoth * (a2 - 1.0) + 1.0;
    let d2 = denom * denom;
    return select(1.0, a2 / d2, a2 != d2);
}

// The scalar specular term: D x 0.5 / (2 n.v + alpha) — the shader's visibility approximation
// — minus a tiny offset that zeroes the lobe's far tail, clamped at 20.
fn hgrp_spec_term(d: f32, alpha: f32, ndotv: f32) -> f32 {
    return clamp(d * (0.5 / (2.0 * ndotv + alpha + 1e-4)) - 6.1e-5, 0.0, 20.0);
}

// Shadow-side attenuation shared by the specular and the IBL: (0.5 + 0.5 w2)(P0.z + (1 - P0.z) w2),
// a highlight in shadow keeps 40% of its strength.
fn hgrp_shade_spec(w2: f32) -> f32 {
    let shadow_mul = scene_lighting.char_light_params.z;
    let spec_mul = scene_lighting.char_light_params.y;
    return (0.5 * w2 + 0.5) * mix(shadow_mul, 1.0, w2) * spec_mul;
}

// --- Clear coat (_CLEARCOAT, hgrp-shading-model §1.14) ----------------------------------------------

// A second specular layer over the base: its own normal (vertex or mapped), F0, roughness and
// coverage mask. Every variant's shading carries one — the punctual loop reads it — and a
// material without the coat carries hgrp_no_clear_coat, whose zero mask makes every term below
// the identity.
struct HGRPClearCoat {
    mask: f32,
    f0: vec3<f32>,
    normal: vec3<f32>,
    // GGX alpha = max((1 - smoothness)^2, 1/128), and the roughness 1 - smoothness the
    // environment BRDF reads
    alpha: f32,
    roughness: f32,
    // 1 where the spec ramp colors the base highlight, 0 on a coated material: the coat takes
    // the ramp for its own F0 and the base highlight keeps the plain F0 (a per-material switch,
    // not the per-pixel mask)
    base_spec_ramp: f32,
}

fn hgrp_no_clear_coat(n: vec3<f32>) -> HGRPClearCoat {
    return HGRPClearCoat(0.0, vec3<f32>(0.0), n, 1.0, 1.0, 1.0);
}

// The coat's Fresnel toward the half vector h, already weighted by the mask: what the coat
// reflects, and therefore what it takes from the layers under it.
fn hgrp_clear_coat_fresnel(cc: HGRPClearCoat, view_dir: vec3<f32>, h: vec3<f32>) -> vec3<f32> {
    let w = pow(1.0 - clamp(dot(view_dir, h), 0.0, 1.0), 5.0);
    return (cc.f0 * (1.0 - w) + vec3<f32>(w)) * cc.mask;
}

// The coat's highlight toward h: Fresnel x GGX D x the shader's visibility approximation,
// clamped at 20 — the base lobe's form on the coat normal, with the Fresnel inside the clamp.
fn hgrp_clear_coat_lobe(cc: HGRPClearCoat, fresnel: vec3<f32>, view_dir: vec3<f32>, h: vec3<f32>) -> vec3<f32> {
    let nv = clamp(dot(cc.normal, view_dir), 0.0, 1.0);
    let d = hgrp_ggx_d(dot(cc.normal, h), cc.alpha);
    return clamp(fresnel * d * (0.5 / (2.0 * nv + cc.alpha + 1e-4)), vec3<f32>(0.0), vec3<f32>(20.0));
}

// --- Anisotropy (_ANISOTROPY_SPECULAR_ON, hgrp-shading-model §1.15) ---------------------------------

// The tangent frame the highlight stretches along and the material's anisotropy terms. On an
// anisotropic material the surface map's G stops being the specular amount: it weights the
// stretch, the second lobe and the dielectric F0 scale instead. hgrp_no_anisotropy is the
// identity — a zero stretch turns the anisotropic D into the isotropic one exactly.
struct HGRPAnisotropy {
    t: vec3<f32>,
    b: vec3<f32>,
    // Signed stretch of the main lobe (+ along t, - along b): _AnisotropyDirectionMain x G
    main: f32,
    // The second lobe's stretch, and how far its half vector leans toward the view
    additional: f32,
    offset: f32,
    // The second lobe's color over F0: _AnisotropyColorAdditional x G, black without the subsystem
    extra_color: vec3<f32>,
    // Dielectric F0 = 0.04 x this: G, or lerp(1, _AnisotropyIntensityMultiplier, G)
    dielectric: f32,
    // 1 where a rig light's roughness override reaches the D term (isotropic materials), 0 where
    // D keeps the material's stretched alphas and the override reaches the visibility only
    d_bias: f32,
}

fn hgrp_no_anisotropy(n: vec3<f32>, g: f32) -> HGRPAnisotropy {
    let up = select(vec3<f32>(0.0, 1.0, 0.0), vec3<f32>(1.0, 0.0, 0.0), abs(n.y) > 0.99);
    let t = normalize(cross(up, n));
    return HGRPAnisotropy(t, cross(n, t), 0.0, 0.0, 0.0, vec3<f32>(0.0), g, 1.0);
}

// GGX D stretched along the tangent frame (HDRP's D_GGXAniso without 1/pi), at = (1 + s) alpha
// and ab = (1 - s) alpha, with the same divide guard as hgrp_ggx_d.
fn hgrp_aniso_ggx_d(an: HGRPAnisotropy, stretch: f32, n: vec3<f32>, h: vec3<f32>, alpha: f32) -> f32 {
    let at = (1.0 + stretch) * alpha;
    let ab = (1.0 - stretch) * alpha;
    let atb = at * ab;
    let v = vec3<f32>(ab * dot(an.t, h), at * dot(an.b, h), atb * dot(n, h));
    let v2 = dot(v, v);
    let num = atb * atb * atb;
    let den = v2 * v2;
    return select(1.0, num / den, num != den);
}

// The second anisotropic lobe toward the key light: its half vector leans toward the view by
// the offset, its D uses the additional stretch, and it has no visibility term and no ramp.
fn hgrp_aniso_second_lobe(
    an: HGRPAnisotropy,
    f0: vec3<f32>,
    n: vec3<f32>,
    h: vec3<f32>,
    view_dir: vec3<f32>,
    alpha: f32,
) -> vec3<f32> {
    let h2 = normalize(h + view_dir * an.offset);
    return f0 * an.extra_color * clamp(hgrp_aniso_ggx_d(an, an.additional, n, h2, alpha), 0.0, 20.0);
}

// The normal the environment reflects off: bent toward the stretch direction by |stretch|
fn hgrp_aniso_reflect_normal(an: HGRPAnisotropy, n: vec3<f32>, view_dir: vec3<f32>) -> vec3<f32> {
    let along = select(an.t, an.b, an.main > 0.0);
    let bent = mix(n, cross(cross(along, view_dir), along), abs(an.main));
    return bent * inverseSqrt(max(6.1035e-5, dot(bent, bent)));
}

// --- VFX color adjustment (_EnableVFXColorAdjustment, hgrp-shading-model §1.21) ---------------------

// The standard shader's last step before exposure, behind a runtime switch: saturation about the
// luminance, contrast about 0.5, brightness, a blend toward _ColorAdjustmentColorBlend by its a,
// plus a rim of _ColorAdjustmentRimColor where the surface turns from the view.
fn hgrp_color_adjust(color: vec3<f32>, n: vec3<f32>, view_dir: vec3<f32>) -> vec3<f32> {
    let m = hgrp_material;
    let luma = hgrp_luma(color);
    let graded = mix(vec3<f32>(0.5), mix(vec3<f32>(luma), color, m.color_adjustment_saturation), m.color_adjustment_contrast) *
        m.color_adjustment_brightness;
    let blended = mix(graded, m.color_adjustment_blend.rgb, m.color_adjustment_blend.a);
    let rim = smoothstep(1.0 - m.rim_width, 1.0, 1.0 - clamp(dot(view_dir, n), 0.0, 1.0));
    let adjusted = blended + m.rim_color.rgb * rim * m.rim_intensity;
    return select(color, adjusted, m.color_adjustment > 0.5);
}

// --- Image-based lighting (§1.10) ----------------------------------------------------------

// The ambient tint of the probe path (§1.4): the hue of the
// irradiance along n at value 1, its saturation capped — at 0.7 for warm hues, 0.35 for cool
// ones, and by the irradiance's own brightness — then rescaled by 2 / (2 - s) so a saturated
// tint does not darken. Every variant's hemisphere ambient and the IBL multiply it.
fn hgrp_ambient_tint(n: vec3<f32>) -> vec3<f32> {
    let c = env_irradiance(n);
    let k = select(vec4<f32>(c.b, c.g, -1.0, 2.0 / 3.0), vec4<f32>(c.g, c.b, 0.0, -1.0 / 3.0), c.b <= c.g);
    let q = select(vec4<f32>(k.x, k.y, k.w, c.r), vec4<f32>(c.r, k.y, k.z, k.x), k.x <= c.r);
    let chroma = q.x - min(q.w, q.y);
    let hue = fract(abs(q.z + (q.w - q.y) / (6.0 * chroma + 1e-4)));
    let saturation = min(
        chroma / (q.x + 1e-4),
        mix(0.7, 0.35, smoothstep(0.45, 0.35, abs(hue - 0.5))) * clamp(q.x, 0.0, 1.0),
    );
    let rgb = clamp(abs(fract(vec3<f32>(hue) + vec3<f32>(1.0, 2.0 / 3.0, 1.0 / 3.0)) * 6.0 - 3.0) - 1.0, vec3<f32>(0.0), vec3<f32>(1.0));
    return mix(vec3<f32>(1.0), rgb, saturation) * (2.0 / (2.0 - saturation));
}

// IBL specular for every material, weighted by its F0 (metal reflects its albedo, a dielectric
// 4% x its specular amount): cube x (F0 A + B) x (1 + F0 (1 - E) / E) — the last factor is the
// multiple-scattering energy compensation, E = A + B — x the environment intensity clamped to
// [0.5, 1.5] x P0.w x the shadow-side floor lerp(P0.z, 1, w2) x the ambient tint. The
// _SpecRampIridescentMode blend of F0 with the spec ramp is left out: the parameter is 0 in
// every preset (param ledger).
fn hgrp_ibl(
    f0: vec3<f32>,
    roughness: f32,
    ndotv: f32,
    // What the cubemap returns along the reflection: the caller resolves it through the
    // hgrp_env_radiance hook, which only material permutations declare — this library is also
    // included by the outline pass, so it must not call a hook itself
    cube: vec3<f32>,
    w2: f32,
    ambient_tint: vec3<f32>,
) -> vec3<f32> {
    let ab = env_brdf(ndotv, roughness);
    let e = ab.x + ab.y;
    let brdf = (f0 * ab.x + vec3<f32>(ab.y)) * (vec3<f32>(1.0) + f0 * ((1.0 - e) / e));
    let env_intensity = clamp(scene_lighting.light_color.w, 0.5, 1.5);
    let p0 = HGRP_CHARACTER_PARAMS0;
    let shadow_mul = scene_lighting.char_light_params.z;
    let tint = mix(ambient_tint, scene_lighting.char_shadow_tint.rgb, scene_lighting.char_shadow_tint.w);
    return cube * brdf * (env_intensity * p0.w * mix(shadow_mul, 1.0, w2)) * tint;
}

// HGRP diffuse ramps are 256x1 LUTs; sample half a texel away from the edges so clamp
// addressing doesn't bleed the outermost texels.
fn hgrp_ramp_inset(u: f32) -> f32 {
    return clamp(u, 1.0 / 512.0, 1.0 - 1.0 / 512.0);
}

