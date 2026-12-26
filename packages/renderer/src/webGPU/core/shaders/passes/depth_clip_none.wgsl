// The depth clip of a family whose materials clip nothing (MaterialFamily.depth without `clip`):
// the depth-only passes compile their clip entry points into every family's module, and no
// pipeline of such a family uses them.
fn depth_clip(
    input: DepthClipVertexOutput,
    view_matrix: mat4x4<f32>,
    object_origin: vec3<f32>,
) {}
