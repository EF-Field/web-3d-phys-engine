// Fullscreen copy of an LDR texture to the presentation target (BlitPass.ts): the last
// post-process stage that did not itself write the swapchain hands its result over here.

@group(0) @binding(0) var src: texture_2d<f32>;

struct BlitVertexOutput {
    @builtin(position) position: vec4<f32>,
}

@vertex
fn vs_main(@builtin(vertex_index) vertex_index: u32) -> BlitVertexOutput {
    var positions = array<vec2<f32>, 3>(
        vec2<f32>(-1.0, -3.0),
        vec2<f32>(3.0, 1.0),
        vec2<f32>(-1.0, 1.0),
    );
    var output: BlitVertexOutput;
    output.position = vec4<f32>(positions[vertex_index], 0.0, 1.0);
    return output;
}

// What the source leaves transparent (a captured picture with a transparent background,
// CapturePass.ts) shows over a checkerboard, the usual sign of "nothing here"; everything else
// is opaque and copied as it is.
const CHECKER_CELL: f32 = 12.0;

@fragment
fn fs_main(@builtin(position) position: vec4<f32>) -> @location(0) vec4<f32> {
    let texel = textureLoad(src, vec2<i32>(position.xy), 0);
    let cell = vec2<i32>(floor(position.xy / CHECKER_CELL));
    let checker = select(0.42, 0.58, ((cell.x + cell.y) & 1) == 0);
    return vec4<f32>(mix(vec3<f32>(checker), texel.rgb, texel.a), 1.0);
}
