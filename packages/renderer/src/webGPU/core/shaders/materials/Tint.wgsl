// A translucent, unlit surface of one colour: `opacity` where it faces the eye, thickening toward
// its silhouette (a shell seen edge-on is seen through more of itself). Each vertex is moved out
// along its normal by `inflate`, so a mesh laid on a centre line with outward normals is drawn as
// a tube of that radius, its thickness changed without new geometry. Both faces are drawn, so a
// closed shape shows its far wall through its near one. For shapes that show something with no
// surface of its own.

@vertex
fn vs_main(input: VertexInput) -> StandardVertexOutput {
    var out: StandardVertexOutput;
    let local = input.position + input.normal * shader_params.inflate;
    out.clip_position = mvp.mvp_matrix * vec4<f32>(local, 1.0);
    out.world_position = (mvp.model_matrix * vec4<f32>(local, 1.0)).xyz;
    out.world_normal = normalize((mvp.normal_matrix * vec4<f32>(input.normal, 0.0)).xyz);
    out.uv = input.uv;
    return out;
}

@fragment
fn fs_main(input: StandardVertexOutput) -> @location(0) vec4<f32> {
    let to_eye = normalize(mvp.camera_pos - input.world_position);
    let facing = abs(dot(normalize(input.world_normal), to_eye));
    let alpha = clamp(shader_params.opacity / max(facing, 0.25), 0.0, 1.0);
    return vec4<f32>(shader_params.color, alpha);
}
