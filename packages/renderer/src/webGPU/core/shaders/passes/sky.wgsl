// The environment as the background: a fullscreen triangle at the far plane, drawn after the
// opaque walks where nothing else was (depth still at its clear value). Along each pixel's view
// ray it shows what the bake (renderer/passes/EnvironmentBakePass.ts) lit the scene with: the
// atmosphere's sky-view table with the sun's disc added here at full resolution, or the source
// cubemap of the HDRI. Both are rotated and scaled as the shading reads the environment
// (lighting/scene_light.wgsl), so the sky and the light it casts agree.

struct SkyUniforms {
    // Clip space to world: the frame camera's inverse view-projection
    inv_view_proj: mat4x4<f32>,
    // x: 1 when the environment is the atmosphere, 0 for the HDRI's cubemap
    mode: vec4<f32>,
    atmosphere: Atmosphere,
}

@group(0) @binding(0) var<uniform> sky: SkyUniforms;
// Mip 0 of the bake's source cubemap, before the IBL's prefiltering
@group(0) @binding(1) var sky_map: texture_cube<f32>;
@group(0) @binding(2) var sky_view_lut: texture_2d<f32>;
@group(0) @binding(3) var transmittance_lut: texture_2d<f32>;
@group(0) @binding(4) var lut_sampler: sampler;

struct SkyVertexOutput {
    @builtin(position) position: vec4<f32>,
    @location(0) ndc: vec2<f32>,
}

@vertex
fn vs_main(@builtin(vertex_index) index: u32) -> SkyVertexOutput {
    let uv = vec2<f32>(f32((index << 1u) & 2u), f32(index & 2u));
    let ndc = uv * 2.0 - 1.0;
    var output: SkyVertexOutput;
    output.position = vec4<f32>(ndc, 1.0, 1.0);
    output.ndc = ndc;
    return output;
}

@fragment
fn fs_main(input: SkyVertexOutput) -> @location(0) vec4<f32> {
    let near = sky.inv_view_proj * vec4<f32>(input.ndc, 0.0, 1.0);
    // A point before the far plane: an infinite projection maps z = 1 to w = 0
    let ahead = sky.inv_view_proj * vec4<f32>(input.ndc, 0.5, 1.0);
    let dir = normalize(ahead.xyz / ahead.w - near.xyz / near.w);
    let env = env_dir(dir);
    var radiance = textureSampleLevel(sky_map, env_sampler, env, 0.0).rgb;
    if sky.mode.x > 0.5 {
        let a = sky.atmosphere;
        let view = sky_view_uv(a, env);
        let through = transmittance_uv(a, a.radii.z, env.y);
        radiance = textureSampleLevel(sky_view_lut, lut_sampler, view, 0.0).rgb +
            atmosphere_sun_disc(a, env, textureSampleLevel(transmittance_lut, lut_sampler, through, 0.0).rgb);
    }
    return vec4<f32>(radiance * env_scale(), 1.0);
}
