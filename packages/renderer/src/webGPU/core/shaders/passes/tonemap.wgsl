// Tonemap resolve: HDR scene-color (rgba16float, linear light) + bloom -> LDR.
//
// x exposure (a pre-exposure, which the forward pass bakes into the stored color) ->
// bloom composite (URP's uber-post form, on the exposed color; the bloom chain thresholded
// the same exposed color) -> the color LUT -> manual sRGB encode. The output target is a plain
// rgba8unorm LDR texture holding ENCODED values: the FXAA pass that follows expects
// perceptual-domain input and passes encoded values through to the swapchain untouched — hence
// the explicit encode here instead of an sRGB view.
//
// In the kuro mode (sceneSettings.tonemap) the curve runs here instead, ahead of the LUT, and the
// encode is a pure 2.2 power; see kuro_curve.
//
// The grading chain and the modified ACES curve (TONEMAPPING_ACES_MODIFIED; hgrp-shading-model
// §12.3) are baked into a 3D LUT addressed in LogC (color_lut.wgsl), the way the reference bakes
// its LogLut: every grading stage then sits ahead of the curve in the reference's own position.

// The screen effects (SceneScreenEffects) run in the reference's uber-post position too: the
// radial blur and chromatic aberration take the scene samples, the vignette scales the exposed,
// bloomed colour ahead of the curve.
//
// The bloom composite is URP's uber-post bloom (hgrp-shading-model §15), which runs in this same
// place: on the linear, pre-exposed scene color, ahead of the tone curve. bloom_threshold.wgsl is
// prepended by the pass.

@group(0) @binding(0) var scene_color: texture_2d<f32>;

struct TonemapSettings {
    // x = exposure (sceneSettings.exposure), y = 1 for the kuro tonemap (sceneSettings.tonemap)
    params: vec4<f32>,
    // _BloomThreshold packing (threshold, threshold - knee, 2 knee, 0.25 / knee), the same
    // extraction the prefilter ran, re-run here on the full-res exposed scene for the
    // subtraction
    bloom_threshold: vec4<f32>,
    // x = intensity (_BloomParams.x), the lerp weight toward the bloomed scene; y = subtract
    // (_BloomParams.z), the share of the extracted energy taken back out of the scene
    bloom_params: vec4<f32>,
    bloom_tint: vec4<f32>,
    // xy = the radial centre (uv), z = the blur intensity (0 = off), w = its power
    radial: vec4<f32>,
    // x = the chromatic aberration intensity (0 = off), y = 1 to step along the unit direction
    radial_split: vec4<f32>,
    // rgb = the vignette colour, a = its intensity (0 = off)
    vignette: vec4<f32>,
    // x = the vignette's falloff exponent, y = the x scale of its distance (the aspect when
    // rounded)
    vignette_shape: vec4<f32>,
    // x = 1 for a matte background: the scene was drawn over black, alpha carries the coverage
    output: vec4<f32>,
}
@group(0) @binding(1) var<uniform> tonemap_settings: TonemapSettings;
@group(0) @binding(2) var bloom_tex: texture_2d<f32>;
@group(0) @binding(3) var linear_clamp: sampler;
@group(0) @binding(4) var color_lut: texture_3d<f32>;
@group(0) @binding(5) var scene_depth: texture_depth_2d;

struct TonemapVertexOutput {
    @builtin(position) position: vec4<f32>,
}

// Single fullscreen triangle (covers the viewport, no vertex buffer needed)
@vertex
fn vs_main(@builtin(vertex_index) vertex_index: u32) -> TonemapVertexOutput {
    var positions = array<vec2<f32>, 3>(
        vec2<f32>(-1.0, -3.0),
        vec2<f32>(3.0, 1.0),
        vec2<f32>(-1.0, 1.0),
    );
    var output: TonemapVertexOutput;
    output.position = vec4<f32>(positions[vertex_index], 0.0, 1.0);
    return output;
}

// Linear scene color -> LogC, the LUT's coordinate (Alexa EI 800 constants, as color_lut.wgsl)
fn linear_to_logc(x: vec3<f32>) -> vec3<f32> {
    let curve = 0.244161 * log2(max(x * 5.555556 + 0.047996, vec3<f32>(1e-10))) * 0.30103 + 0.386036;
    let toe = x * 5.301883 + 0.092819;
    return clamp(select(toe, curve, x > vec3<f32>(0.011361)), vec3<f32>(0.0), vec3<f32>(1.0));
}

// The graded, tonemapped linear display color, sampled between the LUT's texel centres
fn color_graded(color: vec3<f32>) -> vec3<f32> {
    let size = f32(textureDimensions(color_lut).x);
    let coordinate = linear_to_logc(color) * ((size - 1.0) / size) + 0.5 / size;
    return textureSampleLevel(color_lut, linear_clamp, coordinate, 0.0).rgb;
}

// The bloom composite: the glow is soft-limited per channel above 0.3 (a pow 0.33 fit,
// continuous at 0.3 — the limit is skipped for the share the subtraction takes care of), the
// energy the prefilter extracted can be taken back out of the scene so the glow replaces the
// highlight it came from, and the intensity is the lerp weight toward that result.
fn bloom_composite(scene: vec3<f32>, bloom: vec3<f32>) -> vec3<f32> {
    let subtract = tonemap_settings.bloom_params.y;
    let limited = pow(max(bloom, vec3<f32>(0.0)), vec3<f32>(0.33)) * 1.4938 - 0.7;
    let glow = select(bloom, limited, bloom * (1.0 - subtract) > vec3<f32>(0.3));
    let extracted = bloom_threshold(scene, tonemap_settings.bloom_threshold);
    let bloomed = scene - extracted * subtract + glow * tonemap_settings.bloom_tint.rgb;
    return mix(scene, bloomed, tonemap_settings.bloom_params.x);
}

fn scene_at(uv: vec2<f32>) -> vec3<f32> {
    return textureSampleLevel(scene_color, linear_clamp, uv, 0.0).rgb;
}

// Radial blur and chromatic aberration share one line from each pixel toward the centre. The
// blur alone averages the pixel with five samples spread over 2.5 steps; the split alone takes
// red at the pixel and green and blue further along; together each channel averages three
// samples, the channels staggered by the split.
fn radial_scene(uv: vec2<f32>) -> vec3<f32> {
    let blur = tonemap_settings.radial.z;
    let split = tonemap_settings.radial_split.x;
    if (blur <= 0.0 && split <= 0.0) {
        return scene_at(uv);
    }
    let offset = uv - tonemap_settings.radial.xy;
    let reach = length(offset);
    var stride = offset * pow(reach, tonemap_settings.radial.w);
    if (tonemap_settings.radial_split.y > 0.5) {
        stride = stride / max(reach, 0.01);
    }
    if (split <= 0.0) {
        var sum = scene_at(uv);
        for (var k = 1; k <= 5; k++) {
            sum += scene_at(uv - stride * (0.5 * f32(k) * blur));
        }
        return sum / 6.0;
    }
    if (blur <= 0.01) {
        return vec3<f32>(
            scene_at(uv).r,
            scene_at(uv - stride * (blur + 2.0 * split)).g,
            scene_at(uv - stride * (2.0 * blur + 3.0 * split)).b,
        );
    }
    var sum = vec3<f32>(0.0);
    for (var j = 0; j < 3; j++) {
        let along = f32(j) * blur;
        sum.r += scene_at(uv - stride * (along + f32(j) * split)).r;
        sum.g += scene_at(uv - stride * (along + f32(j + 1) * split)).g;
        sum.b += scene_at(uv - stride * (along + f32(j + 2) * split)).b;
    }
    return sum / 3.0;
}

fn vignette(color: vec3<f32>, uv: vec2<f32>) -> vec3<f32> {
    let strength = tonemap_settings.vignette.a;
    if (strength <= 0.0) {
        return color;
    }
    var away = abs(uv - vec2<f32>(0.5)) * strength;
    away.x *= tonemap_settings.vignette_shape.y;
    let lit = pow(clamp(1.0 - dot(away, away), 0.0, 1.0), tonemap_settings.vignette_shape.x);
    return color * mix(tonemap_settings.vignette.rgb, vec3<f32>(1.0), lit);
}

// r.KuroTonemapping = 3 (wuwa lighting §6.3.2): Hable's filmic numerator / denominator with no
// white-point normalization, per channel, on the exposed and bloomed color; it peaks a little
// above 1 near x = 2..8 and falls back toward 1 - E/F, hence the saturate. A..F are the engine's
// defaults, no asset overrides them.
const KURO_A: f32 = 60.0;
const KURO_B: f32 = 0.79;
const KURO_C: f32 = 21.4;
const KURO_D: f32 = 64.0;
const KURO_E: f32 = 0.01;
const KURO_F: f32 = 0.36;

fn kuro_curve(c: vec3<f32>) -> vec3<f32> {
    let x = max(c, vec3<f32>(0.0));
    let numerator = x * (KURO_A * x + KURO_C * KURO_B) + KURO_D * KURO_E;
    let denominator = x * (KURO_A * x + KURO_B) + KURO_D * KURO_F;
    return clamp(numerator / denominator - KURO_E / KURO_F, vec3<f32>(0.0), vec3<f32>(1.0));
}

fn srgb_encode(x: vec3<f32>) -> vec3<f32> {
    let lo = x * 12.92;
    let hi = 1.055 * pow(x, vec3<f32>(1.0 / 2.4)) - 0.055;
    return select(hi, lo, x <= vec3<f32>(0.0031308));
}

// The exposed, bloomed scene colour -> the encoded display colour
fn to_display(composed: vec3<f32>) -> vec3<f32> {
    if (tonemap_settings.params.y > 0.5) {
        // The LUT was baked without a curve in this mode: it grades the curve's output
        let display = max(color_graded(kuro_curve(composed)), vec3<f32>(0.0));
        return pow(display, vec3<f32>(1.0 / 2.2));
    }
    return srgb_encode(color_graded(composed));
}

@fragment
fn fs_main(@builtin(position) position: vec4<f32>) -> @location(0) vec4<f32> {
    let uv = position.xy / vec2<f32>(textureDimensions(scene_color));
    let bloom = textureSample(bloom_tex, linear_clamp, uv).rgb;
    let scene = radial_scene(uv) * tonemap_settings.params.x;
    let composed = vignette(bloom_composite(scene, bloom), uv);
    let graded = to_display(composed);
    if (tonemap_settings.output.x < 0.5) {
        return vec4<f32>(graded, 1.0);
    }
    // Over a matte background the picture is the foreground premultiplied over black: the
    // grading's black (lifted by a contrast below 1) is taken back to 0 so the background
    // carries nothing. Coverage is what the geometry covered, the cleared depth (frame/sceneDepth.ts)
    // being the far plane, 0; the post chain antialiases it with the colour.
    let black = to_display(vec3<f32>(0.0));
    let matted = clamp((graded - black) / max(vec3<f32>(1.0) - black, vec3<f32>(1e-4)), vec3<f32>(0.0), vec3<f32>(1.0));
    let covered = textureLoad(scene_depth, vec2<i32>(position.xy), 0) > 0.0;
    return vec4<f32>(matted, select(0.0, 1.0, covered));
}
