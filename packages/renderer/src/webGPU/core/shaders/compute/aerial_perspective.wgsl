// The aerial perspective volume (renderer/passes/AerialPerspectiveStage.ts): froxels over the
// camera's view, each holding the light the air between it and the camera scatters toward the
// camera and how much of what lies behind it gets through (Hillaire 2020 §5.4). One thread per
// screen column marches its view ray once, storing the running sums at each slice.

// Slice i ends at distance max · ((i + 1) / n)²: thin near the camera, where the scene is
fn aerial_slice_end(i: u32, n: u32) -> f32 {
    let w = f32(i + 1u) / f32(n);
    return aerial.params.x * w * w;
}

@compute @workgroup_size(8, 8)
fn cs_aerial_perspective(@builtin(global_invocation_id) id: vec3<u32>) {
    let size = textureDimensions(aerial_volume_out);
    if id.x >= size.x || id.y >= size.y {
        return;
    }
    let a = aerial.atmosphere;
    let uv = (vec2<f32>(id.xy) + 0.5) / vec2<f32>(size.xy);
    let ndc = vec2<f32>(uv.x * 2.0 - 1.0, 1.0 - uv.y * 2.0);
    let dir = ndc_view_direction(aerial.inv_view_proj, ndc);
    let origin = vec3<f32>(0.0, a.radii.z + aerial.camera.y / aerial.camera.w, 0.0);
    let sun = a.sun.xyz;
    let phases = atmosphere_phases(a, dot(dir, sun));

    var radiance = vec3<f32>(0.0);
    var throughput = vec3<f32>(1.0);
    var t0 = 0.0;
    for (var i = 0u; i < size.z; i++) {
        let t1 = aerial_slice_end(i, size.z);
        let step = atmosphere_scattering_step(a, origin + dir * (0.5 * (t0 + t1)), sun, phases, t1 - t0);
        radiance += throughput * step.radiance;
        throughput *= step.transmittance;
        t0 = t1;
        textureStore(
            aerial_volume_out,
            vec3<u32>(id.xy, i),
            vec4<f32>(radiance, dot(throughput, vec3<f32>(1.0 / 3.0))),
        );
    }
}
