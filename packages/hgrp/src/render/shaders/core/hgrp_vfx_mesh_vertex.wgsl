// Vertex entry of CharacterNPR_VFX (materials/HGRPVfx.wgsl) on a mesh renderer: the shared HGRP
// vertex stage. TEXCOORD0/1 are the mesh's float2 UVs widened as the input assembler widens
// them, (u, v, 0, 1). The vertex color is white: the glb's COLOR_0 carries the outline's
// averaged normal, not a color.
@vertex
fn vs_main(input: GLTFVertexInput) -> HGRPVfxVaryings {
    let base = hgrp_vertex_output(input);
    var out: HGRPVfxVaryings;
    out.position = base.position;
    out.world_position = base.world_position;
    out.world_normal = base.world_normal;
    out.texcoord0 = vec4<f32>(input.texcoord_0, 0.0, 1.0);
    out.texcoord1 = vec4<f32>(input.texcoord_1, 0.0, 1.0);
    out.color = vec4<f32>(1.0);
    return out;
}
