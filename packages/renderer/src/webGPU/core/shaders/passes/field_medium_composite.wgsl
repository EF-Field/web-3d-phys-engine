// A field medium's march (passes/field_medium.wgsl) laid over the scene: L = L_behind · T + S,
// the blend state doing the multiply.

@vertex
fn vs_main(@builtin(vertex_index) index: u32) -> FullscreenVertex {
    return fullscreen_vertex(index, FAR_DEPTH);
}

@fragment
fn fs_main(input: FullscreenVertex) -> @location(0) vec4<f32> {
    let march = textureSampleLevel(medium_march, medium_march_sampler, ndc_to_uv(input.ndc), 0.0);
    return vec4<f32>(march.rgb, 1.0 - march.a);
}
