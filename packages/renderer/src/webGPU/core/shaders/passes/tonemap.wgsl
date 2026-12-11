// Tonemap resolve: HDR scene-color (rgba16float, linear light) + bloom -> LDR.
//
// x exposure (a pre-exposure, which the forward pass bakes into the stored color) ->
// bloom composite (URP's uber-post form, on the exposed color; the bloom chain thresholded
// the same exposed color) -> a modified ACES curve -> manual sRGB encode. The output
// target is a plain rgba8unorm LDR texture holding ENCODED
// values: the FXAA pass that follows expects perceptual-domain input and passes encoded values
// through to the swapchain untouched — hence the explicit encode here instead of an sRGB view.
//
// The curve is a modified ACES tonemap matched to the reference look
// (TONEMAPPING_ACES_MODIFIED; hgrp-shading-model §12.3): the scene color goes
// to ACEScg (AP1), a rational fit of the ACES RRT+ODT is applied per channel, the result comes
// back to linear sRGB desaturated by 7% about the AP1 luma, and bright pixels are pulled toward
// their max-normalized color — a colored highlight keeps its hue instead of bleaching, a
// neutral one goes to white. Middle grey 0.18 lands at 0.10 display-linear (the standard ACES
// look), a third of what the Narkowicz fit gave; the lighting levels are calibrated against
// this curve. Of the reference grading stages (color filter, white balance, ACEScc contrast,
// split toning, curves, HSV) only the color filter is reproduced, in its own position ahead of
// the curve; the rest sit at identity by default, and `grade` below stands in for them.
//
// The screen effects (SceneScreenEffects) run in the reference's uber-post position too: the
// radial blur and chromatic aberration take the scene samples, the vignette scales the exposed,
// bloomed colour ahead of the curve.
//
// The bloom composite is URP's uber-post bloom (hgrp-shading-model §15), which runs in this same
// place: on the linear, pre-exposed scene color, ahead of the tone curve. bloom_threshold.wgsl is
// prepended by the pass.

@group(0) @binding(0) var scene_color: texture_2d<f32>;

struct TonemapSettings {
    // x = exposure (sceneSettings.exposure), y = post-tonemap contrast, z = post-tonemap saturation,
    // w = pre-tonemap linear saturation (VFXPPColorAdjustments)
    params: vec4<f32>,
    // rgb = the color filter, a linear multiplier in AP1 ahead of the curve — the position the
    // reference grading applies it in (_ColorGradingCB_ColorFilter right after AP0->AP1,
    // before every other grading stage). Ahead of the curve it moves the mid-tones and still
    // lets a bright pixel bleach toward white, which a gain applied after the curve cannot do.
    color_filter: vec4<f32>,
    // _BloomThreshold packing (threshold, threshold - knee, 2 knee, 0.25 / knee), the same
    // extraction the prefilter ran, re-run here on the full-res exposed scene for the
    // subtraction
    bloom_threshold: vec4<f32>,
    // x = intensity (_BloomParams.x), the lerp weight toward the bloomed scene; y = subtract
    // (_BloomParams.z), the share of the extracted energy taken back out of the scene;
    // z = additiveIntensity (VFXPPBloom); w = useAdditiveMode (0/1)
    bloom_params: vec4<f32>,
    bloom_tint: vec4<f32>,
    // xy = the radial centre (uv), z = the blur intensity (0 = off), w = its power
    radial: vec4<f32>,
    // x = the chromatic aberration intensity (0 = off), y = radial blur averageSteps,
    // z = chromatic aberration averageStep, w = combined sample count (6 or 3)
    radial_split: vec4<f32>,
    // rgb = the vignette colour, a = its intensity (0 = off)
    vignette: vec4<f32>,
    // x = the vignette's falloff exponent, y = the x scale of its distance (the aspect when
    // rounded), z = blink mode (1 = eye-blink lerp toward vignette color)
    vignette_shape: vec4<f32>,
    // VFXPPBWFlash (HGRP/PostProcessing/UberPost Pass[2] 'UberPost_BWFlash'):
    // _BWFlashThreshold: x = bwThreshold, y = colorBias, z = colorInverse (0/1), w = maskUsePolarUV (0/1)
    bw_threshold: vec4<f32>,
    // _BWFlashParams: xy = centerPosition, zw = flashTexSpeed
    bw_params: vec4<f32>,
    // _BWFlashParams2: xy = flashTexTiling, zw = flashTexOffset
    bw_params2: vec4<f32>,
    // _BWFlashParams3: xy = maskTexTiling, zw = maskTexOffset
    bw_params3: vec4<f32>,
    // _BWFlashParams4: xy = flashIntensity, z = maskIntensity, w = bwSceneLerp (0 = off)
    bw_params4: vec4<f32>,
    // _BWFlashColor: rgb = flashColor, a = useFlashTex (0/1)
    bw_flash_color: vec4<f32>,
    // _BWBackGroundColor: rgb = backGroundColor, a = useMaskTex (0/1)
    bw_bg_color: vec4<f32>,
    // x = elapsed shader time (_Time.y for flashTexSpeed), yzw unused
    bw_extra: vec4<f32>,
    // ShadowsMidtonesHighlights (URP Volume; smh_shadows.w = 1 when active, 0 = no-op):
    smh_shadows: vec4<f32>,
    smh_midtones: vec4<f32>,
    smh_highlights: vec4<f32>,
    // x = shadowsStart, y = shadowsEnd, z = highlightsStart, w = highlightsEnd
    smh_ranges: vec4<f32>,
}
@group(0) @binding(1) var<uniform> tonemap_settings: TonemapSettings;
@group(0) @binding(2) var bloom_tex: texture_2d<f32>;
@group(0) @binding(3) var linear_clamp: sampler;
@group(0) @binding(4) var bw_flash_tex: texture_2d<f32>;
@group(0) @binding(5) var bw_mask_tex: texture_2d<f32>;
@group(0) @binding(6) var bw_flash_sampler: sampler;
@group(0) @binding(7) var bw_mask_sampler: sampler;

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

// Linear sRGB (D65) <-> ACEScg (AP1, D60 via Bradford), the pair the LUT builder composes
// from its sRGB -> AP0 and AP0 -> AP1 matrices. Column-major constructors: each vec3 is a
// column, so the rows read across the three.
const SRGB_TO_AP1: mat3x3<f32> = mat3x3<f32>(
    vec3<f32>(0.6130974, 0.0701937, 0.0206156),
    vec3<f32>(0.3395231, 0.9163539, 0.1095698),
    vec3<f32>(0.0473795, 0.0134524, 0.8698146),
);
const AP1_TO_SRGB: mat3x3<f32> = mat3x3<f32>(
    vec3<f32>(1.7050515, -0.1302571, -0.0240033),
    vec3<f32>(-0.6217907, 1.1408029, -0.1289688),
    vec3<f32>(-0.0832587, -0.0105482, 1.1529716),
);
// Luminance weights of AP1
const AP1_LUMA: vec3<f32> = vec3<f32>(0.2722290, 0.6740820, 0.0536895);

// The RRT+ODT fit of the LUT builder, per channel in AP1: x (2.785 x + 0.108) / (x (2.936 x
// + 0.887) + 0.807), capped at 1.
fn aces_modified_curve(x: vec3<f32>) -> vec3<f32> {
    let denominator = clamp(
        vec3<f32>(1.0) / (x * (x * 2.9360449 + 0.8871220) + 0.8068890),
        vec3<f32>(1e-4),
        vec3<f32>(1e4),
    );
    return clamp(x * (x * 2.7850850 + 0.1077720) * denominator, vec3<f32>(0.0), vec3<f32>(1.0));
}

// URP ShadowsMidtonesHighlights in linear AP1 space (LutBuilder3D.hlsl)
fn apply_smh(ap1: vec3<f32>) -> vec3<f32> {
    if (tonemap_settings.smh_shadows.w <= 0.5) {
        return ap1;
    }
    let luma = dot(ap1, AP1_LUMA);
    let r = tonemap_settings.smh_ranges;
    let sw = 1.0 - smoothstep(r.x, max(r.y, r.x + 1e-4), luma);
    let hw = smoothstep(r.z, max(r.w, r.z + 1e-4), luma);
    let mw = max(1.0 - sw - hw, 0.0);
    return max(
        ap1 * (
            tonemap_settings.smh_shadows.rgb * sw +
            tonemap_settings.smh_midtones.rgb * mw +
            tonemap_settings.smh_highlights.rgb * hw
        ),
        vec3<f32>(0.0),
    );
}

// Linear sRGB scene color -> linear sRGB display color.
fn aces_modified_tonemap(color: vec3<f32>) -> vec3<f32> {
    var ap1 = max(SRGB_TO_AP1 * color * tonemap_settings.color_filter.rgb, vec3<f32>(0.0));
    // Pre-tonemap linear saturation before the ACES curve
    let linear_sat = tonemap_settings.params.w;
    if (linear_sat != 1.0) {
        ap1 = max(mix(vec3<f32>(dot(ap1, AP1_LUMA)), ap1, linear_sat), vec3<f32>(0.0));
    }
    ap1 = apply_smh(ap1);
    let toned = aces_modified_curve(ap1);
    let display = AP1_TO_SRGB * mix(vec3<f32>(dot(toned, AP1_LUMA)), toned, 0.93);
    // Bright pixels (pre-curve AP1 luma from 0.5 up to 2) blend toward their max-normalized
    // color: hue preserved, the brightest channel at 1.
    let normalized = clamp(display / max(max(display.r, max(display.g, display.b)), 1e-5), vec3<f32>(0.0), vec3<f32>(1.0));
    let bright = clamp((dot(ap1, AP1_LUMA) - 0.5) * 0.6666667, 0.0, 1.0);
    return clamp(mix(display, normalized, bright), vec3<f32>(0.0), vec3<f32>(1.0));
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
    var result = mix(scene, bloomed, tonemap_settings.bloom_params.x);
    if (tonemap_settings.bloom_params.w > 0.5) {
        result += bloom * tonemap_settings.bloom_tint.rgb * tonemap_settings.bloom_params.z;
    }
    return result;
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
    let shaped = offset * pow(reach, tonemap_settings.radial.w);
    let unit_shaped = shaped / max(reach, 0.01);
    let rb_stride = select(shaped, unit_shaped, tonemap_settings.radial_split.y > 0.5);
    let ca_stride = select(shaped, unit_shaped, tonemap_settings.radial_split.z > 0.5);
    if (split <= 0.0) {
        var sum = scene_at(uv);
        for (var k = 1; k <= 5; k++) {
            sum += scene_at(uv - rb_stride * (0.5 * f32(k) * blur));
        }
        return sum / 6.0;
    }
    if (blur <= 0.01) {
        return vec3<f32>(
            scene_at(uv).r,
            scene_at(uv - rb_stride * blur - ca_stride * (2.0 * split)).g,
            scene_at(uv - rb_stride * (2.0 * blur) - ca_stride * (3.0 * split)).b,
        );
    }
    let taps = i32(max(tonemap_settings.radial_split.w, 3.0));
    let scale = 3.0 / f32(taps);
    var sum = vec3<f32>(0.0);
    for (var j = 0; j < taps; j++) {
        let fj = f32(j) * scale;
        let rb_off = rb_stride * (fj * blur);
        sum.r += scene_at(uv - rb_off - ca_stride * (fj * split)).r;
        sum.g += scene_at(uv - rb_off - ca_stride * ((fj + 1.0) * split)).g;
        sum.b += scene_at(uv - rb_off - ca_stride * ((fj + 2.0) * split)).b;
    }
    return sum / f32(taps);
}

fn vignette(color: vec3<f32>, uv: vec2<f32>) -> vec3<f32> {
    let strength = tonemap_settings.vignette.a;
    if (strength <= 0.0) {
        return color;
    }
    var away = abs(uv - vec2<f32>(0.5)) * strength;
    away.x *= tonemap_settings.vignette_shape.y;
    let lit = pow(clamp(1.0 - dot(away, away), 0.0, 1.0), tonemap_settings.vignette_shape.x);
    if (tonemap_settings.vignette_shape.z > 0.5) {
        return mix(tonemap_settings.vignette.rgb, color, lit);
    }
    return color * mix(tonemap_settings.vignette.rgb, vec3<f32>(1.0), lit);
}

// Black-and-white flash impact post-effect:
// thresholds the pre-tonemap composed red channel with optional polar radial flash texture and
// planar/polar mask texture, smoothstepped across [(1 - thresh) - bias, thresh - bias] (where
// thresh = lerp(bwThreshold, 1 - bwThreshold, colorInverse)), and lerps the display sRGB color
// toward mix(backGroundColor, flashColor, s) by bwSceneLerp.
fn bw_flash(composed: vec3<f32>, display_srgb: vec3<f32>, uv: vec2<f32>) -> vec3<f32> {
    let scene_lerp = tonemap_settings.bw_params4.w;
    if (scene_lerp <= 0.0) {
        return display_srgb;
    }

    let thresh_raw = tonemap_settings.bw_threshold.x;
    let color_bias = tonemap_settings.bw_threshold.y;
    let inv = tonemap_settings.bw_threshold.z;
    let use_polar_mask = tonemap_settings.bw_threshold.w;

    // Invert threshold: mix(thresh_raw, 1 - thresh_raw, inv)
    let thresh = thresh_raw + inv - 2.0 * thresh_raw * inv;
    let edge0 = (1.0 - thresh) - color_bias;
    let edge1 = thresh - color_bias;

    // Unity screen UV: v = 0 bottom, v = 1 top
    let u_uv = vec2<f32>(uv.x, 1.0 - uv.y);
    let p_uncentered = u_uv - tonemap_settings.bw_params.xy;
    let p = p_uncentered - vec2<f32>(0.5);
    let polar_uv = vec2<f32>(
        (atan2(p.x, p.y) + 3.14159265) * 0.15915494,
        length(p) * 2.0,
    );

    var val = composed.r;

    // BWFLASHTEX: polar radial flash texture (sampled with flipped V for top-down PNG orientation)
    if (tonemap_settings.bw_flash_color.a > 0.5) {
        let flash_uv = polar_uv * tonemap_settings.bw_params2.xy
            + tonemap_settings.bw_params2.zw
            + tonemap_settings.bw_params.zw * tonemap_settings.bw_extra.x;
        let flash_sample = textureSampleLevel(
            bw_flash_tex,
            bw_flash_sampler,
            vec2<f32>(flash_uv.x, 1.0 - flash_uv.y),
            0.0,
        ).r;
        val = clamp(
            val * flash_sample * tonemap_settings.bw_params4.x
                + val * tonemap_settings.bw_params4.y,
            0.0,
            1.0,
        );
    }

    // BWMASKTEX: planar or polar mask texture blending val -> val * mask by maskIntensity
    if (tonemap_settings.bw_bg_color.a > 0.5) {
        let mask_base = mix(p_uncentered, polar_uv, use_polar_mask);
        let mask_uv = mask_base * tonemap_settings.bw_params3.xy + tonemap_settings.bw_params3.zw;
        let mask_sample = textureSampleLevel(
            bw_mask_tex,
            bw_mask_sampler,
            vec2<f32>(mask_uv.x, 1.0 - mask_uv.y),
            0.0,
        ).r;
        val = mix(val, val * mask_sample, tonemap_settings.bw_params4.z);
    }

    // Exact smoothstep(edge0, edge1, val) handling both edge0 < edge1 and edge0 > edge1 (inverse)
    let span = edge1 - edge0;
    let t = clamp((val - edge0) / select(span, 1e-6, abs(span) < 1e-6), 0.0, 1.0);
    let s = t * t * (3.0 - 2.0 * t);

    let bw_color = mix(tonemap_settings.bw_bg_color.rgb, tonemap_settings.bw_flash_color.rgb, s);
    return mix(display_srgb, bw_color, scene_lerp);
}

fn srgb_encode(x: vec3<f32>) -> vec3<f32> {
    let lo = x * 12.92;
    let hi = 1.055 * pow(x, vec3<f32>(1.0 / 2.4)) - 0.055;
    return select(hi, lo, x <= vec3<f32>(0.0031308));
}

// Grading in the encoded domain (after the curve): saturation about luma, contrast about
// mid grey. Identity at (1, 1). Hue lives in the color filter ahead of the curve instead.
fn grade(encoded: vec3<f32>) -> vec3<f32> {
    let luma = dot(encoded, vec3<f32>(0.2126, 0.7152, 0.0722));
    var c = mix(vec3<f32>(luma), encoded, tonemap_settings.params.z);
    c = (c - vec3<f32>(0.5)) * tonemap_settings.params.y + vec3<f32>(0.5);
    return clamp(c, vec3<f32>(0.0), vec3<f32>(1.0));
}

@fragment
fn fs_main(@builtin(position) position: vec4<f32>) -> @location(0) vec4<f32> {
    let uv = position.xy / vec2<f32>(textureDimensions(scene_color));
    let bloom = textureSample(bloom_tex, linear_clamp, uv).rgb;
    let scene = radial_scene(uv) * tonemap_settings.params.x;
    let composed = vignette(bloom_composite(scene, bloom), uv);
    let graded = grade(srgb_encode(aces_modified_tonemap(composed)));
    return vec4<f32>(bw_flash(composed, graded, uv), 1.0);
}
