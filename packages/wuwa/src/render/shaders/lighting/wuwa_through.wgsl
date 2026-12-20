// What shows through a M_CharV2_Com part (WuwaThrough): sheer cloth (UseTranslucent) and the
// translucent materials, whose glass regions (UseBlurTranslucentGlass) tint what lies behind.
// UE dithers sheer cloth's coverage and lets TAA blend the noise; drawn here as that blend itself,
// in the steps of WuwaThroughPasses.

const WUWA_THROUGH_SHEER: f32 = 1.0;
const WUWA_THROUGH_TRANSLUCENT: f32 = 2.0;

// The step a pipeline draws (WuwaThroughPasses sets it): the opaque walk, which keeps the texels
// nothing shows through; the nearest layer's depth; the tint laid on what is behind; the surface;
// the walk's own depth, laid ahead of it (WuwaDepthPredraw)
override WUWA_THROUGH_STEP: u32 = 0u;
const WUWA_STEP_WALK: u32 = 0u;
const WUWA_STEP_DEPTH: u32 = 1u;
const WUWA_STEP_TINT: u32 = 2u;
const WUWA_STEP_PREDRAW: u32 = 4u;

// Whether the step keeps what the opaque walk keeps
fn wuwa_step_walks() -> bool {
    return WUWA_THROUGH_STEP == WUWA_STEP_WALK || WUWA_THROUGH_STEP == WUWA_STEP_PREDRAW;
}

// Whether the step lays depth only: a fragment is done once it has clipped
fn wuwa_step_depth_only() -> bool {
    return WUWA_THROUGH_STEP == WUWA_STEP_DEPTH || WUWA_THROUGH_STEP == WUWA_STEP_PREDRAW;
}

// The pre-draw of a material that clips nothing: with no discard its early depth test holds
@fragment
fn fs_depth_solid() -> @location(0) vec4<f32> {
    return vec4<f32>(0.0);
}

// The share of UE's dither (its noise uniform over 0.8333) that keeps a texel of sheer cloth:
// `eased` is the opacity over Wet_OpacityPowerMin..Max
fn wuwa_sheer_coverage(eased: f32) -> f32 {
    return min(mix(wuwa_material.translucent_dither, 1.0, eased) / 0.8333, 1.0);
}

// Drops the sheer cloth's texels the step does not draw
fn wuwa_sheer_clip(coverage: f32) {
    let least = select(1.0 / 255.0, 0.999, wuwa_step_walks());
    if coverage < least {
        discard;
    }
}

struct WuwaGlass {
    opacity: f32,
    // What the color behind is multiplied by
    tint: vec3<f32>,
}

// The glass regions' opacity and tint (the 3.8 base pass MI_R2T1MoneMd10011Down_C079D054, without
// its refraction and blur of the scene behind). `thickness` is vertex alpha.
fn wuwa_v2_glass(ndv: f32, thickness: f32, own_opacity: f32, frag_position: vec4<f32>) -> WuwaGlass {
    let facing = max(ndv, 0.0);
    let offset = wuwa_material.fresnel_mask_offset;
    let band = wuwa_material.fresnel_mask_width - wuwa_material.glass_thickness * thickness;
    let edge = wuwa_smooth01(clamp((1.0 - facing - offset) / max(band, 1e-4), 0.0, 1.0));
    // How far the surface is turned in from where the edge is full
    let inner = facing - (1.0 - (band + offset));
    let clear = wuwa_smooth01(
        clamp(inner / max(wuwa_material.glass_regions.z, 1e-4), 0.0, 1.0),
    );
    let thin = wuwa_smooth01(clamp(inner * 20.0, 0.0, 1.0));

    // More opaque over a far background; the scene depth is the opaque parts'
    let behind = textureLoad(scene_depth, vec2<i32>(frag_position.xy), 0);
    var gap_cm = 1e6;
    if behind < 1.0 {
        let scale = length(mvp.model_matrix[0].xyz);
        gap_cm = 100.0 *
            (wuwa_view_distance(behind) - wuwa_view_distance(frag_position.z)) / scale;
    }
    let depth = wuwa_material.glass_depth;
    let far = wuwa_smooth01(clamp(
        (gap_cm / max(depth.x, 1e-4) - depth.y) / max(depth.z - depth.y, 1e-4),
        0.0,
        1.0,
    ));

    var out: WuwaGlass;
    let glass = wuwa_material.glass_opacity + 0.2 * edge;
    // UE sums the mask over four taps of its blur and their least: five of one tap, over five
    out.opacity = clamp(
        max(glass, own_opacity) + thin * far * wuwa_material.glass_regions.w,
        0.0,
        1.0,
    );
    out.tint = mix(wuwa_material.edge_fresnel_color.rgb, vec3<f32>(1.0), clear) *
        mix(wuwa_material.thick_color.rgb, vec3<f32>(1.0), thin);
    return out;
}
