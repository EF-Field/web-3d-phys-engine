// The captured picture (CapturePass.ts), from the end of the post chain: encoded sRGB colour,
// alpha the geometry's antialiased coverage.
//
// Over a matte background that colour is the foreground premultiplied over black, and light the
// geometry did not cover (effects, glow, bloom halos) is colour where the coverage is 0. Its
// alpha is taken as the brightest channel: on black the picture comes back exactly, and over
// any other plate the glow keeps its shape, a little dimmer than an additive blend would make
// it. All of it in the encoded domain, the one the post chain antialiased in and an editor
// composites in.

@group(0) @binding(0) var src: texture_2d<f32>;

struct CaptureParams {
    // x = 0 the scene as it is, 1 transparent (straight alpha), 2 over the key colour
    mode: vec4<f32>,
    // rgb = the key colour, encoded
    key: vec4<f32>,
}
@group(0) @binding(1) var<uniform> capture: CaptureParams;

struct CaptureVertexOutput {
    @builtin(position) position: vec4<f32>,
}

@vertex
fn vs_main(@builtin(vertex_index) vertex_index: u32) -> CaptureVertexOutput {
    var positions = array<vec2<f32>, 3>(
        vec2<f32>(-1.0, -3.0),
        vec2<f32>(3.0, 1.0),
        vec2<f32>(-1.0, 1.0),
    );
    var output: CaptureVertexOutput;
    output.position = vec4<f32>(positions[vertex_index], 0.0, 1.0);
    return output;
}

@fragment
fn fs_main(@builtin(position) position: vec4<f32>) -> @location(0) vec4<f32> {
    let texel = textureLoad(src, vec2<i32>(position.xy), 0);
    let mode = capture.mode.x;
    if (mode < 0.5) {
        return vec4<f32>(texel.rgb, 1.0);
    }
    let alpha = clamp(max(texel.a, max(texel.r, max(texel.g, texel.b))), 0.0, 1.0);
    if (mode < 1.5) {
        let straight = select(vec3<f32>(0.0), texel.rgb / alpha, alpha > 0.0);
        return vec4<f32>(clamp(straight, vec3<f32>(0.0), vec3<f32>(1.0)), alpha);
    }
    return vec4<f32>(clamp(texel.rgb + (1.0 - alpha) * capture.key.rgb, vec3<f32>(0.0), vec3<f32>(1.0)), 1.0);
}
