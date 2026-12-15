// HGRP/CharacterNPR_Eye (brow): ramp shadow blend; the brow uses the skin LUT
// (_UseShadowLutTex). The iris renders through the eye overlay stage instead
// (passes/hgrp_eye_overlay.wgsl — same shading, drawn after the opaque walk). Group-2 bindings
// and the subsystem hooks come from the permutation's generated fragments (render/material).

@fragment
fn fs_main(
    raw: GLTFVertexOutput,
    @builtin(front_facing) front_facing: bool,
) -> @location(0) vec4<f32> {
    let input = hgrp_face_frame(raw, front_facing);
    let dissolve_edge = hgrp_character_dissolve(
        input.uv0,
        input.uv1,
        input.world_position,
        mvp.view_matrix,
        hgrp_object_origin(),
    );
    let shaded = hgrp_shade_eye(
        input.uv0,
        input.world_normal,
        input.world_tangent,
        input.world_bitangent,
        input.world_position,
        dissolve_edge,
    );
    return hgrp_debug_view(shaded, input.uv0);
}
