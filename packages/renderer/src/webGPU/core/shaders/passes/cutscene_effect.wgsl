// Cutscene overlay pass (full-screen parametric cutscene shapes):
// transforms a unit clip-space quad in the vertex shader (19.5:9 reference aspect, rotation,
// ultra-wide auto-stretch, per-entry and total offsets) and shades Squad/Circle gradient,
// left/right horizontal fade, optional scene-depth fade, and additive Light (3x) or
// multiplicative Dark output.

struct CutsceneEffectUniforms {
    // rgb = _BaseColor.rgb (linear), a = _BaseColor.a
    base_color: vec4<f32>,
    // xy = _Scale.xy (xScale, yScale), zw = _ScreenParams.xy (viewport width, height)
    scale_screen: vec4<f32>,
    // x = _LightRange1 (para1), y = _LightRange2 (para2), z = _LeftFadeRange, w = _RightFadeRange
    ranges: vec4<f32>,
    // x = _ColorOption (0 Light, 1 Dark), y = _ShapeOption (0 Squad, 1 Circle),
    // z = _DepthFadePosition, w = _NearFadeIntensity
    options_depth: vec4<f32>,
    // x = _XOffset, y = _YOffset, z = _Ration (degrees), w = _DepthFadeRange
    offset_rot_depth: vec4<f32>,
    // x = _LightIntensity, y = _DarkIntensity, z = _TotalXOffset, w = _TotalYOffset
    intensity_total: vec4<f32>,
    // x = _UseInvertFade (0/1), y = _EnableAutoStretch (0/1), z = useDepthFade (0/1), w = worldUnitsPerMetre
    flags: vec4<f32>,
    // x = proj[2][2], y = proj[3][2], z = proj[3][3] (1 ortho, 0 perspective), w unused
    proj_params: vec4<f32>,
}

@group(0) @binding(0) var<uniform> u: CutsceneEffectUniforms;
@group(0) @binding(1) var scene_depth: texture_depth_2d;

struct CutsceneVertexOut {
    @builtin(position) position: vec4<f32>,
    @location(0) uv: vec2<f32>,
}

const REF_ASPECT: f32 = 2.1666667; // 19.5 / 9.0
const DEG_TO_RAD: f32 = 0.017453292;

// Full-screen clip-space quad vertex positions and UVs:
//   v0 = (-1, +1) uv(0, 0), v1 = (+1, +1) uv(1, 0), v2 = (-1, -1) uv(0, 1), v3 = (+1, -1) uv(1, 1)
@vertex
fn vs_main(@builtin(vertex_index) vertex_index: u32) -> CutsceneVertexOut {
    var quad_pos = array<vec2<f32>, 6>(
        vec2<f32>(-1.0,  1.0),
        vec2<f32>( 1.0,  1.0),
        vec2<f32>(-1.0, -1.0),
        vec2<f32>(-1.0, -1.0),
        vec2<f32>( 1.0,  1.0),
        vec2<f32>( 1.0, -1.0),
    );
    var quad_uv = array<vec2<f32>, 6>(
        vec2<f32>(0.0, 0.0),
        vec2<f32>(1.0, 0.0),
        vec2<f32>(0.0, 1.0),
        vec2<f32>(0.0, 1.0),
        vec2<f32>(1.0, 0.0),
        vec2<f32>(1.0, 1.0),
    );
    let v_pos = quad_pos[vertex_index];
    let v_uv = quad_uv[vertex_index];

    let x_offset = u.offset_rot_depth.x;
    let y_offset = u.offset_rot_depth.y;
    let rot_deg = u.offset_rot_depth.z;
    let scale = u.scale_screen.xy;
    let shape_option = u.options_depth.y;
    let enable_auto_stretch = u.flags.y;

    let sign_x = select(select(0.0, -1.0, x_offset < 0.0), 1.0, x_offset > 0.0);
    let aspect = u.scale_screen.z / max(u.scale_screen.w, 1.0);
    let stretch_cond = (enable_auto_stretch > 0.5) && (((1.0 - shape_option) * (aspect - REF_ASPECT)) > 0.0);
    let stretch_f = select(0.0, 1.0, stretch_cond);
    let stretch_mul = select(1.0, 2.0, stretch_cond);
    let stretched_scale = scale * stretch_mul;

    let abs_rot = abs(rot_deg);
    let x_shifted = x_offset + (stretch_f * sign_x * scale.y) * 0.115;
    let adj_x_offset = select(x_offset, x_shifted, abs_rot > 85.0);
    let eff_scale_y = select(scale.y, stretched_scale.y, abs_rot > 80.0);
    let eff_scale_x = select(scale.x, stretched_scale.x, abs_rot < 35.0);

    let inv_aspect_ratio = REF_ASPECT / aspect;
    let px = inv_aspect_ratio * eff_scale_x * v_pos.x;
    let py_div = (eff_scale_y * v_pos.y) / aspect;

    let rad = rot_deg * DEG_TO_RAD;
    let s = sin(rad);
    let c = cos(rad);
    let rot_y = -s * px + c * py_div;
    let rot_x =  c * px + s * py_div;

    let ndc_x = ((rot_x * 0.5 + 0.5) + adj_x_offset * inv_aspect_ratio) * 2.0 + u.intensity_total.z - 1.0;
    let ndc_y = (((rot_y * aspect) * 0.5 + 0.5) - y_offset) * 2.0 - 1.0 - u.intensity_total.w;

    var out: CutsceneVertexOut;
    out.position = vec4<f32>(ndc_x, ndc_y, 0.001, 1.0);
    out.uv = v_uv;
    return out;
}

fn hermite(t: f32) -> f32 {
    return t * t * (3.0 - 2.0 * t);
}

@fragment
fn fs_main(in: CutsceneVertexOut) -> @location(0) vec4<f32> {
    var alpha = u.base_color.a;
    if (u.flags.z > 0.5) {
        let dims = vec2<i32>(textureDimensions(scene_depth));
        let px = clamp(vec2<i32>(in.position.xy), vec2<i32>(0), dims - vec2<i32>(1));
        let raw_depth = textureLoad(scene_depth, px, 0);
        // Standard 0..1 depth reconstruction for perspective (proj[3][3]=0) and orthographic (proj[3][3]=1)
        let denom_p = raw_depth + u.proj_params.x;
        let persp_z = u.proj_params.y / select(denom_p, -1e-6, abs(denom_p) < 1e-6);
        let safe_a = select(u.proj_params.x, -1e-6, abs(u.proj_params.x) < 1e-6);
        let ortho_z = abs((raw_depth - u.proj_params.y) / safe_a);
        let eye_depth = select(persp_z, ortho_z, u.proj_params.z > 0.5) / max(u.flags.w, 1e-4);

        let fade_range = u.offset_rot_depth.w + 0.0001;
        let lo_d = eye_depth - fade_range;
        let t_d = clamp((u.options_depth.z - lo_d) / fade_range, 0.0, 1.0);
        let s_d = hermite(t_d);

        let near_f = mix(u.options_depth.w, 1.0, u.flags.x);
        let far_f = mix(1.0, u.options_depth.w, u.flags.x);
        alpha *= mix(far_f, near_f, s_d);
    }

    // Shape: 0 = Squad (vertical gradient uv.y), 1 = Circle (radial length(uv*2 - 1))
    let circle_r = length(in.uv * 2.0 - vec2<f32>(1.0));
    let coord = mix(in.uv.y, circle_r, u.options_depth.y);

    // Smoothstep over [1 - para1, 1 - para2] preserving direction when para1 > para2 vs para1 < para2
    let e0 = 1.0 - u.ranges.x;
    let e1 = 1.0 - u.ranges.y;
    let span = e1 - e0;
    let t_r = clamp((coord - e0) / select(span, 1e-6, abs(span) < 1e-6), 0.0, 1.0);
    let range_mask = hermite(t_r);

    let light_m = range_mask * u.intensity_total.x * alpha;
    let dark_m = range_mask * u.intensity_total.y * alpha;

    // Horizontal left/right smooth fade applied to both Squad and Circle
    let rf = select(1.0, clamp(clamp(1.0 - in.uv.x, 0.0, 1.0) / u.ranges.w, 0.0, 1.0), u.ranges.w > 1e-5);
    let lf = select(1.0, clamp(in.uv.x / u.ranges.z, 0.0, 1.0), u.ranges.z > 1e-5);
    let h_fade = hermite(rf) * hermite(lf);

    let final_light = light_m * h_fade;
    let final_dark = dark_m * h_fade;

    // Dark (option 1): Multiply (DstColor, Zero) -> mix(1, baseColor, finalDark)
    let dark_out = vec4<f32>(mix(vec3<f32>(1.0), u.base_color.rgb, final_dark), final_dark);
    // Light (option 0): Additive (One, One) -> baseColor * finalLight * 3.0
    let light_out = vec4<f32>(u.base_color.rgb * (final_light * 3.0), final_light);

    return mix(light_out, dark_out, u.options_depth.x);
}
