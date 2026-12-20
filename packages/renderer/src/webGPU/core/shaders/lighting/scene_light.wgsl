// The scene's light sources as every shading model reads them — the key light's direction and
// the baked environment (irradiance, prefiltered cube, split-sum BRDF fit) — shared by the
// character shading and the Default Lit model (default_lit.wgsl). Reads only the group-3 frame
// bindings.

fn key_light_dir() -> vec3<f32> {
    return normalize(scene_lighting.light_dir.xyz);
}

// The model reads two environment sources the exported data does not carry — the character
// cubemap `_CharMaxCubemap` and the scene's irradiance-volume probe (L1 SH). Both are baked here from
// one environment (renderer/passes/EnvironmentBakePass.ts) and scaled together so the probe
// path's ambient intensity — its peak irradiance x _EnvironmentGlobalParams0.x — comes out as
// sceneSettings.ambientIntensity (scene_lighting.light_color.w).

// _EnvironmentGlobalParams0.x of the reference scene (hgrp-shading-model §0); _CharacterParams12.w = 0 and
// _ExposureWithMiscParams.x = 1 leave it as the probe path's envI
const ENV_GLOBAL_INTENSITY: f32 = 1.67;

// World direction to the environment's frame: the inverse of its rotation about the up axis
fn env_dir(dir: vec3<f32>) -> vec3<f32> {
    let c = scene_lighting.env_params.x;
    let s = scene_lighting.env_params.y;
    return vec3<f32>(c * dir.x - s * dir.z, dir.y, s * dir.x + c * dir.z);
}

// The factor that brings the baked environment to the requested ambient intensity
fn env_scale() -> f32 {
    return scene_lighting.light_color.w /
        max(environment_sh.peak.x * ENV_GLOBAL_INTENSITY, 1e-4);
}

// The probe's irradiance along n as the shader's probe path takes it: max(SH . (n, 1), 0) x envI
fn env_irradiance(n: vec3<f32>) -> vec3<f32> {
    let d = vec4<f32>(env_dir(n), 1.0);
    let sh = environment_sh;
    return max(vec3<f32>(dot(sh.r, d), dot(sh.g, d), dot(sh.b, d)), vec3<f32>(0.0)) *
        (ENV_GLOBAL_INTENSITY * env_scale());
}

fn env_mip(roughness: f32) -> f32 {
    return max(1.2 * log2(max(roughness, 0.001)) + 5.0, 0.0);
}

// The character cubemap along `dir`, at the mip the shader picks for `roughness`:
// 1.2 log2(r) + 5 (§1.10) — the bake prefilters each mip for exactly that roughness
fn env_cube(dir: vec3<f32>, roughness: f32) -> vec3<f32> {
    return textureSampleLevel(env_map, env_sampler, env_dir(dir), env_mip(roughness)).rgb *
        env_scale();
}

// The split-sum environment BRDF (Karis 2013) as an analytic fit in the manner of Lazarov 2013:
// two rational functions of n.v and roughness giving the F0 scale A and the bias B
// (specular = cube x (F0 A + B)). The coefficients are fitted to match the reference renders.
fn env_brdf(ndotv: f32, roughness: f32) -> vec2<f32> {
    let nv2 = ndotv * ndotv;
    let nv3 = nv2 * ndotv;
    let r2 = roughness * roughness;
    let r6 = r2 * r2 * r2;
    let a_num = (0.0365463 + 3.32707 * ndotv) + (9.0632 - 9.04756 * ndotv) * r2;
    let a_den = (1.0 + 3.59685 * nv2 - 1.36772 * nv3) +
        (9.04401 - 16.3174 * nv2 + 9.22949 * nv3) * r2 +
        (5.56589 + 19.7886 * nv2 - 20.2123 * nv3) * r6;
    let b_num = (0.99044 - 1.28514 * ndotv) + (1.29678 - 0.755907 * ndotv) * r2;
    let b_den = (1.0 + 2.92338 * ndotv + 59.4188 * nv3) +
        (20.3225 - 27.0302 * ndotv + 222.592 * nv3) * r2 +
        (121.563 + 626.13 * ndotv + 316.627 * nv3) * r6;
    return vec2<f32>(a_num / a_den, b_num / b_den);
}
