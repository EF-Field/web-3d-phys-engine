// The cloud layer over the camera's view (renderer/passes/CloudStage.ts), at half the scene's
// resolution: each pixel marches its view ray through the layer once a frame from a start
// shifted per frame, and the result is blended with the pixel's history, carried over by its
// direction, so the march's noise settles over a few frames. The air in front of the clouds is
// taken from the aerial perspective volume. Nothing is drawn below the horizon.

const CLOUD_STEPS: u32 = 64u;
// km of layer a view ray marches at most: beyond, clouds are a few pixels at the horizon
const CLOUD_MAX_MARCH: f32 = 50.0;

// A per-pixel offset in [0, 1) spread evenly over the screen (Jimenez 2014)
fn interleaved_gradient_noise(pixel: vec2<f32>) -> f32 {
    return fract(52.9829189 * fract(dot(pixel, vec2<f32>(0.06711056, 0.00583715))));
}

fn march(dir: vec3<f32>, pixel: vec2<f32>, uv: vec2<f32>) -> vec4<f32> {
    let a = clouds.atmosphere;
    let layer = clouds.layer;
    let ground = a.radii.x;
    let origin = vec3<f32>(clouds.camera.x, 0.0, clouds.camera.z) / clouds.camera.w +
        vec3<f32>(0.0, a.radii.z + clouds.camera.y / clouds.camera.w, 0.0);
    let r = length(origin);
    let mu = dot(origin / r, dir);
    if layer.altitude.z <= 0.0 || ray_to_ground(r, mu, ground) > 0.0 {
        return vec4<f32>(0.0, 0.0, 0.0, 1.0);
    }
    let t_base = ray_to_sphere(r, mu, ground + layer.altitude.x);
    let t_top = ray_to_sphere(r, mu, ground + layer.altitude.y);
    let length_in = min(t_top - t_base, CLOUD_MAX_MARCH);
    let dt = length_in / f32(CLOUD_STEPS);
    let jitter = fract(interleaved_gradient_noise(pixel) + clouds.frame.x * 0.618034);

    let sun = normalize(a.sun.xyz);
    let cos_theta = dot(dir, sun);
    // The light around the clouds as a mean radiance: above, the sky's (its zenith's and its
    // horizon's at right angles to the sun); below, the sunlit ground's under the layer's shade
    let across = normalize(vec3<f32>(-sun.z, 0.05, sun.x) + vec3<f32>(1e-4, 0.0, 0.0));
    let sky = 0.5 * (
        textureSampleLevel(sky_view_lut, lut_sampler, sky_view_uv(a, vec3<f32>(0.0, 1.0, 0.0)), 0.0).rgb +
        textureSampleLevel(sky_view_lut, lut_sampler, sky_view_uv(a, across), 0.0).rgb
    );
    let below = atmosphere_ground(a, sun.y) * (1.0 - layer.cover.x);

    var radiance = vec3<f32>(0.0);
    var transmittance = 1.0;
    var weighted_distance = 0.0;
    for (var i = 0u; i < CLOUD_STEPS; i++) {
        let t = t_base + (f32(i) + jitter) * dt;
        let p = origin + dir * t;
        let extinction = cloud_extinction(layer, ground, p, true);
        if extinction <= 1e-3 {
            continue;
        }
        let radius = length(p);
        let h = cloud_height(layer, radius - ground);
        let sunlight = atmosphere_sunlight(a, radius, dot(p, sun) / radius);
        let depth = cloud_sun_depth(layer, ground, p, sun);
        let source = sunlight * cloud_sun_scattering(depth, cos_theta) + mix(0.5 * (sky + below), sky, h);
        let step_transmittance = exp(-extinction * dt);
        // The source integrated over the step against its own extinction (albedo 1)
        radiance += transmittance * source * (1.0 - step_transmittance);
        weighted_distance += transmittance * (1.0 - step_transmittance) * t;
        transmittance *= step_transmittance;
        if transmittance < 0.01 {
            break;
        }
    }
    if transmittance >= 1.0 {
        return vec4<f32>(0.0, 0.0, 0.0, 1.0);
    }
    // The air between the camera and the clouds: L·T_air + S_air·(1 - T_clouds) over the sky
    // behind, whose own air the sky already holds
    let distance = weighted_distance / (1.0 - transmittance);
    let slices = f32(textureDimensions(aerial_volume).z);
    let w = sqrt(saturate(distance / clouds.frame.z)) - 0.5 / slices;
    let air = textureSampleLevel(aerial_volume, lut_sampler, vec3<f32>(uv, w), 0.0);
    return vec4<f32>(radiance * air.a + air.rgb * (1.0 - transmittance), transmittance);
}

@compute @workgroup_size(8, 8)
fn cs_clouds(@builtin(global_invocation_id) id: vec3<u32>) {
    let size = textureDimensions(cloud_out);
    if any(id.xy >= size) {
        return;
    }
    let pixel = vec2<f32>(id.xy) + 0.5;
    let uv = pixel / vec2<f32>(size);
    let ndc = vec2<f32>(uv.x * 2.0 - 1.0, 1.0 - uv.y * 2.0);
    let dir = ndc_view_direction(clouds.inv_view_proj, ndc);
    var result = march(dir, pixel, uv);

    // The same direction last frame: at infinity, so only the camera's turn moves it
    let previous = clouds.previous_view_proj * vec4<f32>(dir, 0.0);
    if clouds.frame.y > 0.0 && previous.w > 0.0 {
        let previous_uv = ndc_to_uv(previous.xy / previous.w);
        if all(previous_uv >= vec2<f32>(0.0)) && all(previous_uv <= vec2<f32>(1.0)) {
            let history = textureSampleLevel(cloud_history, lut_sampler, previous_uv, 0.0);
            result = mix(result, history, clouds.frame.y);
        }
    }
    textureStore(cloud_out, id.xy, result);
}
