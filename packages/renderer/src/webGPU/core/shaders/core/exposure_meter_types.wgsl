// How many bins the meter sorts the picture's luminance into, over log2 of it
const EXPOSURE_METER_BINS: u32 = 64u;

// Packed by ExposureMeterPass (renderer/passes/ExposureMeterPass.ts)
struct ExposureMeterParams {
    // log2 of the luminance of the first bin's lower edge, and bins per stop
    first_stop: f32,
    bins_per_stop: f32,
    // One pixel of each `stride` x `stride` block is read
    stride: u32,
    _pad: u32,
}
