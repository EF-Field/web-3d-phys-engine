// Vertex entry of VFXCharacterOutline (materials/HGRPVfxCharacterOutline.wgsl): the inverted
// hull of the vfxcharacteroutline ForwardOnly pass, drawn over the host
// character's mesh. The vertex is skinned like the body, then moved in clip space along the
// direction its normal projects to — the baked smooth normal under _OutlineAverageNormal (the
// converter stores it in COLOR_0, as for the character outline), else the shading normal —
// and its depth pushed _OutlineOffsetZ × 0.1 m away along the view axis, so the hull's front
// faces sink behind the surface and only the silhouette fringe stays in front.
//
//   width (NDC)  _OutlineWidth × (π/8 ÷ halfFov) × 10 × clamp(4.58 × depth × halfFov, 0,
//                _OutlineFarWidth) × 0.005 ÷ depth: screen-constant up to the depth where the
//                clamp reaches _OutlineFarWidth, world-constant past it; per axis at least
//                1/min(screen) × min(depth, 50.27 ÷ halfFov) ÷ depth
//   direction    normalize(clip-space xy of the world normal) × (height/width, 1)
//
// Depths are in the asset's metres: a model drawn at scale s sits s times deeper for the same
// framing (core/hgrp_transform.wgsl). A TAA jitter to remove is not in this renderer's
// projection.

struct HGRPVfxCharacterOutlineVaryings {
    @builtin(position) position: vec4<f32>,
}

const HGRP_VFX_OUTLINE_PI_OVER_8: f32 = 0.39269903;
// 2 × 180/π (the full FOV in degrees per radian of half FOV) × 0.04
const HGRP_VFX_OUTLINE_KNEE: f32 = 4.5836627;
const HGRP_VFX_OUTLINE_FLOOR_DEPTH: f32 = 50.265476;
const HGRP_VFX_OUTLINE_OFFSET_Z_METRES: f32 = 0.1;

@vertex
fn vs_main(input: GLTFVertexInput) -> HGRPVfxCharacterOutlineVaryings {
    let p = hgrp_vfxcharacteroutline;
    let base = hgrp_vertex_output(input);
    let skin = gltf_skin_matrix(input.joints_0, input.weights_0);
    let baked = input.color_0.xyz * 2.0 - vec3<f32>(1.0);
    // The default vertex color (1,1,1,1) decodes to (1,1,1); a baked normal has unit length
    let smooth_normal = select(input.normal, baked, abs(length(baked) - 1.0) < 0.1);
    let smooth_world = normalize(
        (mvp.normal_matrix * vec4<f32>((skin * vec4<f32>(smooth_normal, 0.0)).xyz, 0.0)).xyz,
    );
    let normal = select(base.world_normal, smooth_world, p.average_normal > 0.5);

    let view_pos = mvp.view_matrix * vec4<f32>(base.world_position, 1.0);
    let clip = mvp.projection_matrix * view_pos;
    let screen = vec2<f32>(textureDimensions(scene_depth));
    let half_fov = atan(1.0 / mvp.projection_matrix[1][1]);
    let depth = max(clip.w / hgrp_model_scale(), 1e-4);

    let clip_normal = (mvp.projection_matrix * mvp.view_matrix * vec4<f32>(normal, 0.0)).xy;
    let dir_len = length(clip_normal);
    let dir = select(vec2<f32>(0.0), clip_normal / dir_len, dir_len > 1e-8) *
        vec2<f32>(screen.y / screen.x, 1.0);
    let ndc_offset = dir * p.width * (HGRP_VFX_OUTLINE_PI_OVER_8 / half_fov) * 10.0 *
        clamp(HGRP_VFX_OUTLINE_KNEE * depth * half_fov, 0.0, p.far_width) * 0.005 / depth;
    let floor_ndc = vec2<f32>(
        min(depth, HGRP_VFX_OUTLINE_FLOOR_DEPTH / half_fov) / depth / min(screen.x, screen.y),
    );
    let offset = select(ndc_offset, floor_ndc * sign(ndc_offset), abs(ndc_offset) < floor_ndc);

    // Clip z of the vertex pushed down the view axis, at the unpushed w
    let push = p.offset_z * HGRP_VFX_OUTLINE_OFFSET_Z_METRES * hgrp_model_scale();
    let pushed_z = view_pos.z - push;
    let z = (mvp.projection_matrix[2][2] * pushed_z + mvp.projection_matrix[3][2]) * clip.w / -pushed_z;

    var out: HGRPVfxCharacterOutlineVaryings;
    out.position = vec4<f32>(clip.xy + offset * clip.w, z, clip.w);
    return out;
}
