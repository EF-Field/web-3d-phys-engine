// Temporal anti-aliasing resolve over the ENCODED LDR tonemap output (TAAPass.ts).
//
// The geometry passes render with a sub-pixel projection jitter (MVPUniformManager); this
// pass blends the jittered frame with the accumulated history, reprojected through the
// depth buffer: pixel -> world position (inverse of this frame's UNJITTERED view-projection)
// -> previous frame's UNJITTERED view-projection -> history UV, which is exact for whatever
// moves only with the camera. A character moves on its own: where the depth prepass wrote its
// velocity and that surface is the one seen here, the history is fetched where the velocity
// says it was. The history is fetched through a Catmull-Rom filter: a bilinear fetch at a
// sub-pixel offset low-passes the history once per frame, and the accumulation compounds that
// into a smear. It is then clipped toward the 3x3 neighbourhood's mean in YCoCg, within its
// standard deviation, for what neither motion describes (transparent hair, morphs,
// disocclusion). Runs in the perceptual (encoded) domain, after the tonemap, like FXAA.
// Alpha is the frame's coverage (tonemap.wgsl): accumulated with the colour, clamped to the
// neighbourhood's range, it gives the matte background antialiased edges.

@group(0) @binding(0) var src: texture_2d<f32>;
@group(0) @binding(1) var history: texture_2d<f32>;
@group(0) @binding(2) var history_sampler: sampler;
@group(0) @binding(3) var scene_depth: texture_depth_2d;

struct TAAParams {
    prev_view_proj: mat4x4<f32>,
    inv_view_proj: mat4x4<f32>,
    // x = weight of the current frame, y = 1.0 when the history is invalid (first frame,
    // resize, mode switch)
    params: vec4<f32>,
}
@group(0) @binding(4) var<uniform> taa: TAAParams;
// passes/depth_prepass.wgsl fs_main: xy history uv minus this uv, z view distance, w 1 where written
@group(0) @binding(5) var velocity: texture_2d<f32>;

// How far the prepass surface's view distance may sit from the visible one's and still be it:
// the two depths come from different passes and formats
const VELOCITY_DEPTH_TOLERANCE: f32 = 0.01;

// How many standard deviations of the neighbourhood the history may sit from its mean
const CLIP_GAMMA: f32 = 1.0;

fn rgb_to_ycocg(c: vec3<f32>) -> vec3<f32> {
    return vec3<f32>(
        0.25 * c.r + 0.5 * c.g + 0.25 * c.b,
        0.5 * c.r - 0.5 * c.b,
        -0.25 * c.r + 0.5 * c.g - 0.25 * c.b,
    );
}

fn ycocg_to_rgb(c: vec3<f32>) -> vec3<f32> {
    return vec3<f32>(c.x + c.y - c.z, c.x + c.z, c.x - c.y - c.z);
}

// The history at `uv` through a Catmull-Rom kernel, in the 5-tap form that folds the 4x4
// taps into bilinear fetches (the corner taps, whose weights are smallest, are dropped and the
// rest renormalised)
fn sample_history(uv: vec2<f32>, size: vec2<f32>) -> vec3<f32> {
    let position = uv * size;
    let center = floor(position - 0.5) + 0.5;
    let f = position - center;
    let w0 = f * (-0.5 + f * (1.0 - 0.5 * f));
    let w1 = 1.0 + f * f * (-2.5 + 1.5 * f);
    let w2 = f * (0.5 + f * (2.0 - 1.5 * f));
    let w3 = f * f * (-0.5 + 0.5 * f);
    let w12 = w1 + w2;
    let texel = 1.0 / size;
    let p0 = (center - 1.0) * texel;
    let p3 = (center + 2.0) * texel;
    let p12 = (center + w2 / w12) * texel;
    var color = textureSampleLevel(history, history_sampler, vec2<f32>(p12.x, p0.y), 0.0).rgb * (w12.x * w0.y);
    color += textureSampleLevel(history, history_sampler, vec2<f32>(p0.x, p12.y), 0.0).rgb * (w0.x * w12.y);
    color += textureSampleLevel(history, history_sampler, vec2<f32>(p12.x, p12.y), 0.0).rgb * (w12.x * w12.y);
    color += textureSampleLevel(history, history_sampler, vec2<f32>(p3.x, p12.y), 0.0).rgb * (w3.x * w12.y);
    color += textureSampleLevel(history, history_sampler, vec2<f32>(p12.x, p3.y), 0.0).rgb * (w12.x * w3.y);
    let weight = w12.x * w0.y + w0.x * w12.y + w12.x * w12.y + w3.x * w12.y + w12.x * w3.y;
    return max(color / weight, vec3<f32>(0.0));
}

// Moves `history` toward `mean` until it lies inside the box of half-size `extent` about it
fn clip_toward_mean(history: vec3<f32>, mean: vec3<f32>, extent: vec3<f32>) -> vec3<f32> {
    let offset = history - mean;
    let units = abs(offset / max(extent, vec3<f32>(1e-5)));
    let reach = max(units.x, max(units.y, units.z));
    return select(history, mean + offset / reach, reach > 1.0);
}

struct TAAVertexOutput {
    @builtin(position) position: vec4<f32>,
}

@vertex
fn vs_main(@builtin(vertex_index) vertex_index: u32) -> TAAVertexOutput {
    var positions = array<vec2<f32>, 3>(
        vec2<f32>(-1.0, -3.0),
        vec2<f32>(3.0, 1.0),
        vec2<f32>(-1.0, 1.0),
    );
    var output: TAAVertexOutput;
    output.position = vec4<f32>(positions[vertex_index], 0.0, 1.0);
    return output;
}

@fragment
fn fs_main(@builtin(position) position: vec4<f32>) -> @location(0) vec4<f32> {
    let dims = vec2<i32>(textureDimensions(src));
    let p = vec2<i32>(position.xy);
    let current = textureLoad(src, p, 0);

    var sum = vec3<f32>(0.0);
    var sum_squares = vec3<f32>(0.0);
    var least_coverage = current.a;
    var most_coverage = current.a;
    for (var dy = -1; dy <= 1; dy++) {
        for (var dx = -1; dx <= 1; dx++) {
            let q = clamp(p + vec2<i32>(dx, dy), vec2<i32>(0), dims - vec2<i32>(1));
            let texel = textureLoad(src, q, 0);
            let c = rgb_to_ycocg(texel.rgb);
            sum += c;
            sum_squares += c * c;
            least_coverage = min(least_coverage, texel.a);
            most_coverage = max(most_coverage, texel.a);
        }
    }
    let mean = sum / 9.0;
    let deviation = sqrt(max(sum_squares / 9.0 - mean * mean, vec3<f32>(0.0)));

    // Depth is the clip z/w the geometry pass produced; inverting the same view-projection
    // recovers the world position regardless of the projection's depth convention.
    let depth = textureLoad(scene_depth, p, 0);
    let uv = (vec2<f32>(p) + vec2<f32>(0.5)) / vec2<f32>(dims);
    let ndc = vec4<f32>(uv.x * 2.0 - 1.0, 1.0 - uv.y * 2.0, depth, 1.0);
    let world_h = taa.inv_view_proj * ndc;
    let world = world_h / world_h.w;
    let prev = taa.prev_view_proj * world;
    let camera_uv = (prev.xy / prev.w) * vec2<f32>(0.5, -0.5) + vec2<f32>(0.5);

    // The visible surface's clip w: inverting the projection divides by it
    let view_distance = 1.0 / world_h.w;
    let motion = textureLoad(velocity, p, 0);
    let own_motion = motion.w > 0.5 &&
        abs(motion.z - view_distance) <= VELOCITY_DEPTH_TOLERANCE * view_distance;
    let prev_uv = select(camera_uv, uv + motion.xy, own_motion);

    let in_bounds = (own_motion || prev.w > 0.0) &&
        all(prev_uv >= vec2<f32>(0.0)) && all(prev_uv <= vec2<f32>(1.0));
    let valid = taa.params.y < 0.5 && in_bounds;

    // textureSampleLevel: no implicit derivatives, so it may sit behind a per-pixel branch
    let sampled = sample_history(prev_uv, vec2<f32>(dims));
    let clipped = ycocg_to_rgb(clip_toward_mean(rgb_to_ycocg(sampled), mean, deviation * CLIP_GAMMA));
    let coverage = textureSampleLevel(history, history_sampler, prev_uv, 0.0).a;
    let accumulated = vec4<f32>(clipped, clamp(coverage, least_coverage, most_coverage));
    let blended = mix(accumulated, current, taa.params.x);
    return select(current, blended, valid);
}
