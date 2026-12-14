// Scalar helpers.

// The value's place in [from_min, from_max] carried to [to_min, to_max], not clamped
fn remap(value: f32, from_min: f32, from_max: f32, to_min: f32, to_max: f32) -> f32 {
    return to_min + (value - from_min) / (from_max - from_min) * (to_max - to_min);
}
