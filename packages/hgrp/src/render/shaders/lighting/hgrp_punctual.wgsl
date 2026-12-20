// The character light rig's additional lights (hgrp-shading-model.md §1.11): the point
// and spot lights of a character's Character Info rig, each shading through one of four
// "character light type" formulas rather than as a physical light. Cloth, skin, hair and eye
// share the same loop.
//
// What is left out, with the reason: the light's culling box and cookie (their data is a packed
// half-float matrix no export carries), the shadow map (we have none — the loop's own
// no-shadow-map fallback stands in), the light-binning tile lookup (we walk the rig instead)
// and the line/area light branch (every light in the rig is `shape 0`, punctual).
//
// A light's shading rows are the family's (render/lights.ts): shading0 = (falloff exponent, type,
// specular multiplier, -), shading1 = the type's parameter row.

const HGRP_LIGHT_DIFFUSE: f32 = 0.0;
const HGRP_LIGHT_RAMP: f32 = 1.0;
const HGRP_LIGHT_SPECULAR: f32 = 2.0;
const HGRP_LIGHT_RIM: f32 = 3.0;
const HGRP_LIGHT_FOG: f32 = 4.0;

// What a variant's shading hands the loop. The diffuse tiers and the specular color are the
// ones the key light already read, so an additional light differs from it only in light(N).
struct HGRPPunctualInputs {
    world_position: vec3<f32>,
    // The shading normal: the ramp coordinate and the rim read it
    n: vec3<f32>,
    // The normal the GGX lobe reads: the rain's drops tilt it on wet cloth, and only it
    // elsewhere it is n
    spec_n: vec3<f32>,
    // The geometric normal, which only the fog light's directional falloff reads
    geom_n: vec3<f32>,
    view_dir: vec3<f32>,
    ndotv: f32,
    // The shade blend (col') — the diffuse color a lighting-type light multiplies
    col: vec3<f32>,
    albedo_d: vec3<f32>,
    shadow_d: vec3<f32>,
    // F0 x the spec ramp color, as the GGX lobe of the key light uses it
    spec_color: vec3<f32>,
    // GGX alpha = max(roughness^2, 1/128), and the roughness the type-2 gate compares
    ggx_alpha: f32,
    roughness: f32,
    metallic: f32,
    // The clear coat adds its own lobe under every light, without taking from the base
    // (hgrp-shading-model §1.14); hgrp_no_clear_coat where the material has none
    clear_coat: HGRPClearCoat,
    // The anisotropic frame stretches every light's D (hgrp-shading-model §1.15); hgrp_no_anisotropy
    // where the material has none
    anisotropy: HGRPAnisotropy,
}

// Distance falloff. A negative exponent (1372 of the roster's 1634 lights) selects the URP
// curve — rangeless 1/(d^2+1) shaped by a range window — and a non-negative one the
// exponential window the fog lights use.
fn hgrp_punctual_falloff(dist2: f32, range: f32, exponent: f32) -> f32 {
    let ratio = dist2 / max(range * range, 1e-6);
    if exponent < 0.0 {
        let window = clamp(1.0 - ratio * ratio, 0.0, 1.0);
        return (window * window) / (dist2 + 1.0);
    }
    return pow(clamp(1.0 - ratio, 0.0, 1.0), exponent);
}

// What every light of the rig reads of the point it lights, apart from the fragment's colors.
struct HGRPRigPoint {
    world_position: vec3<f32>,
    n: vec3<f32>,
    geom_n: vec3<f32>,
    view_dir: vec3<f32>,
    roughness: f32,
    metallic: f32,
    ggx_alpha: f32,
    nv_abs: f32,
    from_center: vec3<f32>,
    cam: vec3<f32>,
    inv_scale2: f32,
}

// One light at a point, as what it does to the colors a fragment brings: `fog` lerps everything
// shaded so far to `added`; otherwise the light adds col x the shade blend, shadow_tier and
// albedo_tier x its two tiers, `added`, and spec x (the GGX lobe toward h x the specular color).
// Affine in those colors, so the sum can be taken per fragment (hgrp_punctual_lights) or
// interpolated from the vertices (lighting/hgrp_vertex_light.wgsl).
struct HGRPRigLight {
    fog: f32,
    col: vec3<f32>,
    shadow_tier: vec3<f32>,
    albedo_tier: vec3<f32>,
    added: vec3<f32>,
    spec: vec3<f32>,
    h: vec3<f32>,
    // The type's roughness override of the GGX alpha
    alpha: f32,
}

fn hgrp_rig_light_count() -> u32 {
    return u32(max(scene_lighting.env_params.w, 0.0));
}

fn hgrp_rig_point(
    world_position: vec3<f32>,
    n: vec3<f32>,
    geom_n: vec3<f32>,
    view_dir: vec3<f32>,
    roughness: f32,
    metallic: f32,
    ggx_alpha: f32,
) -> HGRPRigPoint {
    // A light's range and its falloff curve are authored in the asset's metre space, while its
    // position is where the stage put it, so the distance converts before it is used — the same
    // rule every HGRP length follows (core/hgrp_transform.wgsl). Without it the rangeless
    // 1/(d^2+1) term would shrink with the stage's scale.
    let inv_scale2 = 1.0 / max(hgrp_model_scale() * hgrp_model_scale(), 1e-8);
    return HGRPRigPoint(
        world_position,
        n,
        geom_n,
        view_dir,
        roughness,
        metallic,
        ggx_alpha,
        abs(dot(n, view_dir)),
        normalize(world_position - hgrp_object_origin()),
        hgrp_cam_dir(),
        inv_scale2,
    );
}

fn hgrp_rig_light(index: u32, s: HGRPRigPoint) -> HGRPRigLight {
    var out: HGRPRigLight;
    let light = punctual_lights[index];
    let to_light = light.position_range.xyz - s.world_position;
    let dist2 = dot(to_light, to_light) * s.inv_scale2;
    let range = light.position_range.w;
    if dist2 > range * range {
        return out;
    }
    let l = normalize(to_light);
    let npr_type = light.shading0.y;
    let p = light.shading1;

    // The fog type replaces the falloff exponent with twice its falloff factor
    var exponent = light.shading0.x;
    if npr_type == HGRP_LIGHT_FOG {
        exponent = max(2.0 * p.y, 0.1);
    }
    var atten = hgrp_punctual_falloff(dist2, range, exponent);
    if light.color_spot_scale.w > 0.0 {
        let cone = clamp(
            (dot(l, -light.spot_dir_cos_outer.xyz) - light.spot_dir_cos_outer.w) *
                light.color_spot_scale.w,
            0.0,
            1.0,
        );
        atten = atten * cone * cone;
    }
    if atten < 1e-4 {
        return out;
    }

    // The loop's shadow term where no shadow map covers the light: the far side of the body
    // relative to the light, from the draw's own origin.
    let shadow = clamp(dot(s.from_center, l) + 1.0, 0.0, 1.0);
    let ndotl = dot(s.n, l);
    let ndotl_sat = clamp(ndotl, 0.0, 1.0);

    if npr_type == HGRP_LIGHT_FOG {
        // A volumetric-fog stand-in: the whole pixel lerps to the light's color, optionally
        // weighted by how much the surface faces the light (p.w, the fog ramp bias)
        let facing = smoothstep(-0.5, 0.5, dot(s.geom_n, l));
        out.fog = clamp(atten * (p.x * ((1.0 - p.w) + facing * p.w)), 0.0, 1.0);
        out.added = light.color_spot_scale.rgb * out.fog;
        return out;
    }

    var scaled = light.color_spot_scale.rgb * atten;
    var weight = ndotl_sat;
    var spec_gate = 1.0;
    var roughness_bias = 0.0;

    if npr_type == HGRP_LIGHT_DIFFUSE {
        // p.x contrast: how much of the light survives on the far side of the terminator.
        // p.y auto-limit: normalizes a light whose peak exceeds 1 so a bright fill does not
        // blow the pixel out.
        let limit = 1.0 / max(1.0, max(scaled.r, max(scaled.g, scaled.b)) * 0.75);
        scaled = scaled * ((1.0 - p.y) + limit * p.y) *
            mix(0.25 * p.x, 1.0, clamp(ndotl + 0.5, 0.0, 1.0));
        out.col = scaled;
    } else if npr_type == HGRP_LIGHT_RAMP {
        // A plain diffuse light between the shade blend's two tiers, biased by p.x
        weight = clamp(clamp(ndotl + p.x, -1.0, 1.0), 0.0, 1.0) * shadow;
        out.shadow_tier = scaled * ((1.0 - weight) * p.y);
        out.albedo_tier = scaled * weight;
    } else if npr_type == HGRP_LIGHT_RIM {
        // A rim ring on the side the light comes from, gated to grazing view by p.x (the
        // rim width) and colored between grey and the albedo by p.y. It adds no specular.
        let reach = shadow *
            smoothstep(mix(0.8, 0.2, p.x), mix(0.9, 0.5, p.x), 1.0 - s.nv_abs);
        let across = l - s.cam * dot(s.cam, l);
        let rim_dir = select(vec3<f32>(0.0), normalize(across), dot(across, across) > 1e-8);
        let rim = scaled * (reach * clamp(dot(s.n, rim_dir), 0.0, 1.0));
        out.added = rim * (0.5 * (1.0 - p.y));
        out.albedo_tier = rim * p.y;
        return out;
    } else {
        // Specular only: a highlight on surfaces smoother than p.x, sharpened toward
        // mirror by p.y, and restricted to metal by p.z
        spec_gate = smoothstep(p.x + 0.05, p.x - 0.05, s.roughness) *
            ((1.0 - p.z) + step(0.5, s.metallic) * p.z);
        roughness_bias = p.y;
    }

    // The additional lights' highlight uses the PLAIN half vector, not the key light's
    // stylized one, and the type's own roughness override
    out.spec = scaled * (weight * spec_gate * light.shading0.z);
    out.h = normalize(l + s.view_dir);
    out.alpha = mix(s.ggx_alpha, 0.01, roughness_bias);
    return out;
}

// The GGX lobe a rig light's `spec` scales. An anisotropic material's D keeps its own stretched
// alphas; the type's roughness override then reaches the visibility term only.
fn hgrp_rig_lobe(
    light: HGRPRigLight,
    spec_n: vec3<f32>,
    ndotv: f32,
    ggx_alpha: f32,
    anisotropy: HGRPAnisotropy,
) -> f32 {
    let d = hgrp_aniso_ggx_d(
        anisotropy,
        anisotropy.main,
        spec_n,
        light.h,
        mix(ggx_alpha, light.alpha, anisotropy.d_bias),
    );
    return hgrp_spec_term(d, light.alpha, ndotv);
}

// Adds every light of the rig to an already-shaded pixel. The fog type is the reason this takes
// and returns the color rather than returning a sum: it lerps the pixel toward its own color,
// which is applied in rig order among the additive ones.
fn hgrp_punctual_lights(shaded: vec3<f32>, s: HGRPPunctualInputs) -> vec3<f32> {
    var color = shaded;
    let point = hgrp_rig_point(
        s.world_position,
        s.n,
        s.geom_n,
        s.view_dir,
        s.roughness,
        s.metallic,
        s.ggx_alpha,
    );
    let count = hgrp_rig_light_count();
    for (var i = 0u; i < count; i = i + 1u) {
        let light = hgrp_rig_light(i, point);
        color = color * (1.0 - light.fog) + light.added + s.col * light.col +
            s.shadow_d * light.shadow_tier + s.albedo_d * light.albedo_tier;
        if any(light.spec > vec3<f32>(0.0)) {
            let lobe = hgrp_rig_lobe(light, s.spec_n, s.ndotv, s.ggx_alpha, s.anisotropy);
            let coat = hgrp_clear_coat_lobe(
                s.clear_coat,
                hgrp_clear_coat_fresnel(s.clear_coat, s.view_dir, light.h),
                s.view_dir,
                light.h,
            );
            color = color + light.spec * (s.spec_color * lobe + coat);
        }
    }
    return color;
}
