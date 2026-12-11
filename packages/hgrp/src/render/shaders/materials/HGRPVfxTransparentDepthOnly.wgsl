// HGRP/Effect/VFXTransparentDepthOnly — depth-only pre-draw for transparent meshes and
// afterimage ghosts. Pipelines for this shader set writeMask = 0, depthWriteEnabled = true, and
// depthCompare = less-equal.
@fragment
fn fs_main(input: GLTFVertexOutput) -> @location(0) vec4<f32> {
    return vec4<f32>(0.0, 0.0, 0.0, 0.0);
}
