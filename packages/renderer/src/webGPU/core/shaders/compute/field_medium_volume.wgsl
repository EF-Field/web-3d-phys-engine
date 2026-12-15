// A field medium's cells as a texture the march filters (renderer/passes/FieldMediumStage.ts):
// each cell's extinction from the matter it holds, and the flow at its centre, the mean of the
// faces either side of it (the low boundary face is the first cell's own +face).

const NO_FIELD: u32 = 0xffffffffu;

fn state_at(offset: u32, i: u32) -> f32 {
    if offset == NO_FIELD {
        return 0.0;
    }
    return field_state[offset + i];
}

@compute @workgroup_size(4, 4, 4)
fn cs_field_medium_volume(@builtin(global_invocation_id) id: vec3<u32>) {
    let n = medium.dims.xyz;
    if any(id >= n) {
        return;
    }
    let i = id.x + n.x * (id.y + n.y * id.z);
    let o = medium.offsets;
    let low = vec3<u32>(
        select(i, i - 1u, id.x > 0u),
        select(i, i - n.x, id.y > 0u),
        select(i, i - n.x * n.y, id.z > 0u),
    );
    let flow = 0.5 * vec3<f32>(
        state_at(o.y, i) + state_at(o.y, low.x),
        state_at(o.z, i) + select(0.0, state_at(o.z, low.y), id.y > 0u),
        state_at(o.w, i) + state_at(o.w, low.z),
    );
    let extinction = max(state_at(o.x, i), 0.0) / medium.around.y * medium.optics.x;
    textureStore(medium_volume_out, id, vec4<f32>(flow, extinction));
}
