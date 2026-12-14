// A fullscreen triangle: three vertices cover the viewport.

struct FullscreenVertex {
    @builtin(position) position: vec4<f32>,
    @location(0) ndc: vec2<f32>,
}

// At depth z in clip space (z = 1: the far plane)
fn fullscreen_vertex(index: u32, z: f32) -> FullscreenVertex {
    let uv = vec2<f32>(f32((index << 1u) & 2u), f32(index & 2u));
    let ndc = uv * 2.0 - 1.0;
    var output: FullscreenVertex;
    output.position = vec4<f32>(ndc, z, 1.0);
    output.ndc = ndc;
    return output;
}

// Normalized device coordinates to the texture coordinates of the same point (v down)
fn ndc_to_uv(ndc: vec2<f32>) -> vec2<f32> {
    return vec2<f32>(ndc.x * 0.5 + 0.5, 0.5 - ndc.y * 0.5);
}

// The direction a pixel at ndc looks along, through an inverse view-projection (an infinite one
// included: its far plane is at w = 0, so a point at depth 0.5 is taken)
fn ndc_view_direction(inv_view_proj: mat4x4<f32>, ndc: vec2<f32>) -> vec3<f32> {
    let near = inv_view_proj * vec4<f32>(ndc, 0.0, 1.0);
    let ahead = inv_view_proj * vec4<f32>(ndc, 0.5, 1.0);
    return normalize(ahead.xyz / ahead.w - near.xyz / near.w);
}
