// How a cloud of water droplets passes on a directional light: what a point scatters toward the
// viewer from the light arriving through the cloud between it and the light. Shared by the sky's
// cloud layer and the media drawn in the scene. Needs core/constants.wgsl and
// lighting/scattering_phase.wgsl.

// The water droplets' mean scattering asymmetry
const CLOUD_ASYMMETRY: f32 = 0.85;

// The light a cloud point scatters toward the viewer, per unit of irradiance arriving at
// the cloud and of extinction, `depth` the optical depth toward the light: what arrives unscattered,
// through a forward and a backward lobe, and what the cloud above has diffused, spread evenly.
// The diffused share is the two-stream transmission of a non-absorbing slab,
// (1 + 3/4 (1 - g) depth)^-1 (Meador & Weaver 1980), less the unscattered part: a cloud's
// shaded side and base stay a bright grey instead of going black.
fn cloud_scattering(depth: f32, cos_theta: f32) -> f32 {
    let phase = mix(henyey_greenstein(cos_theta, -0.3), henyey_greenstein(cos_theta, 0.8), 0.7);
    let direct = exp(-depth);
    let diffused = max(1.0 / (1.0 + 0.75 * (1.0 - CLOUD_ASYMMETRY) * depth) - direct, 0.0);
    return direct * phase + diffused / (4.0 * PI);
}
