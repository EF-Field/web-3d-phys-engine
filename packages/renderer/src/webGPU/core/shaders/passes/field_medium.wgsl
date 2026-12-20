// Matter suspended in a field simulation's cells (fog: the droplets the air holds) and, beyond
// the grid, the same matter as the air around holds it, in the layer from the grid's floor to
// its top: marched at a lower resolution than the scene (renderer/passes/FieldMediumStage.ts)
// up to the nearest surface behind the pixel, then laid over the scene by
// passes/field_medium_composite.wgsl. The fog is the scene's, fixed in the world: the grid only
// says what the simulation made of it where it runs.
//
// Lit by the key light through the scene shadow and the medium above, and by the environment.

const MEDIUM_STEPS: u32 = 32u;
// Where the air around holds none of the matter (a cloud in clear air) only the grid is marched,
// in cells: long steps through the clear air, short ones in the cloud, no more than so many
const MEDIUM_CLEAR_STEP: f32 = 1.0;
const MEDIUM_CLOUD_STEP: f32 = 0.25;
const MEDIUM_GRID_STEPS: u32 = 160u;
// How a cloud's edge is cut out of the cells' smooth fall-off: how full a point is of cloud is
// the share of light this many metres of it would hide, and the noise eats into what is not full by up to
// so much
const MEDIUM_FULL_LENGTH: f32 = 0.5;
const MEDIUM_EROSION: f32 = 1.05;
// Of the detail noise's repeat: the noise that cuts the billows' larger shapes
const MEDIUM_BILLOW: f32 = 2.6;
// m toward the key light over which the cut-out shape itself shades a point
const MEDIUM_NEAR_LIGHT: f32 = 0.35;
// How much darker the creases between billows are drawn than droplets a few metres deep would
// leave them: a cumulus is a thousand times as thick, which is where its creases come from
const MEDIUM_CREASE: f32 = 0.5;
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

// What the march reads at a point
struct MediumSample {
    // 1/m, smooth and with the noise's detail
    smooth_extinction: f32,
    extinction: f32,
    // The share of it that is the grid's, the rest the air's around
    grid: f32,
    // The place in the grid, 0 to 1 by axis
    at: vec3<f32>,
}

// The medium at p: the grid's cells where it runs, giving way to the air around toward its
// sides, the noise rearranging it about its mean
fn medium_at(p: vec3<f32>) -> MediumSample {
    let extent = vec3<f32>(medium.dims.xyz) * medium.origin.w;
    let metres = 1.0 / medium.optics.z;
    let inside_sides = min(min(p.x - medium.origin.x, medium.origin.x + extent.x - p.x),
        min(p.z - medium.origin.z, medium.origin.z + extent.z - p.z)) * metres;
    let fade = min(MEDIUM_EDGE_FADE, 0.25 * min(extent.x, extent.z) * metres);
    var out: MediumSample;
    out.at = (p - medium.origin.xyz) / extent;
    out.grid = saturate(inside_sides / fade);
    // The air around thins out under the layer's top, and what the grid holds of it with it
    let profile = medium_profile(p.y);
    var flow = vec3<f32>(0.0);
    var cell = vec4<f32>(0.0);
    if out.grid > 0.0 {
        cell = textureSampleLevel(medium_volume, medium_volume_sampler, out.at, 0.0);
        flow = cell.rgb * out.grid;
    }
    let around = medium.around.x;
    out.smooth_extinction = mix(around * profile, max(cell.a - around * (1.0 - profile), 0.0), out.grid);
    out.extinction = 0.0;
    if out.smooth_extinction > 1e-4 {
        let noise = medium_detail_at(p * metres, flow);
        if around > 0.0 {
            out.extinction = out.smooth_extinction * mix(0.4, 1.6, noise);
        } else {
            let billows = medium_detail_at(p * metres / MEDIUM_BILLOW, flow / MEDIUM_BILLOW);
            out.extinction = cloud_edge(out.smooth_extinction, mix(noise, billows, 0.6));
        }
    }
    return out;
}

// A cloud in clear air has an edge: the cells' fall-off over a cell or two cut into billows
fn cloud_edge(extinction: f32, noise: f32) -> f32 {
    let full = 1.0 - exp(-extinction * MEDIUM_FULL_LENGTH);
    let eaten = MEDIUM_EROSION * (1.0 - noise);
    return 1.6 * extinction * smoothstep(0.0, 0.35, full - eaten);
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

// The entry and exit distances of a ray with the grid's box, from the camera
fn medium_grid(origin: vec3<f32>, dir: vec3<f32>) -> vec2<f32> {
    let inverse = 1.0 / select(dir, vec3<f32>(1e-7), abs(dir) < vec3<f32>(1e-7));
    let a = (medium.origin.xyz - origin) * inverse;
    let b = (medium.origin.xyz + vec3<f32>(medium.dims.xyz) * medium.origin.w - origin) * inverse;
    let low = min(a, b);
    let high = max(a, b);
    return vec2<f32>(max(max(max(low.x, low.y), low.z), 0.0), min(min(high.x, high.y), high.z));
}

// The share of the environment's light that comes through `depth` of the medium: the two-stream
// transmission of cloud_scattering's diffused part
fn medium_diffuse(depth: f32) -> f32 {
    return 1.0 / (1.0 + 0.75 * (1.0 - CLOUD_ASYMMETRY) * depth);
}

// The scene's nearest surface the target's texel covers, as a distance from the camera: a
// character's edge takes no fog of what lies behind it. None past the far plane
fn medium_surface(position: vec2<f32>, ndc: vec2<f32>, camera: vec3<f32>) -> f32 {
    let size = vec2<i32>(textureDimensions(scene_depth));
    let base = vec2<i32>(floor(position * vec2<f32>(size) / medium.around.zw));
    var depth = FAR_DEPTH;
    for (var i = 0; i < 4; i++) {
        let at = min(base + vec2<i32>(i & 1, i >> 1), size - 1);
        depth = max(depth, textureLoad(scene_depth, at, 0));
    }
    if depth <= FAR_DEPTH {
        return 1e30;
    }
    let surface = medium.inv_view_proj * vec4<f32>(ndc, depth, 1.0);
    return length(surface.xyz / surface.w - camera);
}

// The light a point of the medium sends to the viewer, per unit of its extinction
struct MediumLight {
    to_light: vec3<f32>,
    cos_theta: f32,
    // The key light's irradiance: the shading's light colour is a white Lambert surface's
    // radiance facing it, E / π
    key: vec3<f32>,
    // The environment's radiance from above and below, as a white Lambert surface shows it, each
    // half the sphere
    sky: vec3<f32>,
    ground: vec3<f32>,
}

fn medium_source(p: vec3<f32>, here: MediumSample, light: MediumLight) -> vec3<f32> {
    let unit = medium.optics.z;
    let clear_around = medium.around.x <= 0.0;
    // The grid's matter as it lies, the layer around as even
    let to_top = max(medium_top() - p.y, 0.0) / unit;
    let rise = max(light.to_light.y, 0.05);
    let depths = mix(
        vec3<f32>(min(to_top / rise, MEDIUM_MARCH), to_top, max(p.y - medium_floor(), 0.0) / unit) * medium.around.x,
        textureSampleLevel(medium_light, medium_volume_sampler, here.at, 0.0).rgb,
        here.grid,
    );
    var to_light_depth = depths.x;
    var open = 1.0;
    if clear_around {
        // The billows shade each other, which the cells are too coarse to hold
        let near = 0.5 * MEDIUM_NEAR_LIGHT *
            (medium_at(p + light.to_light * (0.35 * MEDIUM_NEAR_LIGHT * unit)).extinction +
            medium_at(p + light.to_light * (0.85 * MEDIUM_NEAR_LIGHT * unit)).extinction);
        to_light_depth = max(depths.x - here.smooth_extinction * MEDIUM_NEAR_LIGHT, 0.0) + near;
        open = mix(1.0 - MEDIUM_CREASE, 1.0, exp(-near));
    }
    let shadow = sample_scene_shadow_point(p);
    let ambient = light.sky * medium_diffuse(depths.y) + light.ground * medium_diffuse(depths.z);
    return medium.optics.y * open *
        (light.key * shadow * cloud_scattering(to_light_depth, light.cos_theta) + ambient);
}

// rgb: the light the medium sends to the viewer along the ray, a: its transmittance, up to
// `span.y`: through clear air in long steps, stepping back to go on in short ones where they
// meet the cloud
fn march_grid(camera: vec3<f32>, dir: vec3<f32>, span: vec2<f32>, jitter: f32, light: MediumLight) -> vec4<f32> {
    let cell = medium.origin.w;
    let long_step = MEDIUM_CLEAR_STEP * cell;
    let short_step = MEDIUM_CLOUD_STEP * cell;
    var out = vec4<f32>(0.0, 0.0, 0.0, 1.0);
    var t = span.x + jitter * short_step;
    // How far the short steps go on from here
    var fine_until = -1.0;
    for (var i = 0u; i < MEDIUM_GRID_STEPS && t < span.y; i++) {
        let here = medium_at(camera + dir * t);
        if here.smooth_extinction > 1e-3 {
            if t >= fine_until {
                fine_until = t + long_step;
                // A whole number of short steps, so the jitter's phase is kept
                t = max(t - long_step + short_step, span.x + jitter * short_step);
                continue;
            }
            fine_until = t + long_step;
        }
        if t >= fine_until {
            t += long_step;
            continue;
        }
        if here.extinction > 1e-4 {
            let through = exp(-here.extinction * min(short_step, span.y - t + short_step * 0.5) / medium.optics.z);
            out = vec4<f32>(
                out.rgb + out.a * (1.0 - through) * medium_source(camera + dir * t, here, light),
                out.a * through,
            );
            if out.a < 0.005 {
                break;
            }
        }
        t += short_step;
    }
    return out;
}

// The same for the layer, to the end of the march; steps grow with distance, fine near the
// camera where the grid's detail is seen
fn march_layer(camera: vec3<f32>, dir: vec3<f32>, span: vec2<f32>, jitter: f32, light: MediumLight) -> vec4<f32> {
    var out = vec4<f32>(0.0, 0.0, 0.0, 1.0);
    var previous = 0.0;
    for (var i = 0u; i < MEDIUM_STEPS; i++) {
        let u = (f32(i) + jitter) / f32(MEDIUM_STEPS);
        let next = (f32(i) + 1.0) / f32(MEDIUM_STEPS);
        let p = camera + dir * (span.x + (span.y - span.x) * u * u);
        let dt = (span.y - span.x) * (next * next - previous) / medium.optics.z;
        previous = next * next;
        let here = medium_at(p);
        if here.extinction <= 1e-5 {
            continue;
        }
        let through = exp(-here.extinction * dt);
        out = vec4<f32>(out.rgb + out.a * (1.0 - through) * medium_source(p, here, light), out.a * through);
        if out.a < 0.005 {
            break;
        }
    }
    return out;
}

@vertex
fn vs_main(@builtin(vertex_index) index: u32) -> FullscreenVertex {
    return fullscreen_vertex(index, FAR_DEPTH);
}

@fragment
fn fs_main(input: FullscreenVertex) -> @location(0) vec4<f32> {
    let camera = medium.camera.xyz;
    let dir = ndc_view_direction(medium.inv_view_proj, input.ndc);
    let clear_around = medium.around.x <= 0.0;
    var span = medium_layer(camera, dir);
    if clear_around {
        span = medium_grid(camera, dir);
    }
    span.y = min(span.y, medium_surface(input.position.xy, input.ndc, camera));
    if span.y <= span.x {
        return vec4<f32>(0.0, 0.0, 0.0, 1.0);
    }
    var light: MediumLight;
    light.to_light = key_light_dir();
    light.cos_theta = dot(dir, light.to_light);
    light.key = scene_lighting.light_color.rgb * PI;
    light.sky = 0.5 * env_irradiance(vec3<f32>(0.0, 1.0, 0.0));
    light.ground = 0.5 * env_irradiance(vec3<f32>(0.0, -1.0, 0.0));
    let jitter = medium_jitter(input.position.xy);
    if clear_around {
        return march_grid(camera, dir, span, jitter, light);
    }

    let unit = medium.optics.z;
    let march_end = min(span.y, span.x + MEDIUM_MARCH * unit);
    var out = march_layer(camera, dir, vec2<f32>(span.x, march_end), jitter, light);
    // The layer past the march, even: the air's matter at the height the ray leaves it at
    let rest = (span.y - march_end) / unit;
    if rest > 0.0 && out.a >= 0.005 {
        let p = camera + dir * march_end;
        let extinction = medium.around.x * medium_profile(p.y);
        let to_top = max(medium_top() - p.y, 0.0) / (unit * max(light.to_light.y, 0.05));
        let source = medium.optics.y * (light.key *
            cloud_scattering(extinction * min(to_top, MEDIUM_MARCH), light.cos_theta) + light.sky + light.ground);
        let through = exp(-extinction * min(rest, 1e6));
        out = vec4<f32>(out.rgb + out.a * (1.0 - through) * source, out.a * through);
    }
    return out;
}
