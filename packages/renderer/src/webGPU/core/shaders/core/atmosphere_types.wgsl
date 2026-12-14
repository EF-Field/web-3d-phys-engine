// The physical atmosphere's parameters (renderer/sceneEnvironment.ts packAtmosphere) and the
// medium at one altitude (lighting/atmosphere.wgsl). Kilometres, coefficients per kilometre.

struct Atmosphere {
    // x: the ground's radius, y: the top's radius, z: the observer's radius, w: Mie's
    // asymmetry g
    radii: vec4<f32>,
    // rgb: Rayleigh scattering at the ground; w: -1 / its scale height
    rayleigh: vec4<f32>,
    // x: Mie scattering at the ground, y: its extinction; w: -1 / its scale height
    mie: vec4<f32>,
    // rgb: ozone absorption at the peak of its layer; w: unused
    ozone: vec4<f32>,
    // x: the altitude of the ozone layer's peak, y: its half width
    ozone_layer: vec4<f32>,
    // rgb: the ground's albedo
    ground_albedo: vec4<f32>,
    // xyz: toward the sun; w: cos of the disc's angular radius
    sun: vec4<f32>,
}

struct AtmosphereMedium {
    scattering: vec3<f32>,
    extinction: vec3<f32>,
    rayleigh: vec3<f32>,
    mie: f32,
}
