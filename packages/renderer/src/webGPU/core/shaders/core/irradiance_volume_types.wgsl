// frame/types.ts InstanceIrradiance, packed by renderer/instancing/surroundings.ts
struct IrradianceVolume {
    // World space to probes along the volume's axes, the first at 0
    to_cells: mat4x4<f32>,
    // xyz: how many probes along each axis, 0 for a batch without a volume; w: what
    // brings its reference irradiance to 1
    size: vec4<f32>,
}
