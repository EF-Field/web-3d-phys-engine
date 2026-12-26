// The environment as the background: a fullscreen triangle at the far plane, drawn after the
// opaque walks where nothing else was (depth still at its clear value). Along each pixel's view
// ray it shows what the bake (renderer/passes/EnvironmentBakePass.ts) lit the scene with: the
// atmosphere's sky-view table with the sun's disc added here at full resolution, or the source
// cubemap of the HDRI. Both are rotated and scaled as the shading reads the environment
// (lighting/scene_light.wgsl), so the sky and the light it casts agree.

// Just above the horizon, clear of the row where the sky meets the ground in either source
const HORIZON_ELEVATION: f32 = 0.01;

@vertex
fn vs_main(@builtin(vertex_index) index: u32) -> FullscreenVertex {
    return fullscreen_vertex(index, FAR_DEPTH);
}

@fragment
fn fs_main(input: FullscreenVertex) -> @location(0) vec4<f32> {
    var ray = ndc_view_direction(sky.inv_view_proj, input.ndc);
    if sky.mode.z > 0.5 && ray.y < HORIZON_ELEVATION {
        ray = normalize(vec3<f32>(ray.x, HORIZON_ELEVATION * length(ray.xz), ray.z));
    }
    let env = env_dir(ray);
    var radiance = textureSampleLevel(sky_map, env_sampler, env, 0.0).rgb;
    if sky.mode.x > 0.5 {
        let a = sky.atmosphere;
        let view = sky_view_uv(a, env);
        let through = transmittance_uv(a, a.radii.z, env.y);
        radiance = textureSampleLevel(sky_view_lut, lut_sampler, view, 0.0).rgb +
            atmosphere_sun_disc(a, env, textureSampleLevel(transmittance_lut, lut_sampler, through, 0.0).rgb);
        if sky.mode.y > 0.5 {
            let cloud = textureSampleLevel(cloud_map, lut_sampler, ndc_to_uv(input.ndc), 0.0);
            radiance = radiance * cloud.a + cloud.rgb;
        }
    }
    return vec4<f32>(radiance * env_scale(), 1.0);
}
