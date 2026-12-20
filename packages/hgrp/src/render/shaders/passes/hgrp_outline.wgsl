// HGRP outline: the CharacterOutline pass of the character shading (hgrp-shading-model §5), an
// inverted hull with front-face culling. Vertices move along the view-space SMOOTH normal's xy —
// the position-averaged normal the converter bakes into COLOR_0 (_OutlineAverageNormal; the source
// asset stores it in a second UV set), so the hull stays closed across hard edges and UV seams; a
// mesh without the bake falls back to its shading normal. The offset is an NDC displacement that is
// constant in WORLD size beyond a short distance — about 2 mm per _OutlineWidth unit — with a
// one-pixel floor per axis, and screen-constant only very close to the camera. A stroke thinner
// than a pixel cannot be rasterized whole — it lands on some pixels of its run and misses the
// next, a dotted line — so it is drawn one pixel wide with its width as its opacity. _OutlineMask scales the width per texel (white = full stroke). _OutlineOffsetZ pushes
// the hull 0.1 m per unit down the view ray, changing its depth alone, so inner lines (nose, face
// creases) recede behind the surface while true silhouettes survive. The stroke color is the base
// color at _OutlineColorBrightness with its saturation scaled by _OutlineColorSaturation, then lit
// like the body — light(N) times the shade blend, with the rampless smoothstep weights — through
// the hull's smooth normal, which stands in for a screen normal read from a PreGBuffer. Cutout
// materials discard so no stroke shows behind alpha-clipped holes. Under VFX_CHARACTER_DISSOLVE the
// hull dissolves with its surface and carries the same emissive edge; the module without it
// includes the hook's off-stub. Structs and formulas come from includes (core/uniforms,
// core/gltf_types, generated/hgrp_material_params, math/color, lighting/hgrp_lighting); group 0
// (time) exists in the pipeline layout but is not used here.

@group(1) @binding(0) var<uniform> mvp: MVPUniforms;
@group(1) @binding(1) var<storage, read> joint_matrices: array<mat4x4<f32>>;
@group(1) @binding(2) var<storage, read> morph_targets: GLTFMorphTargets;
@group(1) @binding(3) var<storage, read> morph_weights: array<f32>;

@group(2) @binding(0) var<uniform> hgrp_material: HGRPMaterialParams;
@group(2) @binding(1) var base_map: texture_2d<f32>;
@group(2) @binding(2) var base_sampler: sampler;
@group(2) @binding(3) var outline_mask: texture_2d<f32>; // _OutlineMask (ST): R width, G depth push; default white

@group(3) @binding(0) var scene_depth: texture_depth_2d;
@group(3) @binding(1) var<uniform> scene_lighting: SceneLighting;
// The baked environment (renderer/passes/EnvironmentBakePass.ts): the IBL cubemap standing in
// for `_CharMaxCubemap`, its trilinear sampler, and the probe's spherical harmonics
@group(3) @binding(6) var env_map: texture_cube<f32>;
@group(3) @binding(7) var env_sampler: sampler;
@group(3) @binding(8) var<storage, read> environment_sh: EnvironmentSH;

struct OutlineVertexOutput {
    @builtin(position) position: vec4<f32>,
    @location(0) uv0: vec2<f32>,
    @location(1) world_normal: vec3<f32>,
    @location(2) uv1: vec2<f32>,
    @location(3) world_position: vec3<f32>,
    // The stroke's width in pixels, up to 1: its opacity
    @location(4) coverage: f32,
}

// The outline width: normalize(viewN.xy) x (h/w, 1) x (_OutlineWidth x (pi/8) / halfFov)
// x min(1, 4.58 x depth x halfFov) x 0.005 / depth, in NDC. Past depth x halfFov = 0.218 it
// falls off as 1/depth — a constant world width of 0.005 x (pi/8) x tan(halfFov)/halfFov
// metres per unit, about 2 mm; nearer than that it is a constant 0.009 x _OutlineWidth of the
// screen. Its depth is in the asset's metres: a model drawn at scale s sits s times deeper for
// the same framing, so the world depth is divided by the model scale, or the stroke would
// shrink to 1/s of the character it outlines.
const HGRP_OUTLINE_PI_OVER_8: f32 = 0.39269908;
const HGRP_OUTLINE_NEAR_KNEE: f32 = 4.58;
const HGRP_OUTLINE_NDC_SCALE: f32 = 0.005;
// Metres pushed down the view ray per _OutlineOffsetZ unit (asset metres, scaled at use)
const HGRP_OUTLINE_OFFSET_Z_METRES: f32 = 0.1;

@vertex
fn vs_main(input: GLTFVertexInput) -> OutlineVertexOutput {
    var output: OutlineVertexOutput;

    let skin = gltf_skin_matrix(input.joints_0, input.weights_0);
    // The extrusion direction (the baked smooth normal) is not morphed: the targets carry
    // deltas for the shading normal only
    let world_position = mvp.model_matrix * skin *
        vec4<f32>(gltf_morph_position(input.vertex_index, input.position), 1.0);
    let view_pos = mvp.view_matrix * world_position;
    let baked = input.color_0.xyz * 2.0 - vec3<f32>(1.0);
    // The default vertex color (1,1,1,1) decodes to (1,1,1); a baked normal has unit length.
    // A material that turns the smooth normal off moves its hull along the shading normal: on a
    // small hard-edged solid each face's hull then stays a ring of one width around it
    let smooth_hull = hgrp_material.outline_average_normal > 0.5 &&
        abs(length(baked) - 1.0) < 0.1;
    let extrude_normal = select(input.normal, baked, smooth_hull);
    let skinned_normal = (skin * vec4<f32>(extrude_normal, 0.0)).xyz;
    let world_normal = normalize((mvp.normal_matrix * vec4<f32>(skinned_normal, 0.0)).xyz);
    let view_normal = (mvp.view_matrix * vec4<f32>(world_normal, 0.0)).xyz;

    // R scales the width, G the depth push: a face keeps its silhouette where it is and sends
    // only the inner lines its mask marks behind the surface
    let uv0 = unity_st(input.texcoord_0, hgrp_material.base_map_st);
    let mask = textureSampleLevel(outline_mask, base_sampler, uv0, 0.0).rg;
    let depth = max(-view_pos.z / hgrp_model_scale(), 0.001);
    let half_fov = atan(1.0 / mvp.projection_matrix[1][1]);
    // P[0][0] / P[1][1] = height / width: the x offset is squeezed so the stroke stays round
    let aspect_fix = mvp.projection_matrix[0][0] / mvp.projection_matrix[1][1];
    let dir_len = length(view_normal.xy);
    let dir = select(vec2<f32>(0.0), view_normal.xy / dir_len, dir_len > 1e-5);
    let magnitude = hgrp_material.outline_width * mask.r * (HGRP_OUTLINE_PI_OVER_8 / half_fov) *
        min(1.0, HGRP_OUTLINE_NEAR_KNEE * depth * half_fov) * HGRP_OUTLINE_NDC_SCALE / depth;
    var ndc_offset = dir * vec2<f32>(aspect_fix, 1.0) * magnitude;
    // 1 NDC unit per axis is half the framebuffer, so 2/size is one pixel
    let size = vec2<f32>(textureDimensions(scene_depth));
    output.coverage = min(length(ndc_offset * size * 0.5), 1.0);
    ndc_offset = sign(ndc_offset) * max(abs(ndc_offset), vec2<f32>(2.0) / size);

    let clip = mvp.projection_matrix * view_pos;
    let ndc_xy = clip.xy / clip.w + ndc_offset;
    // Depth push down the view ray: the xy stay where the offset put them, only z/w change
    let push = hgrp_material.outline_offset_z * mask.g * HGRP_OUTLINE_OFFSET_Z_METRES *
        hgrp_model_scale();
    let pushed = mvp.projection_matrix * vec4<f32>(view_pos.xyz + normalize(view_pos.xyz) * push, 1.0);
    output.position = vec4<f32>(ndc_xy * pushed.w, pushed.z, pushed.w);
    output.uv0 = uv0;
    output.world_normal = world_normal;
    output.uv1 = input.texcoord_1;
    output.world_position = world_position.xyz;
    return output;
}

@fragment
fn fs_main(input: OutlineVertexOutput) -> @location(0) vec4<f32> {
    let dissolve_edge = hgrp_character_dissolve(
        input.uv0,
        input.uv1,
        input.world_position,
        mvp.view_matrix,
        hgrp_object_origin(),
    );
    let base = textureSample(base_map, base_sampler, input.uv0) * hgrp_material.base_color;
    if hgrp_material.alpha_cutoff > 0.0 && base.a < hgrp_material.alpha_cutoff {
        discard;
    }
    // No brow cut-out here: the bangs inside _HairBrowMask yield to the brow and iris, they are not
    // missing (hgrp-shading-model §5 B), so their hull is drawn too and the hair hull's stencil
    // test keeps it off the eye-bit pixels (HGRPOutlineStage), as the yielded strands themselves
    // are
    let darkened = base.rgb * hgrp_material.outline_color_brightness;
    let color = mix(vec3<f32>(hgrp_luma(darkened)), darkened, hgrp_material.outline_color_saturation);

    // Lit like the body, with the rampless weights: smoothstep(0.25, 1, ...) of the biased n.l
    // and of n.camDir, the rgb tint identity (the ramp channels are one scalar here)
    let n = normalize(input.world_normal);
    let shade_nl = clamp(dot(n, key_light_dir()) + HGRP_RAMP_BIAS, -1.0, 1.0);
    let w = smoothstep(0.25, 1.0, shade_nl);
    let w_view = smoothstep(0.25, 1.0, dot(n, hgrp_cam_dir()));
    let shadow = hgrp_shadow_color_adjust(
        color,
        hgrp_material.shadow_color_brightness,
        hgrp_material.shadow_color_saturation,
    );
    let blend = hgrp_shade_blend(color, shadow, vec4<f32>(w), w_view, 1.0, 0.0);
    let light = hgrp_light(n, hgrp_ambient_tint(n), blend.w2);

    return vec4<f32>(
        hgrp_bright_saturation(light * blend.col) + dissolve_edge,
        input.coverage,
    );
}
