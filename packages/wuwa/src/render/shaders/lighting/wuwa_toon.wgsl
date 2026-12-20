// Kuro's toon shading (MSM_ToonCommon / ToonHair / ToonFace) as one forward pass. In the game the
// base pass writes the GBuffer (base color, shadow color, the "LitFunc" lit term) and a global
// deferred pass, which the 3.6 shader dump does not hold, combines them with the character light.
// The base-pass terms below follow the dump's PS (M_Char_Com permutations); the combine follows
// the WWToon reading of the deferred pass, reduced to its toon core: base x lerp(shadow color,
// 1, lit) under the key light. Formulas and the guessed parameters: kb
// design/wuwa-assets/material-contract.md.

const WUWA_LUMA: vec3<f32> = vec3<f32>(0.3, 0.59, 0.11);

// The key light as the material sees it: LightOffset_Pitch (degrees, its sign ignored, under half a
// degree none) lowers it toward the horizon at the same yaw, the whole way at 45. The cast shadow
// and the head's light keep the scene's direction.
fn wuwa_key_light() -> vec3<f32> {
    let l = key_light_dir();
    let pitch = abs(wuwa_material.light_offset_pitch);
    let flat_length = length(l.xz);
    if pitch < 0.5 || flat_length < 1e-4 {
        return l;
    }
    let level = vec3<f32>(l.x / flat_length, 0.0, l.z / flat_length);
    return normalize(mix(l, level, clamp(pitch / 45.0, 0.0, 1.0)));
}

fn wuwa_smooth01(x: f32) -> f32 {
    return x * x * (3.0 - 2.0 * x);
}

fn wuwa_desaturate(color: vec3<f32>, amount: f32) -> vec3<f32> {
    return mix(color, vec3<f32>(dot(color, WUWA_LUMA)), amount);
}

// Skin: a band of the skin channel (at or above 0.9 is skin) where UseSkinMask_DYN is on, else
// DefaultSkinFactor. The channel is TypeMask.x with UseTypeMask, vertex color R on hair and
// wherever UseTypeMask is off.
fn wuwa_skin_factor(vertex_color: vec4<f32>, uv: vec2<f32>, from_type_mask: bool) -> f32 {
    let type_mask = textureSample(type_mask_tex, type_mask_tex_sampler, uv).x;
    let channel = select(vertex_color.r, type_mask, from_type_mask);
    let banded = select(0.0, 1.0, channel >= 0.9);
    return select(wuwa_material.default_skin_factor, banded, wuwa_material.use_skin_mask >= 0.5);
}

// Normal_Roughness_Metallic.xy is a tangent-space normal's xy, scaled by NormalStrength and
// added to the vertex normal (the dump's base pass does not rebuild z)
fn wuwa_shading_normal(n: vec3<f32>, t: vec3<f32>, b: vec3<f32>, uv: vec2<f32>) -> vec3<f32> {
    let n0 = normalize(n);
    if wuwa_material.use_normal_map < 0.5 {
        return n0;
    }
    let xy = (textureSample(normal_tex, normal_tex_sampler, uv).xy * 2.0 - vec2<f32>(1.0)) *
        wuwa_material.normal_strength;
    return normalize(t * xy.x + b * xy.y + n0);
}

// MaskTex: x specular mask, y shadow offset / occlusion, z shadow-color switch, w emission mask.
// With UseToonMask off the mask is neutral.
fn wuwa_toon_mask(uv: vec2<f32>) -> vec4<f32> {
    if wuwa_material.use_toon_mask < 0.5 {
        return vec4<f32>(0.0, 1.0, 1.0, 0.0);
    }
    return textureSample(mask_tex, mask_tex_sampler, uv);
}

// MainTex x BaseColorTint, tinted toward SkinColor on skin
fn wuwa_base_color(main: vec4<f32>, skin: f32) -> vec3<f32> {
    return main.rgb * wuwa_material.base_color_tint.rgb *
        mix(vec3<f32>(1.0), wuwa_material.skin_color.rgb, skin);
}

// The toon specular: where the mask exceeds 1 - n.v, a highlight of SpecStrength x n.v
fn wuwa_toon_specular(n: vec3<f32>, view_dir: vec3<f32>, mask_x: f32) -> f32 {
    let ndv = clamp(dot(n, view_dir), 0.0, 1.0);
    let shape = (ndv - 1.0 + min(max(1.0 - ndv, mask_x), 1.0)) / max(ndv, 1e-4);
    return ndv * wuwa_material.spec_strength * shape;
}

// The base pass's shading inputs: the biased half-Lambert term the ramp and the lit term read,
// and the occlusion the mask's y gives
struct WuwaToonTerms {
    half_lambert: f32,
    occlusion: f32,
    // The terminator's centre: ShadowProcess, moved by the view on cloth (wuwa_view_terminator)
    process: f32,
    // ... and its half width
    width: f32,
}

fn wuwa_toon_terms(n: vec3<f32>, l: vec3<f32>, mask_y: f32) -> WuwaToonTerms {
    let process = wuwa_material.solid_shadow_process;
    let ramp = wuwa_smooth01(clamp((mask_y - process) / max(1.0 - process, 1e-4), 0.0, 1.0)) *
        wuwa_material.shadow_offset_adjust;
    let offset = select(
        pow(ramp, wuwa_material.shadow_offset_power) * wuwa_material.mask_shadow_offset_strength,
        0.0,
        ramp <= 2.98e-8,
    );
    var terms: WuwaToonTerms;
    terms.half_lambert = dot(n, l) * 0.5 + 0.5 + offset;
    terms.occlusion = min(mask_y, process) / max(process, 1e-4);
    terms.process = wuwa_material.shadow_process;
    terms.width = wuwa_material.shadow_width;
    return terms;
}

// The shadow mask MainTex's alpha carries below DecodeShadowThreshold where UseMainTexA is on
// (the alpha's upper band is the emission mask); the toon mask's y elsewhere
fn wuwa_shadow_mask(main_alpha: f32, mask_y: f32) -> f32 {
    let threshold = max(wuwa_material.decode_shadow_threshold, 1e-4);
    let decoded = min(max(main_alpha * wuwa_material.opacity_intensity, 0.0), threshold) / threshold;
    return select(mask_y, decoded, wuwa_material.use_main_tex_alpha_emission >= 0.5);
}

// ToonCommon's view-dependent terminator (UseVDLShadowoffset, PS_COM:654-655): toward grazing
// views the centre moves by FrontShadowProcessOffset when the camera looks along the light and
// by BackShadowProcessOffset against it; the light-view term fades as the view turns vertical
fn wuwa_view_terminator(terms: WuwaToonTerms, n: vec3<f32>, l: vec3<f32>, v: vec3<f32>) -> WuwaToonTerms {
    var out = terms;
    if wuwa_material.use_view_shadow_offset < 0.5 {
        return out;
    }
    let facing = (dot(l, v) * (1.0 - abs(v.y)) + 1.0) * 0.5;
    let offset = mix(
        wuwa_material.back_shadow_process_offset,
        wuwa_material.front_shadow_process_offset,
        facing,
    );
    out.process = offset * (1.0 - clamp(dot(n, v), 0.0, 1.0)) + wuwa_material.shadow_process;
    return out;
}

// The shadow color: SubsurfaceColor (SkinSubsurfaceColor on skin), pulled toward the ramp's
// texel by RampInt. The ramp's u is the half-Lambert term, held under SolidShadow_RampPosition
// where the texel is occluded; its v the material's row (RampPosition), 0.1 on skin.
fn wuwa_ramp_texel(ramp_u: f32, skin: f32) -> vec3<f32> {
    return wuwa_ramp_at(ramp_u, mix(wuwa_material.ramp_position, 0.1, skin));
}

// The rows of a ramp are unrelated colors a few texels high: a mip below the first blends them
fn wuwa_ramp_at(ramp_u: f32, row: f32) -> vec3<f32> {
    let uv = vec2<f32>(clamp(ramp_u, 0.0, 1.0), row);
    return textureSampleLevel(ramp_tex, ramp_tex_sampler, uv, 0.0).rgb;
}

// How far the ramp's texel replaces the shadow color (and, by half, the lit albedo): TypeMask.y
// with UseRampMask (a material without a TypeMask reads black: no ramp), RampInt elsewhere
fn wuwa_ramp_weight(uv: vec2<f32>) -> f32 {
    let type_mask = textureSample(type_mask_tex, type_mask_tex_sampler, uv).y;
    return select(wuwa_material.ramp_int, type_mask, wuwa_material.use_ramp_mask >= 0.5);
}

// How much of the texel's lit albedo takes the ramp: all of it with UseAllRampColor, its skin
// with UseSkinAllRampColor, none elsewhere
fn wuwa_lit_ramp_coverage(skin: f32) -> f32 {
    return max(wuwa_material.use_all_ramp_color, wuwa_material.use_skin_all_ramp_color * skin);
}

fn wuwa_shadow_color(ramp_u: f32, skin: f32, weight: f32) -> vec3<f32> {
    let base = mix(
        wuwa_material.subsurface_color.rgb,
        wuwa_material.skin_subsurface_color.rgb,
        skin,
    );
    var color = base;
    if wuwa_material.use_ramp >= 0.5 {
        color = mix(base, wuwa_ramp_texel(ramp_u, skin), weight);
    }
    return wuwa_desaturate(color, wuwa_material.desaturation);
}

// The albedo the combine lights (GBufferC): the base color pulled toward the same ramp texel by
// half of `weight`. The base pass writes lerp(base, 0.5 x (2 base + k (ramp - base)), coverage),
// so callers pass the ramp's weight x wuwa_lit_ramp_coverage. The deferred pass reads it back as is, so the half is a blend weight, not an encoding. `base` comes
// desaturated, so the ramp is too.
fn wuwa_lit_albedo(base: vec3<f32>, ramp_u: f32, skin: f32, weight: f32) -> vec3<f32> {
    // Not branching on `weight`: it is sampled, and textureSample needs uniform control flow
    if wuwa_material.use_ramp < 0.5 {
        return base;
    }
    let ramp = wuwa_desaturate(wuwa_ramp_texel(ramp_u, skin), wuwa_material.desaturation);
    return mix(base, ramp, weight * 0.5);
}

// The dump's preshader constant f_1848 is ShadowProcess, so the terminator lands on the ramp's
// middle whatever ShadowProcess is (the 2.4.0 capture subtracts the same centre)
fn wuwa_ramp_u(terms: WuwaToonTerms) -> f32 {
    let solid = min(max(terms.half_lambert, 0.0), wuwa_material.solid_shadow_ramp_position);
    return mix(solid, terms.half_lambert, terms.occlusion) + 0.5 - terms.process;
}

// The GBuffer's LitFunc: 0.5 + 0.5 x the occlusion's top band x smoothstep about ShadowProcess,
// darkened by SolidShadowStrength where occluded. The preshader constants of the dump are
// ShadowProcess -+ ShadowWidth (f_1872, f_1868) and 1 - SolidShadowWidth and SolidShadowWidth
// (f_1880, f_1888), as the 2.4.0 capture's material buffer shows them.
fn wuwa_lit_func(terms: WuwaToonTerms) -> f32 {
    return (wuwa_lit_edge(terms) * 0.5 + 0.5) *
        (1.0 + (terms.occlusion - 1.0) * wuwa_material.solid_shadow_strength);
}

// The base pass's own lit term before the GBuffer packs it: the smoothstep about ShadowProcess
// under the occlusion's top band. The PBR block switches its specular and matcap on it (>= 0.4).
fn wuwa_lit_edge(terms: WuwaToonTerms) -> f32 {
    let lo = terms.process - terms.width;
    let hi = terms.process + terms.width;
    let edge = wuwa_smooth01(clamp((terms.half_lambert - lo) / max(hi - lo, 1e-4), 0.0, 1.0));
    let band = max(wuwa_material.solid_shadow_width, 1e-4);
    let open = clamp((terms.occlusion - (1.0 - band)) / band, 0.0, 1.0);
    return open * edge;
}

// M_CharV2_Com's LitFunc occlusion: the occluded band is replaced by a backlight term, the light
// and the view facing each other across the horizontal plane
fn wuwa_backlit_occlusion(solid: f32, l: vec3<f32>, v: vec3<f32>) -> f32 {
    let flat_l = vec2<f32>(l.x, l.z);
    let flat_v = vec2<f32>(v.x, v.z);
    let against = (clamp(
        dot(flat_l / max(length(flat_l), 1e-4), flat_v / max(length(flat_v), 1e-4)),
        -1.0,
        -0.25,
    ) + 1.0) * 1.3333334;
    return against * against * (1.0 - solid) + solid;
}

// The lit term as the deferred pass reads LitFunc back: smoothstep of (2 LitFunc - 1)
fn wuwa_lit_from_terms(terms: WuwaToonTerms) -> f32 {
    return wuwa_lit_from_func(wuwa_lit_func(terms));
}

// The deferred pass's darkening of the ambient where LitFunc falls under one half (occluded
// texels): 0.7 + 0.3 x smoothstep(2 LitFunc)
fn wuwa_ambient_occlusion(terms: WuwaToonTerms) -> f32 {
    return wuwa_ambient_from_func(wuwa_lit_func(terms));
}

fn wuwa_ambient_from_func(lit_func: f32) -> f32 {
    return 0.7 + 0.3 * wuwa_smooth01(clamp(lit_func * 2.0, 0.0, 1.0));
}

fn wuwa_lit_from_func(lit_func: f32) -> f32 {
    return wuwa_smooth01(clamp(lit_func * 2.0 - 1.0, 0.0, 1.0));
}

// The deferred toon pass's combine (WWToonChara's main light; wuwa kb design/render-pipeline/
// lighting.md §4.2). `lit` is the toon terminator the base pass drew and `shadow` the cast shadow's
// visibility (1 unshadowed). The two are separate: a cast shadow leaves the terminator where it is
// and only dims, by CastShadowWeight, toward a floor that keeps 0.4 of the key light on lit texels.
// The lit side is the albedo under the key light; the shade side the character's flat ambient
// color (not the scene's irradiance) plus a share of the key light through the shadow color. The
// light's values are the calibration block's (render/calibration.ts).
fn wuwa_toon_combine(
    albedo: vec3<f32>,
    shadow_color: vec3<f32>,
    lit: f32,
    shadow: f32,
    ambient_occlusion: f32,
) -> vec3<f32> {
    return wuwa_toon_combine_through(albedo, shadow_color, lit, shadow, ambient_occlusion, 0.0);
}

// ... with light coming through the surface (wuwa_cloth_transmission): outside the cast shadow it
// raises the shade side's share of the key light, up to elevenfold
fn wuwa_toon_combine_through(
    albedo: vec3<f32>,
    shadow_color: vec3<f32>,
    lit: f32,
    shadow: f32,
    ambient_occlusion: f32,
    transmission: f32,
) -> vec3<f32> {
    let light = scene_lighting.light_color.rgb * wuwa_material.character_light;
    let ambient = wuwa_material.character_ambient * wuwa_material.ambient_intensity;
    let open = mix(1.0, shadow, wuwa_material.cast_shadow_weight);
    let through = mix(0.2 * ambient, light * wuwa_material.shadow_light_share, open) * shadow_color;
    let shade = ambient * ambient_occlusion;
    let dark = through + mix(shade, light, 0.4 * lit);
    let bright = mix(shade + through * (1.0 + 10.0 * shadow * transmission), light, lit);
    return albedo * mix(dark, bright, open);
}

// The material's object frame in world space: the model matrix, composed with the posed frame of
// the head joint for the face (wuwa_material.object_frame_joint, -1 for the model's own). A
// palette entry maps bind-pose model space to posed model space, so the bind pose's axes (the
// character faces +Z, Y up) come out as the posed head's.
fn wuwa_object_to_world() -> mat3x3<f32> {
    let model = mat3x3<f32>(
        mvp.model_matrix[0].xyz,
        mvp.model_matrix[1].xyz,
        mvp.model_matrix[2].xyz,
    );
    let joint = i32(wuwa_material.object_frame_joint);
    if joint < 0 {
        return model;
    }
    let palette = joint_matrices[u32(joint)];
    return model * mat3x3<f32>(palette[0].xyz, palette[1].xyz, palette[2].xyz);
}

// The key light in the head's horizontal plane: x along the head's +X side, y its forward
fn wuwa_head_light(l: vec3<f32>) -> vec2<f32> {
    let frame = wuwa_object_to_world();
    let side = normalize(frame[0]);
    let up = normalize(frame[1]);
    let forward = normalize(frame[2]);
    let flat_l = l - up * dot(l, up);
    let len = length(flat_l);
    if len < 1e-4 {
        return vec2<f32>(0.0, 1.0);
    }
    return vec2<f32>(dot(side, flat_l), dot(forward, flat_l)) / len;
}

// The face SDF (MaskTex on a face and an eye) at the face's uv; light from the head's +X side
// reads the map mirrored
fn wuwa_face_sdf(uv: vec2<f32>, head: vec2<f32>) -> vec4<f32> {
    let u = select(uv.x, 1.0 - uv.x, head.x > 0.0);
    return textureSample(mask_tex, mask_tex_sampler, vec2<f32>(u, uv.y));
}

// The face's terminator: the map's x and w averaged, against the light's turn about the head
// (straight ahead lights the whole face, side-on half of it, from behind none). The sum stands
// where the half-Lambert stands on cloth, with the same ShadowWidth about ShadowProcess.
fn wuwa_face_sdf_lit(sdf: vec4<f32>, head: vec2<f32>, width: f32) -> f32 {
    let level = 0.5 * (0.5 * (sdf.x + sdf.w) + 0.5 + 0.5 * head.y);
    let w = max(width, 1e-4);
    return wuwa_smooth01(
        clamp((level - wuwa_material.shadow_process + w) / (2.0 * w), 0.0, 1.0),
    );
}

// Masked materials clip at OpacityMaskClipValue on MainTex's alpha
fn wuwa_alpha_clip(alpha: f32) {
    if wuwa_material.alpha_cutoff > 0.0 && alpha < wuwa_material.alpha_cutoff {
        discard;
    }
}
