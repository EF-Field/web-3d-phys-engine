// Matter suspended in a field simulation's cells (fog: the droplets the air holds) and, beyond
// the grid, the same matter as the air around holds it, in the layer from the grid's floor to
// its top: marched at a lower resolution than the scene (renderer/passes/FieldMediumStage.ts)
// up to the nearest surface behind the pixel, then laid over the scene by
// passes/field_medium_composite.wgsl. The fog is the scene's, fixed in the world: the grid only
// says what the simulation made of it where it runs.
//
// Lit by the key light through the scene shadow and the medium above, and by the environment.

const MEDIUM_STEPS: u32 = 32u;
// m marched; past it the layer is taken as even, its light and extinction in closed form
const MEDIUM_MARCH: f32 = 120.0;
// m over which the medium thins out under the layer's top, and over which the grid's matter
// gives way to the air's around it toward its sides
const MEDIUM_EDGE_FADE: f32 = 2.0;
// m over which the detail noise repeats — a few cells, so it breaks up what the cells hold
// without making shapes they do not — and s over which its drift restarts (two phases half a
// period apart, crossfaded, so the stretching it drifts into never grows past half of it)
const MEDIUM_DETAIL_TILE: f32 = 1.5;
const MEDIUM_DRIFT_PERIOD: f32 = 4.0;

// The frame jitter of the march's start (Jimenez 2014)
fn medium_jitter(pixel: vec2<f32>) -> f32 {
    let ign = fract(52.9829189 * fract(dot(pixel, vec2<f32>(0.06711056, 0.00583715))));
    return fract(ign + medium.camera.w * 0.618034);
}

fn medium_floor() -> f32 {
    return medium.origin.y;
}

fn medium_top() -> f32 {
    return medium.origin.y + f32(medium.dims.y) * medium.origin.w;
}

// The layer thinning under its top
fn medium_profile(y: f32) -> f32 {
    return saturate((medium_top() - y) / (MEDIUM_EDGE_FADE * medium.optics.z));
}

// The detail noise at metres m drifting with `flow`: two phases of the drift, each restarting
// every period, crossfaded
fn medium_detail_at(m: vec3<f32>, flow: vec3<f32>) -> f32 {
    let phase = fract(medium.optics.w / MEDIUM_DRIFT_PERIOD);
    let a = m - flow * (phase * MEDIUM_DRIFT_PERIOD);
    let b = m - flow * (fract(phase + 0.5) * MEDIUM_DRIFT_PERIOD) +
        vec3<f32>(0.37, 0.11, 0.73) * MEDIUM_DETAIL_TILE;
    let weights = vec3<f32>(0.625, 0.25, 0.125);
    let na = dot(textureSampleLevel(medium_detail, medium_detail_sampler, a / MEDIUM_DETAIL_TILE, 0.0).rgb, weights);
    let nb = dot(textureSampleLevel(medium_detail, medium_detail_sampler, b / MEDIUM_DETAIL_TILE, 0.0).rgb, weights);
    return mix(na, nb, abs(phase * 2.0 - 1.0));
}

// 1/m of extinction at p, smooth (x) and with the noise's detail (y): the grid's cells where it
// runs, giving way to the air around toward its sides, the noise rearranging it about its mean
fn medium_extinction(p: vec3<f32>) -> vec2<f32> {
    let extent = vec3<f32>(medium.dims.xyz) * medium.origin.w;
    let g = (p - medium.origin.xyz) / extent;
    let metres = 1.0 / medium.optics.z;
    let inside_sides = min(min(p.x - medium.origin.x, medium.origin.x + extent.x - p.x),
        min(p.z - medium.origin.z, medium.origin.z + extent.z - p.z)) * metres;
    let fade = min(MEDIUM_EDGE_FADE, 0.25 * min(extent.x, extent.z) * metres);
    let grid = saturate(inside_sides / fade);
    var extinction = medium.around.x;
    var flow = vec3<f32>(0.0);
    if grid > 0.0 {
        let cell = textureSampleLevel(medium_volume, medium_volume_sampler, g, 0.0);
        extinction = mix(extinction, cell.a, grid);
        flow = cell.rgb * grid;
    }
    extinction *= medium_profile(p.y);
    if extinction <= 0.0 {
        return vec2<f32>(0.0);
    }
    return vec2<f32>(extinction, extinction * mix(0.4, 1.6, medium_detail_at(p * metres, flow)));
}

// The entry and exit distances of a ray with the layer, from the camera
fn medium_layer(origin: vec3<f32>, dir: vec3<f32>) -> vec2<f32> {
    let low = medium_floor();
    let high = medium_top();
    if abs(dir.y) < 1e-6 {
        let inside = origin.y >= low && origin.y <= high;
        return select(vec2<f32>(0.0, -1.0), vec2<f32>(0.0, 1e30), inside);
    }
    let a = (low - origin.y) / dir.y;
    let b = (high - origin.y) / dir.y;
    return vec2<f32>(max(min(a, b), 0.0), max(a, b));
}

// The scene's nearest surface the target's texel covers, as a distance from the camera: a
// character's edge takes no fog of what lies behind it. None past the far plane
fn medium_surface(position: vec2<f32>, ndc: vec2<f32>, camera: vec3<f32>) -> f32 {
    let size = vec2<i32>(textureDimensions(scene_depth));
    let base = vec2<i32>(floor(position * vec2<f32>(size) / medium.around.zw));
    var depth = 1.0;
    for (var i = 0; i < 4; i++) {
        let at = min(base + vec2<i32>(i & 1, i >> 1), size - 1);
        depth = min(depth, textureLoad(scene_depth, at, 0));
    }
    if depth >= 1.0 {
        return 1e30;
    }
    let surface = medium.inv_view_proj * vec4<f32>(ndc, depth, 1.0);
    return length(surface.xyz / surface.w - camera);
}

@vertex
fn vs_main(@builtin(vertex_index) index: u32) -> FullscreenVertex {
    return fullscreen_vertex(index, 1.0);
}

@fragment
fn fs_main(input: FullscreenVertex) -> @location(0) vec4<f32> {
    let camera = medium.camera.xyz;
    let dir = ndc_view_direction(medium.inv_view_proj, input.ndc);
    var span = medium_layer(camera, dir);
    span.y = min(span.y, medium_surface(input.position.xy, input.ndc, camera));
    if span.y <= span.x {
        return vec4<f32>(0.0, 0.0, 0.0, 1.0);
    }
    let unit = medium.optics.z;
    let metres = 1.0 / unit;
    let to_light = key_light_dir();
    let cos_theta = dot(dir, to_light);
    // The key light's irradiance: the shading's light colour is a white Lambert surface's
    // radiance facing it, E / π
    let key = scene_lighting.light_color.rgb * PI;
    // The environment's mean radiance over the sphere, as a white Lambert surface shows it
    let ambient = 0.5 * (env_irradiance(vec3<f32>(0.0, 1.0, 0.0)) + env_irradiance(vec3<f32>(0.0, -1.0, 0.0)));
    let albedo = medium.optics.y;
    // m toward the light from height y to the layer's top, through which the light comes
    let rise = max(to_light.y, 0.05);

    let march_end = min(span.y, span.x + MEDIUM_MARCH * unit);
    let length_marched = march_end - span.x;
    let jitter = medium_jitter(input.position.xy);
    var radiance = vec3<f32>(0.0);
    var transmittance = 1.0;
    var previous = 0.0;
    for (var i = 0u; i < MEDIUM_STEPS; i++) {
        // Steps growing with distance: fine near the camera where the grid's detail is seen
        let u = (f32(i) + jitter) / f32(MEDIUM_STEPS);
        let next = (f32(i) + 1.0) / f32(MEDIUM_STEPS);
        let t = span.x + length_marched * u * u;
        let dt = length_marched * (next * next - previous) * metres;
        previous = next * next;
        let p = camera + dir * t;
        let extinction = medium_extinction(p);
        if extinction.y <= 1e-5 {
            continue;
        }
        let to_top = max(medium_top() - p.y, 0.0) * metres / rise;
        let depth_to_light = extinction.x * min(to_top, MEDIUM_MARCH);
        let shadow = sample_scene_shadow_point(p);
        let source = albedo * (key * shadow * cloud_scattering(depth_to_light, cos_theta) + ambient);
        let step_transmittance = exp(-extinction.y * dt);
        radiance += transmittance * source * (1.0 - step_transmittance);
        transmittance *= step_transmittance;
        if transmittance < 0.005 {
            break;
        }
    }
    // The layer past the march, even: the air's matter at the height the ray leaves it at
    let rest = (span.y - march_end) * metres;
    if rest > 0.0 && transmittance >= 0.005 {
        let p = camera + dir * march_end;
        let extinction = medium.around.x * medium_profile(p.y);
        let to_top = max(medium_top() - p.y, 0.0) * metres / rise;
        let source = albedo * (key * cloud_scattering(extinction * min(to_top, MEDIUM_MARCH), cos_theta) + ambient);
        let rest_transmittance = exp(-extinction * min(rest, 1e6));
        radiance += transmittance * source * (1.0 - rest_transmittance);
        transmittance *= rest_transmittance;
    }
    return vec4<f32>(radiance, transmittance);
}
