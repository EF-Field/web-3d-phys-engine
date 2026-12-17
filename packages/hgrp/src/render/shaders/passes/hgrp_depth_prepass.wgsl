// The depth pre-draw of a character's opaque and alpha-tested materials, drawn by
// HGRPDepthPrepassStage at the head of the forward pass into its own depth. The main draw then
// tests Equal, so each pixel runs the full shading once, for the surface that stays. The vertex
// stage is the material's (core/hgrp_npr_vertex_main.wgsl, invariant position), so both draws
// land on the same depth. The opaque fur has its own (passes/hgrp_fur_prepass.wgsl).
//
// fs_main repeats every discard of the main fragment: a pixel the main draw throws away must
// keep no depth here, or it stays a hole. One file serves cloth, skin, hair and brow, since a
// hook a variant does not have is its identity off-stub. fs_solid is for a material that
// discards nothing, so that its early depth test holds.

@fragment
fn fs_main(
    raw: GLTFVertexOutput,
    @builtin(front_facing) front_facing: bool,
) -> @location(0) vec4<f32> {
    let input = hgrp_face_frame(raw, front_facing);
    // The strands inside the brow cut-out belong to HGRPHairUnderBrowStage
    if hgrp_brow_cutout(input.uv0) < hgrp_material.hair_brow_mask_threshold {
        discard;
    }
    _ = hgrp_character_dissolve(
        input.uv0,
        input.uv1,
        input.world_position,
        mvp.view_matrix,
        hgrp_object_origin(),
    );
    let n_geo = normalize(input.world_normal);
    let view_dir = normalize(mvp.camera_pos - input.world_position);
    hgrp_alpha_clip(hgrp_uv2_color(hgrp_base_sample(input.uv0), input.uv1, n_geo, view_dir));
    return vec4<f32>(0.0);
}

@fragment
fn fs_solid() -> @location(0) vec4<f32> {
    return vec4<f32>(0.0);
}
