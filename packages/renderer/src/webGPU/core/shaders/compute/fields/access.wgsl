// A field simulation's state as its kernels see it (compute/fields/FieldStage): the params
// uniform, whose struct and the `F_` field constants are generated from the program
// (`<program>/params.wgsl`, composed ahead of this), and every field in one buffer, field after
// field. `kept_state` is bound for the program's `rearrange` kernels only: the state as it stood
// before them.

@group(0) @binding(0) var<uniform> p: FieldParams;
@group(0) @binding(1) var<storage, read_write> state: array<f32>;
@group(0) @binding(2) var<storage, read> kept_state: array<f32>;

fn field(f: u32, i: u32) -> f32 {
    return state[f * u32(p.cells) + i];
}

fn set_field(f: u32, i: u32, value: f32) {
    state[f * u32(p.cells) + i] = value;
}

fn add_field(f: u32, i: u32, value: f32) {
    state[f * u32(p.cells) + i] += value;
}

fn kept_field(f: u32, i: u32) -> f32 {
    return kept_state[f * u32(p.cells) + i];
}
