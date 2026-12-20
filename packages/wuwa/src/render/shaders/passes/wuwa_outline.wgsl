// The outline hull of M_CharacterOutline (a section's OL_* pass), drawn with front faces culled,
// after the 3.6 dump's outline vertex shader (wuwa_export _render/outline.json "formula"; kb wuwa
// design/render-pipeline/extra-passes.md §1.2). Each vertex moves along its outline normal
// (TEXCOORD_1, octahedral in the vertex tangent frame: the cook's contract) taken into clip space,
// by a fixed world thickness: OutlineClipWidth x 0.136414 cm, scaled by vertex color G from
// VertexGMinWidthFactor up (UseVertexGreen_OutlineWidth). The clip offset is then held to a pixel
// floor of K pixels: a stroke under OutlineHoldDistance x 0.1 floors keeps its width, a wider one
// is widened to a floor, capped at OutlineMax floors with UseOutlineMax. The offset's depth part
// is left out. UseCurvature adds CurvatureStrength x 0.01 over vertex color A eased between its
// bounds. The stroke is MainTex x OutlineColorTint (UseMainTex) or OutlineColor, under the
// character ambient. With UseVertexColorB_InnerOutline, vertex color B pushes the hull back along
// the view ray. A masked outline material draws nothing where the vertex alpha is under its clip
// value: fur cards and other parts that take no stroke.

@group(0) @binding(0) var<uniform> time_data: TimeUniforms;
@group(1) @binding(0) var<uniform> mvp: MVPUniforms;
@group(1) @binding(1) var<storage, read> joint_matrices: array<mat4x4<f32>>;
@group(1) @binding(2) var<storage, read> morph_targets: GLTFMorphTargets;
@group(1) @binding(3) var<storage, read> morph_weights: array<f32>;

struct WuwaOutlineVertexOutput {
    @builtin(position) position: vec4<f32>,
    @location(0) uv0: vec2<f32>,
    @location(1) coverage: f32,
    @location(2) alpha: f32,
}

// Centimetres of world thickness per OutlineClipWidth: 0.1 x 0.767327 / 0.5625
const WUWA_OUTLINE_CM_PER_WIDTH: f32 = 0.136414;

// The octahedral unit vector of `e` in [-1, 1]^2
fn wuwa_octahedral_decode(e: vec2<f32>) -> vec3<f32> {
    var n = vec3<f32>(e, 1.0 - abs(e.x) - abs(e.y));
    if n.z < 0.0 {
        let folded = (1.0 - abs(n.yx)) * select(vec2<f32>(-1.0), vec2<f32>(1.0), n.xy >= vec2<f32>(0.0));
        n = vec3<f32>(folded, n.z);
    }
    return normalize(n);
}

@vertex
fn vs_main(input: GLTFVertexInput) -> WuwaOutlineVertexOutput {
    var output: WuwaOutlineVertexOutput;
    let skin = gltf_skin_matrix(input.joints_0, input.weights_0);
    let morphed = gltf_morph(input.vertex_index, input.position, input.normal);
    let world_position = mvp.model_matrix * skin * vec4<f32>(morphed.position, 1.0);
    var view_pos = mvp.view_matrix * world_position;
    // World units per metre of the glb (the stage's layout scale)
    let scale = length(mvp.model_matrix[0].xyz);
    // The inner outline: vertex color B sinks the hull along the view ray (centimetres in UE),
    // so where a stroke would cross the surface in front of it, that surface covers it
    if wuwa_outline.outline_use_inner >= 0.5 {
        let push = 0.0001 * scale * input.color_0.b * wuwa_outline.inner_outline_multi *
            wuwa_outline.inner_outline_offset;
        view_pos = vec4<f32>(view_pos.xyz + normalize(view_pos.xyz) * push, 1.0);
    }
    let normal = normalize(morphed.normal);
    let tangent = normalize(input.tangent.xyz);
    let bitangent = cross(normal, tangent) * input.tangent.w;
    let frame = wuwa_octahedral_decode(input.texcoord_1);
    let outline_normal = tangent * frame.x + bitangent * frame.y + normal * frame.z;
    let skinned_normal = (skin * vec4<f32>(outline_normal, 0.0)).xyz;
    let world_normal = normalize((mvp.normal_matrix * vec4<f32>(skinned_normal, 0.0)).xyz);
    let view_normal = (mvp.view_matrix * vec4<f32>(world_normal, 0.0)).xyz;

    let clip = mvp.projection_matrix * view_pos;
    let clip_normal = (mvp.projection_matrix * vec4<f32>(view_normal, 0.0)).xyz;
    let clip_normal_len = length(clip_normal);
    let nc = select(vec3<f32>(0.0), clip_normal / clip_normal_len, clip_normal_len > 1e-6);
    let width_scale = select(
        1.0,
        mix(wuwa_outline.outline_vertex_g_min, 1.0, input.color_0.g),
        wuwa_outline.outline_use_vertex_green >= 0.5,
    );
    let curvature = wuwa_outline.outline_curvature;
    let bend = clamp(
        (input.color_0.a - curvature.y) / max(curvature.z - curvature.y, 1e-4),
        0.0,
        1.0,
    );
    let widened = 0.01 * curvature.x / max(bend * bend * (3.0 - 2.0 * bend), 0.001) *
        wuwa_outline.outline_use_curvature;
    let thickness = (wuwa_outline.outline_clip_width * width_scale + widened) *
        WUWA_OUTLINE_CM_PER_WIDTH * 0.01 * scale;
    // Both axes scale by P00, as UE's do: a world thickness along x, that over the aspect along y
    var offset = nc.xy * thickness * mvp.projection_matrix[0][0];

    let size = vec2<f32>(textureDimensions(scene_depth));
    let floor_pixels = wuwa_outline.outline_pixel_scale * size.y / 1080.0;
    let pixel = 2.0 * clip.w * floor_pixels / size;
    let reach = abs(offset);
    let hold = smoothstep(vec2<f32>(0.0), pixel * wuwa_outline.outline_hold_distance * 0.1, reach);
    let cap = select(999.0, wuwa_outline.outline_max, wuwa_outline.outline_use_max >= 0.5);
    let held = reach + (min(max(pixel, reach), pixel * cap) - reach) * hold;
    offset = sign(offset) * held;

    output.position = vec4<f32>(clip.xy + offset, clip.z, clip.w);
    output.coverage = 1.0;
    output.uv0 = input.texcoord_0;
    output.alpha = input.color_0.a;
    return output;
}

@fragment
fn fs_main(input: WuwaOutlineVertexOutput) -> @location(0) vec4<f32> {
    let main = textureSample(outline_main_tex, outline_sampler, input.uv0);
    if input.alpha < wuwa_outline.outline_alpha_clip {
        discard;
    }
    let color = select(
        wuwa_outline.outline_color.rgb,
        main.rgb * wuwa_outline.outline_color_tint.rgb,
        wuwa_outline.outline_use_main_tex >= 0.5,
    );
    // The deferred pass shades an outline pixel (ShadingModel 13) with the character ambient alone
    let ambient = wuwa_outline.character_ambient * wuwa_outline.ambient_intensity;
    return vec4<f32>(color * ambient, input.coverage);
}
