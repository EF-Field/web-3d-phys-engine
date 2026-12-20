// The fur cards' world offset (UseFurry; the 3.8 base pass' vertex shader of
// MI_R2T1MoneMd20011Up_3E157DE4): along the normal, the strands' tips (the half of UV2 up to 0.5)
// by FurOffset, and by Length x vertex G where the card turns edge-on. Centimetres in UE.
fn wuwa_extrude_fur(
    world_position: vec3<f32>,
    world_normal: vec3<f32>,
    color: vec4<f32>,
    uv2: vec2<f32>,
) -> vec3<f32> {
    if wuwa_material.use_furry < 0.5 || color.a > 0.25 {
        return world_position;
    }
    let view_dir = normalize(mvp.camera_pos - world_position);
    let root = mix(1.0, color.r, wuwa_material.fur_blend_use_vertex_r_fade);
    let range = clamp(
        abs(dot(world_normal, view_dir)) * wuwa_material.fur_range_step +
            wuwa_material.fur_range_step_offset,
        0.0,
        1.0,
    );
    let tip = select(0.0, 1.0, uv2.y <= 0.5);
    let length_cm = tip * mix(1.0, color.g, wuwa_material.use_vertex_color) * wuwa_material.fur_length;
    let reach = root * mix(tip * wuwa_material.fur_offset, length_cm, 1.0 - root * range);
    // World units per metre of the glb (the stage's layout scale)
    let scale = length(mvp.model_matrix[0].xyz);
    return world_position + world_normal * (reach * 0.01 * scale);
}

// Whether the cook holds UV2 in TEXCOORD_1 and UV1 in TEXCOORD_2 on this vertex: on the eyes with
// an iris per eye and on the fur cards
fn wuwa_uv12_swapped(color: vec4<f32>) -> bool {
    return wuwa_material.eye_different_colors >= 0.5 ||
        (wuwa_material.use_furry >= 0.5 && color.a <= 0.25);
}
