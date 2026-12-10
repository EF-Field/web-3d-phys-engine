// A lit solid whose color and glow are runtime parameters: the look of an object that follows
// a simulated state (a temperature, a phase) instead of a texture.

@vertex
fn vs_main(input: VertexInput) -> StandardVertexOutput {
    var out: StandardVertexOutput;
    let world = mvp.model_matrix * vec4<f32>(input.position, 1.0);
    out.clip_position = mvp.projection_matrix * mvp.view_matrix * world;
    out.world_position = world.xyz;
    out.world_normal = (mvp.normal_matrix * vec4<f32>(input.normal, 0.0)).xyz;
    out.uv = input.uv;
    return out;
}

// A fixed key from above the camera's shoulder and a flat fill: enough to read the shape
const STATE_COLOR_KEY = vec3<f32>(0.35, 0.8, 0.5);
const STATE_COLOR_FILL = 0.35;

@fragment
fn fs_main(in: StandardVertexOutput) -> @location(0) vec4f {
    let normal = normalize(in.world_normal);
    let diffuse = max(dot(normal, normalize(STATE_COLOR_KEY)), 0.0);
    let lit = shader_params.color * (STATE_COLOR_FILL + (1.0 - STATE_COLOR_FILL) * diffuse);
    return vec4f(lit + shader_params.glow, 1.0);
}
