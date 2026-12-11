// Camera Bokeh Depth-of-Field (DofPass.ts):
// Three-pass half-resolution golden-angle gather bokeh on linear HDR scene color ahead of BloomPass,
// so out-of-focus foreground discs blur into soft bokeh orbs and then bloom naturally.
// Only executed when screenEffects.dof.active is true (zero GPU work otherwise).

@group(0) @binding(0) var src_color: texture_2d<f32>;
@group(0) @binding(1) var src_sampler: sampler;

struct DofParams {
    // x = focusDistance (m), y = cocScale (px), z = maxRadiusPx (px), w = worldUnitsPerMetre
    lens: vec4<f32>,
    // x = proj[10], y = proj[14], z = proj[15] (1 = ortho, 0 = perspective), w = unused
    proj: vec4<f32>,
}

// Prefilter & Composite bind scene_depth at 2, uniform at 3; Bokeh binds uniform at 2.
// Split by entry point layouts in DofPass.ts.
@group(0) @binding(2) var scene_depth: texture_depth_2d;
@group(0) @binding(3) var<uniform> dof_params: DofParams;
@group(0) @binding(4) var bokeh_tex: texture_2d<f32>;

@group(0) @binding(2) var<uniform> bokeh_params: DofParams;

struct DofVertexOutput {
    @builtin(position) position: vec4<f32>,
    @location(0) uv: vec2<f32>,
}

@vertex
fn vs_main(@builtin(vertex_index) vertex_index: u32) -> DofVertexOutput {
    var positions = array<vec2<f32>, 3>(
        vec2<f32>(-1.0, -3.0),
        vec2<f32>(3.0, 1.0),
        vec2<f32>(-1.0, 1.0),
    );
    var output: DofVertexOutput;
    let pos = positions[vertex_index];
    output.position = vec4<f32>(pos, 0.0, 1.0);
    output.uv = vec2<f32>(pos.x * 0.5 + 0.5, 0.5 - pos.y * 0.5);
    return output;
}

fn linear_eye_depth(raw_depth: f32) -> f32 {
    let denom_p = raw_depth + dof_params.proj.x;
    let persp_z = dof_params.proj.y / select(denom_p, -1e-6, abs(denom_p) < 1e-6);
    let safe_a = select(dof_params.proj.x, -1e-6, abs(dof_params.proj.x) < 1e-6);
    let ortho_z = abs((raw_depth - dof_params.proj.y) / safe_a);
    let eye = select(persp_z, ortho_z, dof_params.proj.z > 0.5);
    return max(eye / max(dof_params.lens.w, 1e-4), 1e-3);
}

// Signed normalized Circle of Confusion in [-1, 1]: negative = near field, positive = far field.
fn signed_coc(raw_depth: f32) -> f32 {
    let d = linear_eye_depth(raw_depth);
    let coc_px = (1.0 - dof_params.lens.x / d) * dof_params.lens.y;
    let max_r = max(dof_params.lens.z, 1.0);
    return clamp(coc_px / max_r, -1.0, 1.0);
}

// Pass 1: half-res prefilter (color + signed CoC across 2x2 depth block)
@fragment
fn fs_prefilter(input: DofVertexOutput) -> @location(0) vec4<f32> {
    let color = textureSampleLevel(src_color, src_sampler, input.uv, 0.0).rgb;
    let dims = vec2<i32>(textureDimensions(scene_depth));
    let base = clamp(vec2<i32>(input.uv * vec2<f32>(dims)), vec2<i32>(0), dims - vec2<i32>(2));
    let c0 = signed_coc(textureLoad(scene_depth, base, 0));
    let c1 = signed_coc(textureLoad(scene_depth, base + vec2<i32>(1, 0), 0));
    let c2 = signed_coc(textureLoad(scene_depth, base + vec2<i32>(0, 1), 0));
    let c3 = signed_coc(textureLoad(scene_depth, base + vec2<i32>(1, 1), 0));
    let min_coc = min(min(c0, c1), min(c2, c3));
    let avg_coc = 0.25 * (c0 + c1 + c2 + c3);
    // Preserve near-field foreground CoC while averaging far-field CoC
    let coc = select(avg_coc, min_coc, min_coc < 0.0);
    return vec4<f32>(color, coc);
}

const BOKEH_TAPS: i32 = 24;
const GOLDEN_ANGLE: f32 = 2.39996323;

// Pass 2: half-res golden-angle gather bokeh
@fragment
fn fs_bokeh(input: DofVertexOutput) -> @location(0) vec4<f32> {
    let center = textureSampleLevel(src_color, src_sampler, input.uv, 0.0);
    let center_coc = center.a;
    let half_dims = vec2<f32>(textureDimensions(src_color));
    // Half-res radius in texels -> UV step
    let radius_uv = (max(bokeh_params.lens.z, 1.0) * 0.5) / max(half_dims, vec2<f32>(1.0));

    var sum = center.rgb * 0.05;
    var weight_sum = 0.05;
    var fg_accum = max(-center_coc, 0.0) * 0.05;

    for (var i = 0; i < BOKEH_TAPS; i++) {
        let r = sqrt((f32(i) + 0.5) / f32(BOKEH_TAPS));
        let theta = f32(i) * GOLDEN_ANGLE;
        let offset = vec2<f32>(cos(theta), sin(theta)) * r * radius_uv;
        let tap = textureSampleLevel(src_color, src_sampler, input.uv + offset, 0.0);
        let tap_coc = tap.a;

        let fg_w = smoothstep(r - 0.15, r + 0.15, max(-tap_coc, 0.0));
        let bg_ok = f32(center_coc >= 0.0 && tap_coc >= 0.0);
        let bg_w = bg_ok * smoothstep(r - 0.15, r + 0.15, min(tap_coc, max(center_coc, 0.0)));
        let w = max(fg_w, bg_w);
        sum += tap.rgb * w;
        weight_sum += w;
        fg_accum += fg_w;
    }

    let near_alpha = clamp((fg_accum / f32(BOKEH_TAPS)) * 2.0, 0.0, 1.0);
    return vec4<f32>(sum / max(weight_sum, 1e-4), near_alpha);
}

// Pass 3: full-res composite back into sceneColor
@fragment
fn fs_composite(input: DofVertexOutput) -> @location(0) vec4<f32> {
    let sharp = textureSampleLevel(src_color, src_sampler, input.uv, 0.0).rgb;
    let bokeh = textureSampleLevel(bokeh_tex, src_sampler, input.uv, 0.0);
    let dims = vec2<i32>(textureDimensions(scene_depth));
    let px = clamp(vec2<i32>(input.position.xy), vec2<i32>(0), dims - vec2<i32>(1));
    let coc = signed_coc(textureLoad(scene_depth, px, 0));
    let far_blend = smoothstep(0.05, 0.25, max(coc, 0.0));
    let near_blend = smoothstep(0.05, 0.6, bokeh.a);
    let blend = max(far_blend, near_blend);
    return vec4<f32>(mix(sharp, bokeh.rgb, blend), 1.0);
}
