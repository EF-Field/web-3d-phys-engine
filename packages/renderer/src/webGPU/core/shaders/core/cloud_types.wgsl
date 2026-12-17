// The cloud layer and the cloud stage's uniforms (renderer/sceneEnvironment.ts packCloudLayer,
// renderer/passes/CloudStage.ts). Kilometres, coefficients per kilometre. Needs
// core/atmosphere_types.wgsl.

struct CloudLayer {
    // x: the base's altitude, y: the top's, z: the coverage term, which thresholds the noise
    // (packCloudLayer derives it from the share of the sky covered), w: the extinction at full
    // density
    altitude: vec4<f32>,
    // x: the clouds' kind, 0 stratus .. 1 cumulonimbus; yz: the wind over the ground (x, z), km/s;
    // w: the wind's time, s
    motion: vec4<f32>,
    // x: the share of the sky covered
    cover: vec4<f32>,
}

struct Clouds {
    // Clip space to the environment's frame, as AerialPerspective.inv_view_proj
    inv_view_proj: mat4x4<f32>,
    // Last frame's view-projection in the environment's frame, for carrying a direction's
    // history over
    previous_view_proj: mat4x4<f32>,
    // xyz: the camera in the environment's frame, world units; w: world units per kilometre
    camera: vec4<f32>,
    // x: the frame's index, y: the share of history kept (0: none), z: the aerial perspective
    // volume's farthest distance, km
    frame: vec4<f32>,
    layer: CloudLayer,
    atmosphere: Atmosphere,
}
