// The deferred "Default Lit" model of a standard PBR GBuffer pipeline, evaluated in the
// forward pass for the effect shaders whose only color pass writes the GBuffer (VFXDitherAlpha,
// LitEffect — both stamp stencil shading model 0): metallic GGX with a fixed 0.04 dielectric F0
// (the materials' _Specular never reaches the GBuffer), height-correlated Smith visibility,
// Schlick Fresnel, Lambert diffuse — neither lobe divided by π, which the light intensity
// carries. The GBuffer occlusion darkens only the indirect terms.
//
// The key light is shadowed by the scene shadow map (lighting/scene_shadow.wgsl). Left out, as
// no exported data carries them: the key light's stylized extras (_DirectionalLightCustomData2:
// a specular scale and a direction bent toward a disk), the shadow's ramp tint, the
// screen-space AO, fog, and the local lights' shadows. The multiple-scattering LUT is stood in for by
// the split-sum fit's own energy compensation, on the indirect lobe only.

struct DefaultLitSurface {
    albedo: vec3<f32>,
    metallic: f32,
    // perceptual; alpha = roughness^2
    roughness: f32,
    occlusion: f32,
    normal: vec3<f32>,
}

// The GGX lobe without its Fresnel: D × height-correlated Smith visibility, the form both
// Default Lit and VFXWater's forward model evaluate (perceptual roughness; alpha = roughness²).
fn ggx_d_vis(ndotl: f32, ndotv: f32, ndoth: f32, roughness: f32) -> f32 {
    let alpha = roughness * roughness;
    let a2 = alpha * alpha;
    let denom = ndoth * ndoth * (a2 - 1.0) + 1.0;
    let d = a2 / max(denom * denom, 1e-8);
    let vis = 0.5 /
        max(ndotl * sqrt(ndotv * ndotv * (1.0 - a2) + a2) + ndotv * sqrt(ndotl * ndotl * (1.0 - a2) + a2), 1e-5);
    return d * vis;
}

// What the surface reflects toward `view` of a light of unit radiance from `l`
fn default_lit_brdf(s: DefaultLitSurface, view: vec3<f32>, l: vec3<f32>) -> vec3<f32> {
    let diffuse = s.albedo * (1.0 - s.metallic);
    let f0 = mix(vec3<f32>(0.04), s.albedo, s.metallic);
    let h = normalize(l + view);
    let ndotl = clamp(dot(s.normal, l), 0.0, 1.0);
    let ndotv = clamp(dot(s.normal, view), 1e-4, 1.0);
    let ndoth = clamp(dot(s.normal, h), 0.0, 1.0);
    let vdoth = clamp(dot(view, h), 0.0, 1.0);

    let fresnel = f0 + (vec3<f32>(1.0) - f0) * pow(1.0 - vdoth, 5.0);
    let specular = min(fresnel * ggx_d_vis(ndotl, ndotv, ndoth, s.roughness), vec3<f32>(1000.0));
    return (diffuse + specular) * ndotl;
}

// The point and spot lights on the scenery (renderer/sceneLights.ts): the inverse square of the
// distance in metres, windowed to nothing at the light's range, within a spot's cone
fn default_lit_local_lights(
    s: DefaultLitSurface,
    view: vec3<f32>,
    world_position: vec3<f32>,
) -> vec3<f32> {
    let first = u32(scene_lighting.env_params.w);
    let end = first + u32(scene_lighting.frame_params.w);
    let per_metre = 1.0 / scene_lighting.frame_params.z;
    var lit = vec3<f32>(0.0);
    for (var i = first; i < end; i++) {
        let light = punctual_lights[i];
        let to_light = (light.position_range.xyz - world_position) * per_metre;
        let distance2 = dot(to_light, to_light);
        let reach = distance2 / (light.position_range.w * light.position_range.w);
        if reach >= 1.0 {
            continue;
        }
        let l = to_light / sqrt(max(distance2, 1e-8));
        let window = 1.0 - reach * reach;
        var attenuation = window * window / (distance2 + 1.0);
        if light.color_spot_scale.w > 0.0 {
            let cone = clamp(
                (dot(l, -light.spot_dir_cos_outer.xyz) - light.spot_dir_cos_outer.w) *
                    light.color_spot_scale.w,
                0.0,
                1.0,
            );
            attenuation *= cone * cone;
        }
        lit += default_lit_brdf(s, view, l) * light.color_spot_scale.rgb * attenuation;
    }
    return lit;
}

// The surface under its surroundings: `irradiance` what a white surface facing as it does
// reflects of them, `reflection` what they show along the mirrored view at its roughness
fn default_lit_indirect(
    s: DefaultLitSurface,
    view: vec3<f32>,
    irradiance: vec3<f32>,
    reflection: vec3<f32>,
) -> vec3<f32> {
    let diffuse = s.albedo * (1.0 - s.metallic);
    let f0 = mix(vec3<f32>(0.04), s.albedo, s.metallic);
    let ab = env_brdf(clamp(dot(s.normal, view), 1e-4, 1.0), s.roughness);
    let e = ab.x + ab.y;
    let reflected = reflection *
        ((f0 * ab.x + vec3<f32>(ab.y)) * (vec3<f32>(1.0) + f0 * ((1.0 - e) / e)));
    return (irradiance * diffuse + reflected) * s.occlusion;
}

// The key light, the local lights and an indirect light (default_lit_indirect's)
fn default_lit_under(
    s: DefaultLitSurface,
    view: vec3<f32>,
    world_position: vec3<f32>,
    irradiance: vec3<f32>,
    reflection: vec3<f32>,
) -> vec3<f32> {
    let shadow = sample_scene_shadows(world_position, s.normal);
    let key = default_lit_brdf(s, view, key_light_dir()) *
        (shadow.key * scene_lighting.light_color.rgb);
    // Where the scene keeps the key light out, the characters shadow the rest
    var fill = 1.0;
    if shadow.scene < 1.0 {
        fill = mix(sample_characters_fill_shadow(world_position, s.normal), 1.0, shadow.scene);
    }
    let indirect = default_lit_indirect(s, view, irradiance, reflection);
    return key + (default_lit_local_lights(s, view, world_position) + indirect) * fill;
}

fn default_lit(s: DefaultLitSurface, view: vec3<f32>, world_position: vec3<f32>) -> vec3<f32> {
    return default_lit_under(
        s,
        view,
        world_position,
        env_irradiance(s.normal),
        env_cube(reflect(-view, s.normal), s.roughness),
    );
}
