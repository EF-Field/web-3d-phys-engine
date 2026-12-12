// A procedural material's struct, ProceduralMaterial, is generated per shape from its parameters
// (material/procedural.ts PROCEDURAL_SHAPE_PARAMS): material.<parameter name>

// renderer/instancing/InstanceStage batch uniforms, as far as the procedural family reads them
struct ProceduralBatchUniforms {
    atlas: vec4<f32>,
    ghost: vec4<f32>,
    flow: vec4<f32>,
    emission: vec4<f32>,
    emission_green: vec4<f32>,
    emission_blue: vec4<f32>,
    camera_clearance: vec4<f32>,
    // InstancePrecipitation: x the box's edge (0: no precipitation), y fall speed, z sway, w spin
    precipitation: vec4<f32>,
    // xyz: the wind's velocity; w: how long an instance lies on the ground (0: no ground)
    precipitation_wind: vec4<f32>,
    // x: the ground's world height
    precipitation_ground: vec4<f32>,
}

// What a shape computes for a point of its surface
struct ShapeSample {
    // Signed distance to the outline in texcoord units, negative inside
    distance: f32,
    albedo: vec3<f32>,
    // Tangent-space normal (x along u, y along v, z out of the surface)
    normal: vec3<f32>,
    // 0 where light passes freely, 1 where the surface is thick
    thickness: f32,
}
