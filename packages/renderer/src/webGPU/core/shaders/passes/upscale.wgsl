// Resamples the finished LDR image from the render resolution to the presentation target's
// (UpscalePass.ts): Catmull-Rom over the 4x4 texels around each output pixel, taken as five
// bilinear taps, its overshoot clamped to the 2x2 texels nearest so edges ring no halo. A
// browser stretching a smaller canvas filters bilinearly, which at a non-integer ratio turns
// one-pixel strokes into a line of uneven dashes. Alpha, the frame's coverage (tonemap.wgsl), goes
// with the colour.

@group(0) @binding(0) var src: texture_2d<f32>;
@group(0) @binding(1) var src_sampler: sampler;

struct UpscaleVertexOutput {
    @builtin(position) position: vec4<f32>,
    @location(0) uv: vec2<f32>,
}

@vertex
fn vs_main(@builtin(vertex_index) vertex_index: u32) -> UpscaleVertexOutput {
    var positions = array<vec2<f32>, 3>(
        vec2<f32>(-1.0, -3.0),
        vec2<f32>(3.0, 1.0),
        vec2<f32>(-1.0, 1.0),
    );
    var output: UpscaleVertexOutput;
    let p = positions[vertex_index];
    output.position = vec4<f32>(p, 0.0, 1.0);
    output.uv = vec2<f32>(p.x * 0.5 + 0.5, 0.5 - p.y * 0.5);
    return output;
}

fn tap(uv: vec2<f32>) -> vec4<f32> {
    return textureSampleLevel(src, src_sampler, uv, 0.0);
}

@fragment
fn fs_main(input: UpscaleVertexOutput) -> @location(0) vec4<f32> {
    let size = vec2<f32>(textureDimensions(src));
    let at = input.uv * size;
    let centre = floor(at - 0.5) + 0.5;
    let f = at - centre;
    let w0 = f * (-0.5 + f * (1.0 - 0.5 * f));
    let w1 = 1.0 + f * f * (-2.5 + 1.5 * f);
    let w2 = f * (0.5 + f * (2.0 - 1.5 * f));
    let w3 = f * f * (-0.5 + 0.5 * f);
    // The middle two texels of each axis share one bilinear tap placed between them
    let w12 = w1 + w2;
    let p0 = (centre - 1.0) / size;
    let p3 = (centre + 2.0) / size;
    let p12 = (centre + w2 / w12) / size;
    var sum = tap(vec2<f32>(p12.x, p0.y)) * (w12.x * w0.y);
    sum += tap(vec2<f32>(p0.x, p12.y)) * (w0.x * w12.y);
    sum += tap(p12) * (w12.x * w12.y);
    sum += tap(vec2<f32>(p3.x, p12.y)) * (w3.x * w12.y);
    sum += tap(vec2<f32>(p12.x, p3.y)) * (w12.x * w3.y);
    let weight = w12.x * w0.y + w0.x * w12.y + w12.x * w12.y + w3.x * w12.y + w12.x * w3.y;

    let last = vec2<i32>(size) - 1;
    let base = vec2<i32>(centre - 0.5);
    let a = textureLoad(src, clamp(base, vec2<i32>(0), last), 0);
    let b = textureLoad(src, clamp(base + vec2<i32>(1, 0), vec2<i32>(0), last), 0);
    let c = textureLoad(src, clamp(base + vec2<i32>(0, 1), vec2<i32>(0), last), 0);
    let d = textureLoad(src, clamp(base + vec2<i32>(1, 1), vec2<i32>(0), last), 0);
    let lo = min(min(a, b), min(c, d));
    let hi = max(max(a, b), max(c, d));
    return clamp(sum / weight, lo, hi);
}
