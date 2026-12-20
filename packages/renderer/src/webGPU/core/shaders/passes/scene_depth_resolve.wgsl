// The opaque scene's depth written into the scene depth texture (SceneDepthResolvePass.ts): a
// fullscreen triangle whose fragment depth is the forward target's depth at that pixel. A copy
// cannot do it — the forward target also holds a stencil, and a copy between formats is not
// allowed.

@group(0) @binding(0) var forward_depth: texture_depth_2d;

@vertex
fn vs_main(@builtin(vertex_index) vertex_index: u32) -> @builtin(position) vec4<f32> {
    var positions = array<vec2<f32>, 3>(
        vec2<f32>(-1.0, -3.0),
        vec2<f32>(3.0, 1.0),
        vec2<f32>(-1.0, 1.0),
    );
    return vec4<f32>(positions[vertex_index], 0.0, 1.0);
}

@fragment
fn fs_main(@builtin(position) position: vec4<f32>) -> @builtin(frag_depth) f32 {
    return textureLoad(forward_depth, vec2<i32>(position.xy), 0);
}
