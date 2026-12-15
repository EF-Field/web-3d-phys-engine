// Phase functions of scattering media, normalized over the sphere. Needs core/constants.wgsl.

// Henyey-Greenstein: a single forward (g > 0) or backward (g < 0) lobe, normalized over the sphere
fn henyey_greenstein(cos_theta: f32, g: f32) -> f32 {
    let g2 = g * g;
    let denom = max(1.0 + g2 - 2.0 * g * cos_theta, 1e-4);
    return (1.0 - g2) / (4.0 * PI * denom * sqrt(denom));
}
