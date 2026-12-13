// A star: an unlit ball of light, a white-hot core of `core` of the mesh's radius with a halo
// of `color` about it that fades to nothing at the mesh's silhouette. The core's radiance is
// `intensity` times white, above what the display shows, so the bloom spreads it. Only the near
// faces are drawn: the ball is read as a disc toward the eye.

@vertex
fn vs_main(input: VertexInput) -> StandardVertexOutput {
    var out: StandardVertexOutput;
    out.clip_position = mvp.mvp_matrix * vec4<f32>(input.position, 1.0);
    out.world_position = (mvp.model_matrix * vec4<f32>(input.position, 1.0)).xyz;
    out.world_normal = normalize((mvp.normal_matrix * vec4<f32>(input.normal, 0.0)).xyz);
    out.uv = input.uv;
    return out;
}

@fragment
fn fs_main(input: StandardVertexOutput) -> @location(0) vec4<f32> {
    let to_eye = normalize(mvp.camera_pos - input.world_position);
    let facing = clamp(dot(normalize(input.world_normal), to_eye), 0.0, 1.0);
    // Distance from the middle of the disc, 0 to 1 at the silhouette
    let r = sqrt(1.0 - facing * facing);
    let c = shader_params.core;
    let core = 1.0 - smoothstep(c * 0.8, c * 1.2, r);
    // A glow that thins fast away from the core and is brought to zero at the rim
    let near = (c * c) / (r * r + c * c);
    let halo = near * near * facing * facing;
    let radiance = mix(shader_params.color, vec3<f32>(shader_params.intensity), core);
    return vec4<f32>(radiance, clamp(core + halo, 0.0, 1.0));
}
