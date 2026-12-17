// The cloud layer's noise textures (renderer/passes/CloudStage.ts), filled once: every one tiles,
// so the cloud shader repeats them over the sky without a seam.

const CLOUD_NOISE_SEED: u32 = 7u;

fn texel_uv(id: vec3<u32>, size: vec3<u32>) -> vec3<f32> {
    return (vec3<f32>(id) + 0.5) / vec3<f32>(size);
}

@compute @workgroup_size(4, 4, 4)
fn cs_cloud_shape(@builtin(global_invocation_id) id: vec3<u32>) {
    let size = textureDimensions(cloud_shape_out);
    if any(id >= size) {
        return;
    }
    let uv = texel_uv(id, size);
    let perlin = tileable_perlin_fbm(uv, 4, 4, CLOUD_NOISE_SEED);
    let worley = tileable_worley_fbm(uv, 4, CLOUD_NOISE_SEED + 10u);
    // Gradient noise whose low values the cellular noise lifts: billows with soft gaps
    let perlin_worley = clamp(remap(perlin, 0.0, 1.0, worley, 1.0), 0.0, 1.0);
    textureStore(cloud_shape_out, id, vec4<f32>(
        perlin_worley,
        tileable_worley_fbm(uv, 4, CLOUD_NOISE_SEED + 20u),
        tileable_worley_fbm(uv, 8, CLOUD_NOISE_SEED + 30u),
        tileable_worley_fbm(uv, 16, CLOUD_NOISE_SEED + 40u),
    ));
}

@compute @workgroup_size(4, 4, 4)
fn cs_cloud_detail(@builtin(global_invocation_id) id: vec3<u32>) {
    let size = textureDimensions(cloud_detail_out);
    if any(id >= size) {
        return;
    }
    let uv = texel_uv(id, size);
    textureStore(cloud_detail_out, id, vec4<f32>(
        tileable_worley_fbm(uv, 2, CLOUD_NOISE_SEED + 50u),
        tileable_worley_fbm(uv, 4, CLOUD_NOISE_SEED + 60u),
        tileable_worley_fbm(uv, 8, CLOUD_NOISE_SEED + 70u),
        1.0,
    ));
}

@compute @workgroup_size(8, 8)
fn cs_cloud_weather(@builtin(global_invocation_id) id: vec3<u32>) {
    let size = textureDimensions(cloud_weather_out);
    if any(id.xy >= size) {
        return;
    }
    let uv = vec3<f32>((vec2<f32>(id.xy) + 0.5) / vec2<f32>(size), 0.0);
    let coverage = tileable_perlin_fbm(uv, 6, 5, CLOUD_NOISE_SEED + 80u);
    let kind = tileable_perlin_fbm(uv, 3, 3, CLOUD_NOISE_SEED + 90u);
    textureStore(cloud_weather_out, id.xy, vec4<f32>(coverage, kind, 0.0, 1.0));
}
