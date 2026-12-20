// frame/types.ts InstanceSurroundings, packed by renderer/instancing/surroundings.ts
struct Surroundings {
    // xyz: where the probe stands, world space; w: the reflections' and irradiance's intensity,
    // 0 for a batch without surroundings of its own
    center: vec4<f32>,
    // The box the reflections are projected onto, world space; w of the first 1 when there is one
    box_min: vec4<f32>,
    box_max: vec4<f32>,
    // The irradiance's spherical harmonics: per channel dot((n, 1)), per channel
    // dot((xy, yz, zz, zx)), then rgb of xx - yy
    sh_a: array<vec4<f32>, 3>,
    sh_b: array<vec4<f32>, 3>,
    sh_c: vec4<f32>,
}
