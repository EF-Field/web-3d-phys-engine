// M_Char_Com's PBR block (UsePBR) and its emission, as the 3.6 dump's ToonCommon base pass computes
// them (MI_R2T1JinxiMd10011Down, PS_COM:672-749, 700-717). The block replaces the base color with
// a toon Blinn specular, UE's mobile EnvBRDF approximation at N.V = 1 and a view-space matcap of
// four roughness levels; a metal's specular also glows. Formulas: wuwa kb
// design/render-pipeline/base-pass.md §3.2.

const WUWA_INV_TWO_PI: f32 = 0.15915494;

struct WuwaPbr {
    color: vec3<f32>,
    // The metal's specular, added to the emission (GBuffer RT0)
    emission: vec3<f32>,
}

// The matcap's uv: the view-space normal against the view ray, perspective-corrected. UE's view
// space has z forward and the engine's z backward, so z flips both in P and in N.
fn wuwa_matcap_uv(n: vec3<f32>, world_position: vec3<f32>) -> vec2<f32> {
    let p = normalize((mvp.view_matrix * vec4<f32>(world_position, 1.0)).xyz);
    let nv = (mvp.view_matrix * vec4<f32>(n, 0.0)).xyz;
    return vec2<f32>(p.x * nv.z - p.z * nv.x, p.z * nv.y - p.y * nv.z) * 0.5 + vec2<f32>(0.5);
}

// `albedo` is MainTex x BaseColorTint tinted toward SkinColor; `lit_edge` the base pass's lit term
// (wuwa_lit_edge); `type_id` TypeMask.x
fn wuwa_com_pbr(
    albedo: vec3<f32>,
    n: vec3<f32>,
    view_dir: vec3<f32>,
    l: vec3<f32>,
    world_position: vec3<f32>,
    uv: vec2<f32>,
    skin: f32,
    type_id: f32,
    lit_edge: f32,
) -> WuwaPbr {
    // Sampled ahead of every branch: textureSample needs uniform control flow
    let nrm = textureSample(normal_tex, normal_tex_sampler, uv);
    let mc = textureSample(matcap_tex, matcap_tex_sampler, wuwa_matcap_uv(n, world_position));

    var out: WuwaPbr;
    out.color = albedo;
    out.emission = vec3<f32>(0.0);
    let scalars = wuwa_material.surface_scalars;
    let metal = select(nrm.z * wuwa_material.metallic_intensity, scalars.z, scalars.x >= 0.5);
    let rough = select(nrm.w * wuwa_material.roughness_intensity, scalars.y, scalars.x >= 0.5);
    if wuwa_material.use_pbr < 0.5 || 1.0 - rough < 0.01 {
        return out;
    }
    let is_metal = metal >= 0.85;
    let is_lit = lit_edge >= 0.4;

    // In the shade a non-metal's highlight comes from the light mirrored about the up axis, a
    // backlight that keeps the cloth from going flat (UE flips the light's x and y, z up)
    let l_spec = select(vec3<f32>(-l.x, l.y, -l.z), l, is_lit || is_metal);
    let ndh = clamp(dot(n, normalize(view_dir + l_spec)), 0.0, 1.0);
    let rough_curve = select(pow(rough, 0.1), 0.0, rough <= 2.98e-8);
    let gloss = mix(1000.0, 1.0, rough_curve);
    let power = select(wuwa_material.specular_power, wuwa_material.metal_specular_power, is_metal);
    let blinn = power * pow(ndh, gloss) * (power + 2.0) * WUWA_INV_TWO_PI;
    let spec = wuwa_smooth01(clamp((blinn - 0.6) / 1.2, 0.0, 1.0)) *
        mix(0.1, 20.0, 1.0 - rough_curve);

    let f0 = mix(vec3<f32>(0.08 * (0.5 + 0.5 * metal)), albedo, metal);
    let a004 = min((1.0 - rough) * (1.0 - rough), 0.0016086) * (1.0 - rough) +
        (0.0425 - 0.0275 * rough);
    let env_brdf = f0 * (1.04 - 0.572 * rough - 1.04 * a004) +
        vec3<f32>(clamp(50.0 * f0.g, 0.0, 1.0) * (1.04 * a004 + 0.022 * rough - 0.04));

    // The matcap's four channels are four roughness levels, r smoothest
    let level = mix(
        mix(mix(mc.r, mc.g, clamp(3.0 * rough, 0.0, 1.0)), mc.b, clamp(3.0 * rough - 1.0, 0.0, 1.0)),
        mc.a,
        clamp(3.0 * rough - 2.0, 0.0, 1.0),
    );
    let metal_matcap = select(
        wuwa_material.metal_matcap_back,
        wuwa_material.metal_matcap_int,
        is_lit,
    );
    let matcap = level * select(wuwa_material.matcap_int, metal_matcap, is_metal);

    // Skin, and with 使用PBRMask the TypeMask band [0.5, 0.9], take none of it
    let band = select(0.0, 1.0, type_id >= 0.5 && type_id <= 0.9 && wuwa_material.use_pbr_mask >= 0.5);
    let pbr_mask = 1.0 - max(band, skin);
    let k = wuwa_material.pbr_rate;
    let shaded = env_brdf * k * matcap + f0 * k * spec + albedo * (1.0 - k * metal);
    out.color = mix(albedo, shaded, pbr_mask);
    if is_metal {
        out.emission = pbr_mask * wuwa_material.metal_emission_strength * spec * f0 * k;
    }
    return out;
}

// The emission of an emission mask: EmissionColor over the albedo, or alone with
// UseAlphaBlendMode; with UseBreathLight the part
// of the mask above EmissionBreathThreshold breathes, BreatheStrength x (cos(t x
// BreatheFrequency) + BreathePropotion) x EmissionStrength (a constant at frequency 0)
fn wuwa_emission(albedo: vec3<f32>, mask: f32) -> vec3<f32> {
    let e = mix(albedo, vec3<f32>(1.0), wuwa_material.emission_flat) * mask *
        wuwa_material.emission_color.rgb;
    let breath = wuwa_material.breathe_strength *
        (cos(time_data.time * wuwa_material.breathe_frequency) + wuwa_material.breathe_proportion) *
        wuwa_material.emission_strength;
    let breathes = wuwa_material.use_breath_light >= 0.5 &&
        mask > wuwa_material.emission_breath_threshold;
    return select(e, e * breath, breathes);
}
