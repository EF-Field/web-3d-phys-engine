// Vertex input of a particle draw (frame/types.ts ParticleBatch). Buffer 0 is the per-vertex
// shape: the unit quad (position in [-0.5, 0.5]², normal +z, tangent +x/+w) for billboard modes,
// the particle mesh for mesh mode. Buffer 1 is the per-instance record, laid out as
// PARTICLE_INSTANCE — the locations below must match its offsets (webGPU/core/pipeline/vertexLayouts.ts).
struct ParticleVertexInput {
    @location(0) position: vec3<f32>,
    @location(1) normal: vec3<f32>,
    @location(2) uv: vec2<f32>,
    @location(3) inst_position: vec3<f32>,
    @location(4) inst_size: vec3<f32>,
    @location(5) inst_rotation: vec3<f32>,
    @location(6) inst_age_percent: f32,
    @location(7) inst_color: vec4<f32>,
    @location(8) inst_velocity: vec3<f32>,
    @location(9) inst_frame: f32,
    @location(10) inst_custom1: vec4<f32>,
    @location(11) inst_custom2: vec4<f32>,
    @location(12) inst_random: f32,
    @location(13) vertex_color: vec4<f32>,
    @location(14) uv1: vec2<f32>,
    @location(15) tangent: vec4<f32>,
}

// Per-batch parameters (one per ParticleBatch), bound with the draw's transform in group 1.
struct ParticleBatchUniforms {
    // The system's world matrix (local alignment; mesh particles simulated in local space)
    world_matrix: mat4x4<f32>,
    // xyz: renderer pivot; w: render mode (0 billboard, 1 stretched, 2 horizontal, 3 vertical, 4 mesh,
    // 5 trail)
    pivot_mode: vec4<f32>,
    // xyz: renderer flip; w: alignment (0 view, 1 world, 2 local, 3 facing, 4 velocity)
    flip_alignment: vec4<f32>,
    // x: lengthScale, y: velocityScale (stretched); zw: texture-sheet tiles
    stretch_sheet: vec4<f32>,
    // x: minParticleSize, y: maxParticleSize (fraction of viewport span),
    // z: cameraVelocityScale (stretched), w: bit 0 = explicit maxParticleSize present
    size_bounds_cam: vec4<f32>,
    // xyz: camera world velocity (world units/s, for cameraVelocityScale); w: unused
    camera_velocity: vec4<f32>,
}

// A particle vertex after expansion (core/particle_expand.wgsl `particle_expand`): world
// space, with the quad / mesh uv already mapped onto the current texture-sheet frame.
struct ParticleVertex {
    position_ws: vec3<f32>,
    normal_ws: vec3<f32>,
    tangent_ws: vec4<f32>,
    uv: vec2<f32>,
    // uv of the next texture-sheet frame and the blend toward it (Unity's animBlend stream)
    uv_next: vec2<f32>,
    frame_blend: f32,
    // The vertex color: the instance color, or a trail's color at this end
    color: vec4<f32>,
}
