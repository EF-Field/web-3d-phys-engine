// Packed by packScreenCover (renderer/passes/screenCover.ts).
struct ScreenCoverParams {
    // rgb = the colour the picture fades to, a = its share
    fade: vec4<f32>,
    // The picture between the bars, in pixels: xy its first, zw past its last
    picture: vec4<f32>,
}
