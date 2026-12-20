// The fade and the bars over the finished picture (ScreenCoverPass.ts), the blend state laying
// them on it: the target holds encoded values, so a fade runs evenly to the eye and ends on the
// very colour asked for, whatever the exposure. The bars are black over the fade too.

@vertex
fn vs_main(@builtin(vertex_index) index: u32) -> FullscreenVertex {
    return fullscreen_vertex(index, 0.0);
}

@fragment
fn fs_main(input: FullscreenVertex) -> @location(0) vec4<f32> {
    let pixel = input.position.xy;
    let inside = all(pixel >= screen_cover.picture.xy) && all(pixel < screen_cover.picture.zw);
    return select(vec4<f32>(0.0, 0.0, 0.0, 1.0), screen_cover.fade, inside);
}
