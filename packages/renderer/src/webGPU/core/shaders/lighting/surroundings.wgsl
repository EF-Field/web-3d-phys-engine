// The light of the room a batch stands in, as its reflection probe saw it, in place of the scene's
// key light and environment.

fn surroundings_irradiance(n: vec3<f32>) -> vec3<f32> {
    let linear = vec4<f32>(n, 1.0);
    let quadratic = vec4<f32>(n.xy * n.yz, n.zz * n.zx);
    let a = surroundings.sh_a;
    let b = surroundings.sh_b;
    let sh = vec3<f32>(dot(a[0], linear), dot(a[1], linear), dot(a[2], linear)) +
        vec3<f32>(dot(b[0], quadratic), dot(b[1], quadratic), dot(b[2], quadratic)) +
        surroundings.sh_c.rgb * (n.x * n.x - n.y * n.y);
    return max(sh, vec3<f32>(0.0)) * surroundings.center.w;
}

// What the probe's box shows from `world_position` along `dir`: the cubemap toward the point of
// the box the ray meets
fn surroundings_reflection(
    world_position: vec3<f32>,
    dir: vec3<f32>,
    roughness: f32,
) -> vec3<f32> {
    var toward = dir;
    if surroundings.box_min.w > 0.0 {
        let ray = select(dir, vec3<f32>(1e-6), abs(dir) < vec3<f32>(1e-6));
        let exits = max(
            (surroundings.box_max.xyz - world_position) / ray,
            (surroundings.box_min.xyz - world_position) / ray,
        );
        let distance = max(min(exits.x, min(exits.y, exits.z)), 0.0);
        toward = world_position + ray * distance - surroundings.center.xyz;
    }
    return textureSampleLevel(surroundings_map, surroundings_sampler, toward, env_mip(roughness)).rgb *
        surroundings.center.w;
}

fn default_lit_in_surroundings(
    s: DefaultLitSurface,
    view: vec3<f32>,
    world_position: vec3<f32>,
) -> vec3<f32> {
    let lit = default_lit_local_lights(s, view, world_position) + default_lit_indirect(
        s,
        view,
        surroundings_irradiance(s.normal),
        surroundings_reflection(world_position, reflect(-view, s.normal), s.roughness),
    );
    return lit * sample_characters_fill_shadow(world_position, s.normal);
}
