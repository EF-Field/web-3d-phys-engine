// Checkerboard Shader - Simple checkerboard pattern

// The plane is a patch of an endless floor: it is drawn under the camera wherever the camera
// goes, so its rim never comes into view. The cells are fixed in the world, not on the patch.
@vertex
fn vs_main(input: VertexInput) -> StandardVertexOutput {
    var out: StandardVertexOutput;
    let world = (mvp.model_matrix * vec4<f32>(input.position, 1.0)).xyz
        + vec3<f32>(mvp.camera_pos.x, 0.0, mvp.camera_pos.z);
    out.clip_position = mvp.projection_matrix * mvp.view_matrix * vec4<f32>(world, 1.0);
    out.world_position = world;
    out.world_normal = (mvp.normal_matrix * vec4<f32>(input.normal, 0.0)).xyz;
    out.uv = input.uv;
    return out;
}

@fragment
fn fs_main(in: StandardVertexOutput) -> @location(0) vec4f {
    // Cells are measured in world units, not UV: a ground plane's UV always spans 0..1, so a
    // UV-based grid changes cell size whenever the plane is resized.
    let cell = max(shader_params.cellSize, 0.001);
    let grid = vec2<i32>(floor((in.world_position.xz - shader_params.offset) / cell));

    // WGSL's % truncates toward zero, so a negative sum yields -1; testing against 0 keeps the
    // pattern symmetric across the origin instead of doubling one row and column.
    let checker = (grid.x + grid.y) % 2 != 0;

    // The characters' shadow from the key light: the floor is unlit, so it only darkens
    let shadow = sample_characters_shadow_on_scene(in.world_position, vec3<f32>(0.0, 1.0, 0.0));
    let cells = select(shader_params.colorA, shader_params.colorB, checker) * shadow;

    // A radial fade into the backdrop color hides the plane's edge and the cells' aliasing
    // toward the horizon. It is centred under the camera's target, so the ground around what
    // the view frames is in full view from any angle.
    let center = mvp.camera_pos.xz + mvp.camera_forward.xz * mvp.camera_target_distance;
    let fade = smoothstep(
        shader_params.fadeStart,
        max(shader_params.fadeEnd, shader_params.fadeStart + 1e-3),
        length(in.world_position.xz - center),
    );
    return vec4f(mix(cells, shader_params.fadeColor, fade), 1.0);
}
