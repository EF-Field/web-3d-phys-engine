// The sharpen pass (three forms by tap count): an
// unsharp mask with a dead zone. d = c - mean(c, neighbours); c' = c + amount x sign(d) x
// max(|d| - threshold, 0). Neighbours sit `radius` texels away: one tap diagonally (+0.707,
// +0.707), two taps on that diagonal both ways, or four taps on the axes (mean over 5).

struct SharpenParams {
    // x amount, y radius in texels, z threshold, w tap count (1, 2 or 4)
    params: vec4<f32>,
}

@group(0) @binding(0) var src: texture_2d<f32>;
@group(0) @binding(1) var src_sampler: sampler;
@group(0) @binding(2) var<uniform> sharpen: SharpenParams;

struct SharpenVertexOutput {
    @builtin(position) position: vec4<f32>,
    @location(0) uv: vec2<f32>,
}

@vertex
fn vs_main(@builtin(vertex_index) vertex_index: u32) -> SharpenVertexOutput {
    var positions = array<vec2<f32>, 3>(
        vec2<f32>(-1.0, -3.0),
        vec2<f32>(3.0, 1.0),
        vec2<f32>(-1.0, 1.0),
    );
    var output: SharpenVertexOutput;
    let p = positions[vertex_index];
    output.position = vec4<f32>(p, 0.0, 1.0);
    output.uv = vec2<f32>(p.x * 0.5 + 0.5, 0.5 - p.y * 0.5);
    return output;
}

fn tap(uv: vec2<f32>) -> vec3<f32> {
    return textureSampleLevel(src, src_sampler, uv, 0.0).rgb;
}

@fragment
fn fs_main(input: SharpenVertexOutput) -> @location(0) vec4<f32> {
    let p = sharpen.params;
    let step = p.y / vec2<f32>(textureDimensions(src));
    let c = tap(input.uv);
    var mean: vec3<f32>;
    if p.w >= 4.0 {
        mean = (c + tap(input.uv + vec2<f32>(0.0, 1.0) * step) + tap(input.uv - vec2<f32>(0.0, 1.0) * step) +
            tap(input.uv + vec2<f32>(1.0, 0.0) * step) + tap(input.uv - vec2<f32>(1.0, 0.0) * step)) * 0.2;
    } else if p.w >= 2.0 {
        mean = (c + tap(input.uv + 0.707 * step) + tap(input.uv - 0.707 * step)) * (1.0 / 3.0);
    } else {
        mean = (c + tap(input.uv + 0.707 * step)) * 0.5;
    }
    let d = c - mean;
    // The coverage in alpha is not sharpened: an overshoot there would ring the matte's edge
    let alpha = textureSampleLevel(src, src_sampler, input.uv, 0.0).a;
    return vec4<f32>(c + max(abs(d) - vec3<f32>(p.z), vec3<f32>(0.0)) * sign(d) * p.x, alpha);
}
