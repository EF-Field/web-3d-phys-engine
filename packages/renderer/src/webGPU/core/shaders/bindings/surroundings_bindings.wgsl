// Needs core/surroundings_types.wgsl. Layout: InstanceStage's group 1.

@group(1) @binding(5) var<uniform> surroundings: Surroundings;
@group(1) @binding(6) var surroundings_map: texture_cube<f32>;
@group(1) @binding(7) var surroundings_sampler: sampler;
