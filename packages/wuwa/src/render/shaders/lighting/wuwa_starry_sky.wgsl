// M_Char_Com_Special's starry sky (UseStarrySky), added to the emission where TypeMask.z shows it:
// sparks on the bright and the dark texels, a wave of light running along v, and stars on a moving
// Voronoi field that go out by day. Read from the 3.8 material shaders; formulas: wuwa kb
// design/render-pipeline/base-pass-layers.md §4.

// The wave's own pattern is a texture built into the base material, which the export does not name:
// its mean stands in, so the wave runs evenly across u
const WUWA_STARRY_FLOW_PATTERN: f32 = 0.5;

fn wuwa_star_hash(cell: vec3<f32>) -> vec3<f32> {
    return fract(43.0 * sin(vec3<f32>(
        dot(cell, vec3<f32>(1.0, 57.0, 113.0)),
        dot(cell, vec3<f32>(57.0, 113.0, 1.0)),
        dot(cell, vec3<f32>(113.0, 1.0, 57.0)),
    )));
}

// How near the closest star is, 1 at its centre; a small `power` draws it as a cross
fn wuwa_star_field(p: vec3<f32>, power: f32) -> f32 {
    let cell = floor(p);
    let inside = fract(p);
    var nearest = 1.0;
    for (var i = 0; i < 27; i++) {
        let offset = vec3<f32>(f32(i % 3), f32((i / 3) % 3), f32(i / 9)) - vec3<f32>(1.0);
        let d = pow(
            max(abs(offset - inside + wuwa_star_hash(cell + offset)), vec3<f32>(1e-6)),
            vec3<f32>(power),
        );
        nearest = min(nearest, pow(d.x + d.y + d.z, 1.0 / power));
    }
    return 1.0 - nearest;
}

// `color` is the lit color with its PBR block, `sky_mask` TypeMask.z
fn wuwa_starry_sky(
    input: GLTFVertexOutput,
    color: vec3<f32>,
    n: vec3<f32>,
    v: vec3<f32>,
    sky_mask: f32,
) -> vec3<f32> {
    if wuwa_material.use_starry_sky < 0.5 {
        return vec3<f32>(0.0);
    }
    let time = time_data.time;
    let spark = wuwa_material.starry_spark;
    let light = wuwa_material.starry_spark_light;
    let waves = wuwa_material.starry_wave;
    let stars = wuwa_material.starry_stars;
    let uv = wuwa_selected_uv(input, wuwa_material.starry_uv);

    let still = textureSampleBias(sparkle_tex, sparkle_tex_sampler, uv * spark.x, -2.0).rb;
    let drift = vec2<f32>(0.2 * v.x, 0.2 * v.z + time * spark.y);
    let moving = textureSampleBias(sparkle_tex, sparkle_tex_sampler, uv * spark.x + drift, -2.0).rb;
    let away = wuwa_spark_distance();
    let intensity = mix(spark.z, spark.w, away);

    // The wave, bent by how far the surface faces the camera
    let facing = dot(n, mvp.camera_forward);
    let crest = sin(WUWA_TAU * (uv.y * waves.x - time * waves.y - (0.5 + 0.5 * facing) * waves.z)) +
        1.0;
    let wave = wuwa_pow0(0.5 * crest, 3.0) * waves.w;
    let wave01 = clamp(wave, 0.0, 1.0);

    let hour = wuwa_material.time_of_day;
    let day = wuwa_smooth01(clamp(hour - 6.0, 0.0, 1.0)) *
        wuwa_smooth01(clamp(19.0 - hour, 0.0, 1.0)) * (1.0 - stars.y);

    let on_bright = wuwa_pow0(still.x * still.x * intensity * moving.x, light.x) * intensity *
        wuwa_spark_fov() * light.y * color.b;
    let on_dark = wuwa_pow0(
        mix(still.y, still.y * intensity * moving.y, still.y),
        mix(light.x, 1.0, wave01),
    ) * intensity * mix(1.0, mix(light.z, light.w, wave01), day) * (1.0 - color.b);

    let ridge = 3.0 * wuwa_pow0(0.5 * crest + WUWA_STARRY_FLOW_PATTERN - 0.5, 9.0);
    let height = clamp(mix(ridge, wave, 0.5), 0.0, 0.75) * 1.333;
    let night = mix(
        color.b * wuwa_material.starry_flow_low.rgb,
        color * wuwa_material.starry_flow_high.rgb,
        height,
    );
    let flow = mix(night, height * wuwa_material.starry_flow_day.rgb, day) * wave;
    let sky = (on_bright * wave + on_dark) * color + flow;

    let power = wave01 * (0.1 * away + 0.25) + 0.1;
    let star = wuwa_star_field(vec3<f32>(uv * 4.0, time * 0.056), power) * stars.x;
    return sky_mask * (sky + star * star * color * (1.0 - day));
}
