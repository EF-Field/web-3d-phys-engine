// The luminance of the characters, counted into stops (log2) for the auto exposure: one pixel of
// each stride block. The rest of the picture is left out: it is the stage's floor and backdrop, not
// the set the exposure was authored over, which is not drawn.

@compute @workgroup_size(64)
fn cs_clear(@builtin(global_invocation_id) id: vec3<u32>) {
    if id.x < EXPOSURE_METER_BINS {
        atomicStore(&exposure_histogram[id.x], 0u);
    }
}

@compute @workgroup_size(8, 8)
fn cs_histogram(@builtin(global_invocation_id) id: vec3<u32>) {
    let size = textureDimensions(scene_color);
    let pixel = id.xy * exposure_meter.stride;
    if pixel.x >= size.x || pixel.y >= size.y {
        return;
    }
    if textureLoad(character_mask, pixel, 0).r == 0u {
        return;
    }
    let lum = luminance(textureLoad(scene_color, pixel, 0).rgb);
    let at = (log2(max(lum, 1e-8)) - exposure_meter.first_stop) * exposure_meter.bins_per_stop;
    let bin = u32(clamp(at, 0.0, f32(EXPOSURE_METER_BINS - 1u)));
    atomicAdd(&exposure_histogram[bin], 1u);
}
