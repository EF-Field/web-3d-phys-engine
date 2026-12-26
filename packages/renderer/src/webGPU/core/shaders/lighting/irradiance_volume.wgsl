// The indirect light baked at every place of a set, in place of the scene's one environment: the
// volume says how the light is spread and coloured, the scene's ambient intensity how bright it
// is. Sampled through surroundings_sampler (bindings/surroundings_bindings.wgsl).

fn irradiance_volume_cell(world_position: vec3<f32>) -> vec3<f32> {
    return (irradiance_volume.to_cells * vec4<f32>(world_position, 1.0)).xyz;
}

// A world direction along the volume's axes
fn irradiance_volume_direction(n: vec3<f32>) -> vec3<f32> {
    return normalize((irradiance_volume.to_cells * vec4<f32>(n, 0.0)).xyz);
}

// The channels' probes at a place, both along the volume's axes: per channel the irradiance as
// dot(row, (n, 1))
fn irradiance_volume_probe(at: vec3<f32>, n: vec3<f32>) -> mat3x4<f32> {
    let size = irradiance_volume.size.xyz;
    // Half a cell off the surface, so a wall does not read the probes behind it
    let cell = at + 0.5 * n;
    let texel = clamp(cell, vec3<f32>(0.0), size - 1.0) + 0.5;
    // The channels' slabs lie one after the other in z; the clamp keeps the filter within one
    let scale = 1.0 / vec3<f32>(size.xy, 3.0 * size.z);
    var rows: mat3x4<f32>;
    for (var channel = 0u; channel < 3u; channel++) {
        let slab = vec3<f32>(0.0, 0.0, f32(channel) * size.z);
        rows[channel] = textureSampleLevel(
            irradiance_volume_map, surroundings_sampler, (texel + slab) * scale, 0.0);
    }
    return rows;
}

// Whether the volume reaches a place: within a cell of its probes
fn in_irradiance_volume(world_position: vec3<f32>) -> bool {
    let cell = irradiance_volume_cell(world_position);
    return irradiance_volume.size.x > 0.0 &&
        all(cell >= vec3<f32>(-1.0)) && all(cell <= irradiance_volume.size.xyz);
}

fn default_lit_in_irradiance_volume(
    s: DefaultLitSurface,
    view: vec3<f32>,
    world_position: vec3<f32>,
    geometric_normal: vec3<f32>,
) -> vec3<f32> {
    let probe = irradiance_volume_probe(
        irradiance_volume_cell(world_position), irradiance_volume_direction(geometric_normal));
    let level = irradiance_volume.size.w;
    let irradiance = max(vec4<f32>(irradiance_volume_direction(s.normal), 1.0) * probe, vec3<f32>(0.0)) *
        (level * scene_lighting.light_color.w);
    // The environment's reflections, as bright here as the light that reaches the place
    let average = vec3<f32>(probe[0].w, probe[1].w, probe[2].w) * level;
    let reflection = env_cube(reflect(-view, s.normal), s.roughness) * average;
    return default_lit_under(s, view, world_position, irradiance, reflection);
}
