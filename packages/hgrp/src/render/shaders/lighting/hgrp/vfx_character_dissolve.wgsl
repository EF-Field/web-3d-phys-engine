// VFX_CHARACTER_DISSOLVE on CharacterNPR_VFX (render/material/subsystems.ts
// characterDissolve): character_dissolve.wgsl's cut and edge on the
// effect layer's uniform block, whose dissolve fields are the CharacterNPR ones by name. The
// caller adds the returned edge emission after the exposure clamp, before the premultiply.
fn hgrp_character_dissolve(
    uv0: vec2<f32>,
    uv1: vec2<f32>,
    world_position: vec3<f32>,
    view_matrix: mat4x4<f32>,
    object_origin: vec3<f32>,
) -> vec3<f32> {
    let p = hgrp_vfx;
    let mesh_uv = unity_uv(select(uv0, uv1, p.dissolve_uv_set != 0.0));
    let units = max(scene_lighting.frame_params.z, 1e-4);
    let view_uv = (view_matrix * vec4<f32>(world_position - object_origin, 0.0)).xy / units;
    let uv = mix(mesh_uv, view_uv, p.dissolve_use_view_uv) * p.dissolve_tex_st.xy + p.dissolve_tex_st.zw;
    let noise = textureSample(dissolve_tex, dissolve_tex_sampler, unity_uv(uv)).r;
    let schedule = max(p.dissolve_schedule_offset, 0.0) * 2.02 - 1.01;
    let v = p.use_cut_off * (p.cut_off_pos_y - dot(world_position, p.cut_off_direction.xyz)) +
        (noise - schedule) * p.use_dissolve;
    if clamp(v * p.dissolve_edge_sharp, 0.0, 1.0) - 0.01 < 0.0 {
        discard;
    }
    return p.dissolve_emissive_color.rgb *
        clamp((p.dissolve_emissive_edge - v) * p.dissolve_edge_sharp, 0.0, 1.0);
}
