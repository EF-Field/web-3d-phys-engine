// A layer of clouds: where they are (the weather map, the shape and detail noise, the layer's
// height profile) and how they pass on light (the sun through the cloud above a point, scattered
// many times). Positions are planet-centred, km, in the environment's frame. Needs
// core/cloud_types.wgsl, lighting/atmosphere.wgsl, math/scalar.wgsl and the bindings
// noise_sampler, cloud_shape, cloud_detail and cloud_weather.

// km over which each texture repeats
const CLOUD_WEATHER_TILE: f32 = 40.0;
const CLOUD_SHAPE_TILE: f32 = 4.0;
const CLOUD_DETAIL_TILE: f32 = 0.25;
const CLOUD_SUN_STEPS: u32 = 6u;
// The water droplets' mean scattering asymmetry
const CLOUD_ASYMMETRY: f32 = 0.85;
// km toward the sun past which the cloud above a point is not looked at
const CLOUD_SUN_REACH: f32 = 1.5;

// 0 at the layer's base, 1 at its top
fn cloud_height(layer: CloudLayer, altitude: f32) -> f32 {
    return (altitude - layer.altitude.x) / (layer.altitude.y - layer.altitude.x);
}

// How much of the layer's height clouds of a kind fill at height h: stratus a thin band near
// the base, cumulonimbus the whole layer, all with a soft base and a rounded top
fn cloud_profile(h: f32, kind: f32) -> f32 {
    let top = mix(0.25, 1.0, kind);
    return smoothstep(0.0, 0.07, h) * (1.0 - smoothstep(top * 0.5, top, h));
}

// The wind's travel so far, km over the ground
fn cloud_drift(layer: CloudLayer) -> vec3<f32> {
    return vec3<f32>(layer.motion.y, 0.0, layer.motion.z) * layer.motion.w;
}

// The extinction at p, per km; without the detail erosion where only the bulk matters (the
// light toward the sun)
fn cloud_extinction(layer: CloudLayer, ground: f32, p: vec3<f32>, detailed: bool) -> f32 {
    let altitude = length(p) - ground;
    let h = cloud_height(layer, altitude);
    if h <= 0.0 || h >= 1.0 {
        return 0.0;
    }
    let drift = cloud_drift(layer);
    let weather = textureSampleLevel(
        cloud_weather,
        noise_sampler,
        (p.xz + drift.xz) / CLOUD_WEATHER_TILE,
        0.0,
    );
    let coverage = saturate(layer.altitude.z * (1.0 + (weather.r - 0.5) * 3.0));
    let kind = saturate(layer.motion.x + (weather.g - 0.5) * 0.6);
    let profile = cloud_profile(h, kind);
    if profile <= 0.0 || coverage <= 0.0 {
        return 0.0;
    }
    // Higher parts lean downwind, as the wind grows with height
    let at = vec3<f32>(p.x, altitude, p.z) + drift + drift * (h * 0.2);
    let shape = textureSampleLevel(cloud_shape, noise_sampler, at / CLOUD_SHAPE_TILE, 0.0);
    let large = dot(shape.gba, vec3<f32>(0.625, 0.25, 0.125));
    var density = saturate(remap(shape.r, large - 1.0, 1.0, 0.0, 1.0)) * profile;
    density = saturate(remap(density, 1.0 - coverage, 1.0, 0.0, 1.0));
    if detailed && density > 0.0 {
        let detail = textureSampleLevel(
            cloud_detail,
            noise_sampler,
            (at + drift * 0.5) / CLOUD_DETAIL_TILE,
            0.0,
        );
        let fine = dot(detail.rgb, vec3<f32>(0.625, 0.25, 0.125));
        // Wisps at the base, billows above
        let erosion = mix(fine, 1.0 - fine, saturate(h * 4.0));
        density = saturate(remap(density, erosion * 0.4, 1.0, 0.0, 1.0));
    }
    return density * layer.altitude.w;
}

// The optical depth of the cloud between p and the sun, sampled at steps growing away from p
fn cloud_sun_depth(layer: CloudLayer, ground: f32, p: vec3<f32>, sun: vec3<f32>) -> f32 {
    var depth = 0.0;
    var t0 = 0.0;
    for (var i = 0u; i < CLOUD_SUN_STEPS; i++) {
        let w = f32(i + 1u) / f32(CLOUD_SUN_STEPS);
        let t1 = CLOUD_SUN_REACH * w * w;
        depth += cloud_extinction(layer, ground, p + sun * (0.5 * (t0 + t1)), false) * (t1 - t0);
        t0 = t1;
    }
    return depth;
}

// The sun's light a cloud point scatters toward the viewer, per unit of sunlight arriving at
// the cloud and of extinction, `depth` the optical depth toward the sun: what arrives unscattered,
// through a forward and a backward lobe, and what the cloud above has diffused, spread evenly.
// The diffused share is the two-stream transmission of a non-absorbing slab,
// (1 + 3/4 (1 - g) depth)^-1 (Meador & Weaver 1980), less the unscattered part: a cloud's
// shaded side and base stay a bright grey instead of going black.
fn cloud_sun_scattering(depth: f32, cos_theta: f32) -> f32 {
    let phase = mix(henyey_greenstein(cos_theta, -0.3), henyey_greenstein(cos_theta, 0.8), 0.7);
    let direct = exp(-depth);
    let diffused = max(1.0 / (1.0 + 0.75 * (1.0 - CLOUD_ASYMMETRY) * depth) - direct, 0.0);
    return direct * phase + diffused / (4.0 * PI);
}
