// Color LUT bake: the grading chain and the tone curve evaluated once per texel of a 3D LUT,
// the tonemap pass then samples it per pixel — the reference's LogLut. The LUT is addressed in
// LogC (the reference's encoding, about 0 .. 59 linear) and holds the linear display color.
// Standalone source (imported directly by TonemapPass.ts, same rule as tonemap.wgsl); the
// `GradingParams` struct is generated from GRADING_PARAMS (passes/grading.ts) and prepended.
//
// Stage order, all at identity by default: white balance (LMS) -> sRGB to AP0 -> contrast in
// ACEScc -> AP0 to AP1 -> color filter -> split toning (gamma 2.2) ->
// shadows / midtones / highlights -> lift / gamma / gain ->
// hue shift -> saturation -> modified ACES curve (none for the kuro tonemap) -> AP1 to sRGB.

@group(0) @binding(0) var<uniform> grading: GradingParams;
@group(0) @binding(1) var lut: texture_storage_3d<rgba16float, write>;
// x = 1 bakes no tone curve: the kuro tonemap applies its curve ahead of the LUT (tonemap.wgsl)
@group(0) @binding(2) var<uniform> curve: vec4<f32>;

// LogC (Alexa EI 800 constants, the encoding of the reference's LUT coordinates)
const LOGC_CUT: f32 = 0.011361;
const LOGC_A: f32 = 5.555556;
const LOGC_B: f32 = 0.047996;
const LOGC_C: f32 = 0.244161;
const LOGC_D: f32 = 0.386036;
const LOGC_E: f32 = 5.301883;
const LOGC_F: f32 = 0.092819;

fn logc_to_linear(t: vec3<f32>) -> vec3<f32> {
    let curve = (pow(vec3<f32>(10.0), (t - LOGC_D) / LOGC_C) - LOGC_B) / LOGC_A;
    let toe = (t - LOGC_F) / LOGC_E;
    return select(toe, curve, t > vec3<f32>(LOGC_E * LOGC_CUT + LOGC_F));
}

// Column-major constructors: each vec3 is a column.
const SRGB_TO_LMS: mat3x3<f32> = mat3x3<f32>(
    vec3<f32>(3.90405e-1, 7.08416e-2, 2.31082e-2),
    vec3<f32>(5.49941e-1, 9.63172e-1, 1.28021e-1),
    vec3<f32>(8.92632e-3, 1.35775e-3, 9.36245e-1),
);
const LMS_TO_SRGB: mat3x3<f32> = mat3x3<f32>(
    vec3<f32>(2.85847e+0, -2.10182e-1, -4.18120e-2),
    vec3<f32>(-1.62879e+0, 1.15820e+0, -1.18169e-1),
    vec3<f32>(-2.48910e-2, 3.24281e-4, 1.06867e+0),
);
const SRGB_TO_AP0: mat3x3<f32> = mat3x3<f32>(
    vec3<f32>(0.4397010, 0.0897923, 0.0175440),
    vec3<f32>(0.3829780, 0.8134230, 0.1115440),
    vec3<f32>(0.1773350, 0.0967616, 0.8707040),
);
const AP0_TO_AP1: mat3x3<f32> = mat3x3<f32>(
    vec3<f32>(1.4514393161, -0.0765537734, 0.0083161484),
    vec3<f32>(-0.2365107469, 1.1762296998, -0.0060324498),
    vec3<f32>(-0.2149285693, -0.0996759264, 0.9977163014),
);
const AP1_TO_SRGB: mat3x3<f32> = mat3x3<f32>(
    vec3<f32>(1.7050515, -0.1302571, -0.0240033),
    vec3<f32>(-0.6217907, 1.1408029, -0.1289688),
    vec3<f32>(-0.0832587, -0.0105482, 1.1529716),
);
const AP1_LUMA: vec3<f32> = vec3<f32>(0.2722290, 0.6740820, 0.0536895);

// The LMS white of the (temperature, tint) illuminant: x along the daylight locus, y off it
fn illuminant_lms(temperature: f32, tint: f32) -> vec3<f32> {
    let t1 = temperature / 65.0;
    let t2 = tint / 65.0;
    let x = 0.31271 - t1 * select(0.05, 0.1, t1 < 0.0);
    let y = 2.87 * x - 3.0 * x * x - 0.27509507 + t2 * 0.05;
    let xyz = vec3<f32>(x / y, 1.0, (1.0 - x - y) / y);
    return vec3<f32>(
        dot(xyz, vec3<f32>(0.7328, 0.4296, -0.1624)),
        dot(xyz, vec3<f32>(-0.7036, 1.6975, 0.0061)),
        dot(xyz, vec3<f32>(0.0030, 0.0136, 0.9834)),
    );
}

// The LMS gains that move the neutral white to the illuminant's, exactly 1 at (0, 0)
fn white_balance_gains(temperature: f32, tint: f32) -> vec3<f32> {
    return illuminant_lms(0.0, 0.0) / illuminant_lms(temperature, tint);
}

const ACESCC_MID_GREY: f32 = 0.4135884;

fn aces_to_acescc(x: vec3<f32>) -> vec3<f32> {
    let floor_log = (log2(exp2(-16.0)) + 9.72) / 17.52;
    let small = (log2(exp2(-16.0) + max(x, vec3<f32>(0.0)) * 0.5) + 9.72) / 17.52;
    let regular = (log2(max(x, vec3<f32>(exp2(-15.0)))) + 9.72) / 17.52;
    return select(select(regular, small, x < vec3<f32>(exp2(-15.0))), vec3<f32>(floor_log), x <= vec3<f32>(0.0));
}

fn acescc_to_aces(x: vec3<f32>) -> vec3<f32> {
    let low = (exp2(x * 17.52 - 9.72) - exp2(-16.0)) * 2.0;
    let regular = exp2(x * 17.52 - 9.72);
    let top = (log2(65504.0) + 9.72) / 17.52;
    return select(select(regular, low, x < vec3<f32>(-0.3013698630)), vec3<f32>(65504.0), x >= vec3<f32>(top));
}

fn soft_light(base: vec3<f32>, blend: vec3<f32>) -> vec3<f32> {
    let dark = 2.0 * base * blend + base * base * (1.0 - 2.0 * blend);
    let light = sqrt(base) * (2.0 * blend - 1.0) + 2.0 * base * (1.0 - blend);
    return select(dark, light, blend >= vec3<f32>(0.5));
}

fn split_tone(c: vec3<f32>) -> vec3<f32> {
    let encoded = pow(max(c, vec3<f32>(0.0)), vec3<f32>(1.0 / 2.2));
    let luma = clamp(dot(clamp(encoded, vec3<f32>(0.0), vec3<f32>(1.0)), AP1_LUMA) + grading.splitBalance, 0.0, 1.0);
    var toned = soft_light(encoded, mix(vec3<f32>(0.5), grading.splitShadows, 1.0 - luma));
    toned = soft_light(toned, mix(vec3<f32>(0.5), grading.splitHighlights, luma));
    return pow(max(toned, vec3<f32>(0.0)), vec3<f32>(2.2));
}

fn shadows_midtones_highlights(c: vec3<f32>) -> vec3<f32> {
    let luma = dot(c, AP1_LUMA);
    let shadow = 1.0 - smoothstep(grading.toneLimits.x, grading.toneLimits.y, luma);
    let highlight = smoothstep(grading.toneLimits.z, grading.toneLimits.w, luma);
    return c * (grading.shadows * shadow + grading.midtones * (1.0 - shadow - highlight) + grading.highlights * highlight);
}

fn lift_gamma_gain(c: vec3<f32>) -> vec3<f32> {
    let lifted = c * grading.gain + grading.lift;
    return sign(lifted) * pow(abs(lifted), grading.gamma);
}

fn rgb_to_hsv(c: vec3<f32>) -> vec3<f32> {
    let k = vec4<f32>(0.0, -1.0 / 3.0, 2.0 / 3.0, -1.0);
    let p = select(vec4<f32>(c.gb, k.xy), vec4<f32>(c.bg, k.wz), c.g < c.b);
    let q = select(vec4<f32>(c.r, p.yzx), vec4<f32>(p.xyw, c.r), c.r < p.x);
    let d = q.x - min(q.w, q.y);
    let e = 1.0e-4;
    return vec3<f32>(abs(q.z + (q.w - q.y) / (6.0 * d + e)), d / (q.x + e), q.x);
}

fn hsv_to_rgb(c: vec3<f32>) -> vec3<f32> {
    let p = abs(fract(vec3<f32>(c.x) + vec3<f32>(1.0, 2.0 / 3.0, 1.0 / 3.0)) * 6.0 - 3.0);
    return c.z * mix(vec3<f32>(1.0), clamp(p - 1.0, vec3<f32>(0.0), vec3<f32>(1.0)), c.y);
}

fn hue_saturation(c: vec3<f32>) -> vec3<f32> {
    var shifted = c;
    if (grading.hueShift != 0.0) {
        let hsv = rgb_to_hsv(max(c, vec3<f32>(0.0)));
        shifted = hsv_to_rgb(vec3<f32>(fract(hsv.x + grading.hueShift), hsv.y, hsv.z));
    }
    let luma = dot(shifted, AP1_LUMA);
    return vec3<f32>(luma) + grading.saturation * (shifted - vec3<f32>(luma));
}

// The RRT+ODT fit of the reference, per channel in AP1, capped at 1.
fn aces_modified_curve(x: vec3<f32>) -> vec3<f32> {
    let denominator = clamp(
        vec3<f32>(1.0) / (x * (x * 2.9360449 + 0.8871220) + 0.8068890),
        vec3<f32>(1e-4),
        vec3<f32>(1e4),
    );
    return clamp(x * (x * 2.7850850 + 0.1077720) * denominator, vec3<f32>(0.0), vec3<f32>(1.0));
}

// AP1 graded color -> linear sRGB display color: the curve, a 7% desaturation about the AP1
// luma, and bright pixels (pre-curve luma from 0.5 up to 2) blended toward their max-normalized
// color, so a colored highlight keeps its hue and a neutral one goes to white.
fn aces_modified_tonemap(ap1: vec3<f32>) -> vec3<f32> {
    let toned = aces_modified_curve(ap1);
    let display = AP1_TO_SRGB * mix(vec3<f32>(dot(toned, AP1_LUMA)), toned, 0.93);
    let normalized = clamp(display / max(max(display.r, max(display.g, display.b)), 1e-5), vec3<f32>(0.0), vec3<f32>(1.0));
    let bright = clamp((dot(ap1, AP1_LUMA) - 0.5) * 0.6666667, 0.0, 1.0);
    return clamp(mix(display, normalized, bright), vec3<f32>(0.0), vec3<f32>(1.0));
}

fn grade(scene: vec3<f32>) -> vec3<f32> {
    let balanced = LMS_TO_SRGB * ((SRGB_TO_LMS * scene) * white_balance_gains(grading.temperature, grading.tint));
    let acescc = aces_to_acescc(SRGB_TO_AP0 * balanced);
    let contrasted = acescc_to_aces((acescc - ACESCC_MID_GREY) * grading.contrast + ACESCC_MID_GREY);
    var ap1 = max(AP0_TO_AP1 * contrasted, vec3<f32>(0.0));
    ap1 = ap1 * grading.colorFilter;
    ap1 = split_tone(ap1);
    ap1 = shadows_midtones_highlights(ap1);
    ap1 = lift_gamma_gain(ap1);
    ap1 = max(hue_saturation(ap1), vec3<f32>(0.0));
    if (curve.x > 0.5) {
        return clamp(AP1_TO_SRGB * ap1, vec3<f32>(0.0), vec3<f32>(1.0));
    }
    return aces_modified_tonemap(ap1);
}

@compute @workgroup_size(4, 4, 4)
fn bake(@builtin(global_invocation_id) id: vec3<u32>) {
    let size = textureDimensions(lut);
    if (any(id >= size)) {
        return;
    }
    let logc = vec3<f32>(id) / vec3<f32>(size - vec3<u32>(1u));
    textureStore(lut, id, vec4<f32>(grade(logc_to_linear(logc)), 1.0));
}
