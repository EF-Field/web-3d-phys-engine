// wuwa_extrude_fur for the passes of parts that have no fur and bind no material block
fn wuwa_extrude_fur(
    world_position: vec3<f32>,
    world_normal: vec3<f32>,
    color: vec4<f32>,
    uv2: vec2<f32>,
) -> vec3<f32> {
    return world_position;
}

// ... nor any vertex whose UV sets the cook swapped
fn wuwa_uv12_swapped(color: vec4<f32>) -> bool {
    return false;
}
