// Vertex entry of the CharacterNPR shading family (core/hgrp_npr_vertex.wgsl).
@vertex
fn vs_main(input: GLTFVertexInput) -> GLTFVertexOutput {
    return hgrp_npr_vertex(input);
}
