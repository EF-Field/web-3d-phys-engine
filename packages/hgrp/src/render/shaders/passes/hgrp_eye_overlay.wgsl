// HGRP eye overlay: the iris, shaded like any Eye material and drawn at its own depth. The
// eye-white lies behind it and the lid and lashes in front of its rim, millimetres apart, so
// any bias toward the camera brings the rim out through the lid. Group-2 bindings come from
// the Eye variant's generated fragment.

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
