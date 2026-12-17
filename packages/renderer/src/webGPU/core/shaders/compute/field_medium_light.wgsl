// How deep each cell of a field medium lies in its matter (renderer/passes/FieldMediumStage.ts):
// the optical depth from the cell's centre to the grid's edge toward the key light, up and down,
// which the march lights it by.

const LIGHT_STEPS: u32 = 16u;

// Cells from c to the grid's edge along dir
fn cells_out(c: vec3<f32>, dir: vec3<f32>, n: vec3<f32>) -> f32 {
    let away = select(vec3<f32>(1.0), dir, abs(dir) > vec3<f32>(1e-5));
    let reach = select(vec3<f32>(1e9), (select(vec3<f32>(0.0), n, dir > vec3<f32>(0.0)) - c) / away,
        abs(dir) > vec3<f32>(1e-5));
    return max(min(min(reach.x, reach.y), reach.z), 0.0);
}

fn depth_along(c: vec3<f32>, dir: vec3<f32>, n: vec3<f32>) -> f32 {
    let step = cells_out(c, dir, n) / f32(LIGHT_STEPS);
    var sum = 0.0;
    for (var i = 0u; i < LIGHT_STEPS; i++) {
        let at = c + dir * (step * (f32(i) + 0.5));
        sum += textureSampleLevel(medium_volume, medium_volume_sampler, at / n, 0.0).a;
    }
    return sum * step * medium.origin.w / medium.optics.z;
}

@compute @workgroup_size(4, 4, 4)
fn cs_field_medium_light(@builtin(global_invocation_id) id: vec3<u32>) {
    if any(id >= medium.dims.xyz) {
        return;
    }
    let n = vec3<f32>(medium.dims.xyz);
    let c = vec3<f32>(id) + 0.5;
    textureStore(medium_light_out, id, vec4<f32>(
        depth_along(c, medium.light.xyz, n),
        depth_along(c, vec3<f32>(0.0, 1.0, 0.0), n),
        depth_along(c, vec3<f32>(0.0, -1.0, 0.0), n),
        0.0,
    ));
}
