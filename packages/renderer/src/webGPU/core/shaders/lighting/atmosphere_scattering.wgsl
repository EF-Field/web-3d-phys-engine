// The atmosphere lit by the sun, read from its tables (compute/atmosphere_luts.wgsl): the
// sunlight at a point, the multiple scattering there, and what one stretch of a view ray adds
// and lets through. Shared by the sky-view table and the aerial perspective volume.
// Needs lighting/atmosphere.wgsl and the bindings transmittance_lut, multiscattering_lut and
// lut_sampler.

// The sun's light reaching radius r, cos sun zenith mu_sun: the transmittance to the top,
// nothing where the planet stands in the way
fn atmosphere_sunlight(a: Atmosphere, r: f32, mu_sun: f32) -> vec3<f32> {
    if ray_to_ground(r, mu_sun, a.radii.x) > 0.0 {
        return vec3<f32>(0.0);
    }
    let uv = transmittance_uv(a, r, mu_sun);
    return textureSampleLevel(transmittance_lut, lut_sampler, uv, 0.0).rgb;
}

fn atmosphere_multiscattering(a: Atmosphere, r: f32, mu_sun: f32) -> vec3<f32> {
    let uv = multiscattering_uv(a, r, mu_sun);
    return textureSampleLevel(multiscattering_lut, lut_sampler, uv, 0.0).rgb;
}

// The sunlight the ground reflects diffusely where a ray meets it, cos sun zenith mu_ground
fn atmosphere_ground(a: Atmosphere, mu_ground: f32) -> vec3<f32> {
    return atmosphere_sunlight(a, a.radii.x + 1e-4, mu_ground) * max(mu_ground, 0.0) *
        a.ground_albedo.rgb / PI;
}

// Rayleigh's and the aerosols' phase for the angle between the view ray and the sun
fn atmosphere_phases(a: Atmosphere, cos_theta: f32) -> vec2<f32> {
    return vec2<f32>(rayleigh_phase(cos_theta), mie_phase(cos_theta, a.radii.w));
}

struct AtmosphereStep {
    // The light the stretch scatters toward the viewer, as seen from its near end
    radiance: vec3<f32>,
    transmittance: vec3<f32>,
}

// A stretch dt long of a view ray around p (planet-centred): single scattering of the sun and
// the multiple scattering's isotropic transfer, integrated exactly over the stretch's own
// extinction
fn atmosphere_scattering_step(
    a: Atmosphere,
    p: vec3<f32>,
    sun: vec3<f32>,
    phases: vec2<f32>,
    dt: f32,
) -> AtmosphereStep {
    let radius = length(p);
    let mu_sun = dot(p, sun) / radius;
    let medium = atmosphere_medium(a, radius - a.radii.x);
    var step: AtmosphereStep;
    step.transmittance = exp(-medium.extinction * dt);
    // ∫ over the stretch of its own transmittance, per unit of the source: (1 - e^-σΔt) / σ
    let integral = (1.0 - step.transmittance) / max(medium.extinction, vec3<f32>(1e-8));
    let single = (medium.rayleigh * phases.x + vec3<f32>(medium.mie * phases.y)) *
        atmosphere_sunlight(a, radius, mu_sun);
    let multiple = medium.scattering * atmosphere_multiscattering(a, radius, mu_sun);
    step.radiance = integral * (single + multiple);
    return step;
}
