// The optional layers of M_Char_Com and M_CharV2_Com: the hue shift of the base color, the sparkle
// and the effect layers (a second pattern, a Fresnel rim and their mask), the last two added to the
// emission. Read from the 3.8 material shaders; formulas: wuwa kb
// design/render-pipeline/base-pass-v2.md §3.2, §7.2-7.4 and base-pass-layers.md §3.
//
// wuwa_second_texel and wuwa_effect_mask_texel read Second_RGB and R_Noise_A_Mask, in slots the
// variant has no other use for (generated with the variant's constants, shaders/fragments.ts).
// Every texture is sampled under uniform control flow: the branches here are on the material.

const WUWA_TAU: f32 = 6.2831853;
// The game's gain of a sparkle that does not follow the field of view
const WUWA_SPARKLE_GAIN: f32 = 32.23;

fn wuwa_pow0(x: f32, p: f32) -> f32 {
    return select(pow(max(x, 2.98e-8), p), 0.0, x <= 2.98e-8);
}

// smoothstep whose edges may run backwards, which WGSL's does not allow
fn wuwa_smooth_range(from_edge: f32, to_edge: f32, x: f32) -> f32 {
    let span = to_edge - from_edge;
    let width = select(span, 1e-5, abs(span) < 1e-5);
    return wuwa_smooth01(clamp((x - from_edge) / width, 0.0, 1.0));
}

// A color turned about the grey axis
fn wuwa_turn_hue(color: vec3<f32>, angle: f32) -> vec3<f32> {
    let axis = vec3<f32>(0.57735026);
    let grey = axis * dot(color, axis);
    let chroma = color - grey;
    return grey + chroma * cos(angle) + cross(axis, chroma) * sin(angle);
}

// HueShiftColor as it turns with the view; `toward` is the light on a body, up on hair. As
// 2D/3DSwitch falls to 0 it turns along the texture's u too
fn wuwa_hue_shift(uv: vec2<f32>, n: vec3<f32>, v: vec3<f32>, toward: vec3<f32>) -> vec3<f32> {
    let shift = wuwa_material.hue_shift;
    let view = wuwa_material.hue_shift_view;
    let facing = abs(mix(dot(n, v), dot(n, normalize(v + toward)), view.x));
    let turned = min(wuwa_pow0(facing, view.y), 1.0);
    let phase = mix(turned, 1.0 - turned, view.z);
    let turns = mix(uv.x * shift.y + phase, shift.y * phase, view.w) + shift.z;
    return wuwa_turn_hue(wuwa_material.hue_shift_color.rgb, turns * WUWA_TAU) * shift.x;
}

// The UV a material's switch vector selects, UV0 to UV3 in its x to w. A weighted sum: some
// materials scale a set by it, or mix two
fn wuwa_selected_uv(input: GLTFVertexOutput, selection: vec4<f32>) -> vec2<f32> {
    return input.uv0 * selection.x + input.uv1 * selection.y + input.uv23.xy * selection.z +
        input.uv23.zw * selection.w;
}

// How far the camera stands from the character, 0..1 over ten metres: from 0.8 m above its origin
fn wuwa_spark_distance() -> f32 {
    let scale = length(mvp.model_matrix[0].xyz);
    let centre = mvp.model_matrix[3].xyz + vec3<f32>(0.0, 0.8 * scale, 0.0);
    return min(0.1 * distance(mvp.camera_pos, centre) / scale, 1.0);
}

// The sparks' strength by the horizontal field of view, 1 at 90 degrees
fn wuwa_spark_fov() -> f32 {
    return clamp(pow(1.273886 * atan(1.0 / mvp.projection_matrix[0][0]), 5.0), 0.0, 1.0);
}

// The sparkle's emission. `level` is what the material masks it by (the specular lobe on a body,
// HairUVMap.a or a band on hair, 1 on a face), `share` the region's, `albedo` the color it glitters
fn wuwa_sparkle(
    input: GLTFVertexOutput,
    level: f32,
    share: f32,
    albedo: vec3<f32>,
    v: vec3<f32>,
) -> vec3<f32> {
    if wuwa_material.use_sparkle < 0.5 {
        return vec3<f32>(0.0);
    }
    let shape = wuwa_material.sparkle_shape;
    let light = wuwa_material.sparkle_light;
    let grain = wuwa_material.sparkle_grain;
    let masked = mix(level, input.uv23.y, wuwa_material.sparkle_mask_uv2);
    let mask = max(
        wuwa_smooth_range(shape.x - shape.y, shape.x + shape.y, masked) * share,
        shape.z,
    );

    // Two reads of the noise, one sliding with the view: a grain shows where both are bright
    let uv = wuwa_selected_uv(input, wuwa_material.sparkle_uv) * shape.w;
    let drift = vec2<f32>(0.2 * v.x, 0.2 * v.z + time_data.time * light.w) + vec2<f32>(0.4);
    let still = textureSampleBias(sparkle_tex, sparkle_tex_sampler, uv, -2.0).xy;
    let moving = textureSampleBias(sparkle_tex, sparkle_tex_sampler, uv + drift, -2.0).xy;
    let intensity = mix(light.x, light.y, wuwa_spark_distance());
    let z = intensity * still * still * moving;

    let lit = albedo * wuwa_material.sparkle_tint.rgb * select(0.0, 1.0, z.x >= grain.x);
    let modern = wuwa_turn_hue(lit, z.y * light.z * WUWA_TAU);
    let color = intensity *
        mix(modern, wuwa_material.sparkle_color.rgb * z.x, wuwa_material.sparkle_legacy);
    return mask * color * mix(WUWA_SPARKLE_GAIN, wuwa_spark_fov() * grain.y, grain.z);
}

// A point's place on screen against the character's origin, in screen heights a metre away
fn wuwa_object_screen_uv(world_position: vec3<f32>) -> vec2<f32> {
    let view_projection = mvp.projection_matrix * mvp.view_matrix;
    let point = view_projection * vec4<f32>(world_position, 1.0);
    let origin = view_projection * vec4<f32>(mvp.model_matrix[3].xyz, 1.0);
    let from_origin = point.xy / point.w - origin.xy / origin.w;
    let metres = abs(origin.w) / length(mvp.model_matrix[0].xyz);
    let placing = wuwa_material.second_object_uv;
    return (vec2<f32>(from_origin.x, -from_origin.y) * metres + placing.xy) * placing.zw;
}

// The effect layers' emission; it may be negative (a rim darkens what it faces), so the caller
// holds the sum of its emissions at zero, not this
fn wuwa_effect_layers(input: GLTFVertexOutput, n: vec3<f32>, v: vec3<f32>) -> vec3<f32> {
    if wuwa_material.use_effect_layers < 0.5 {
        return vec3<f32>(0.0);
    }
    let screen = input.position.xy / vec2<f32>(textureDimensions(scene_depth));
    var layer = wuwa_material.effect_mask_color.rgb;
    var raw = vec3<f32>(0.0);
    if wuwa_material.use_second >= 0.5 {
        let placing = wuwa_material.second_placing;
        var uv = mix(
            wuwa_selected_uv(input, wuwa_material.second_uv_select),
            screen,
            placing.y,
        );
        if wuwa_material.second_on_object >= 0.5 {
            uv = wuwa_object_screen_uv(input.world_position);
        }
        let angle = placing.x * WUWA_TAU;
        let centred = uv - vec2<f32>(0.5);
        uv = vec2<f32>(
            centred.x * cos(angle) - centred.y * sin(angle),
            centred.x * sin(angle) + centred.y * cos(angle),
        ) + vec2<f32>(0.5);
        let tiling = wuwa_material.second_uv;
        uv = uv * tiling.xy + (time_data.time % 600.0) * tiling.zw +
            wuwa_material.second_uv_offset.xy;
        if wuwa_material.use_second_noise >= 0.5 {
            let shape = wuwa_material.noise_shape;
            let noise_uv = mix(
                wuwa_selected_uv(input, wuwa_material.noise_uv_select),
                screen,
                shape.z,
            ) * wuwa_material.noise_uv.xy + time_data.time * wuwa_material.noise_uv.zw;
            uv += vec2<f32>(wuwa_effect_mask_texel(noise_uv).x * shape.x * shape.y);
        }
        if wuwa_material.use_second_bump >= 0.5 {
            uv += vec2<f32>(dot(input.world_tangent, v), dot(input.world_bitangent, v)) *
                placing.z * (placing.w - 0.5);
        }
        raw = wuwa_second_texel(uv).rgb;
        let refine = wuwa_material.second_refine;
        let refined = vec3<f32>(
            wuwa_pow0(raw.r, refine.x),
            wuwa_pow0(raw.g, refine.x),
            wuwa_pow0(raw.b, refine.x),
        ) * refine.y;
        layer = mix(refined, raw * refine.z, refine.w) * wuwa_material.second_tint.rgb;
    }

    let rim = wuwa_material.effect_rim;
    if wuwa_material.use_effect_rim >= 0.5 {
        let edge = pow(max(1.0 - max(dot(n, v), 0.0), 1e-4), rim.x) * (1.0 - rim.y) + rim.y;
        layer += mix(edge, 1.0 - edge, rim.z) * wuwa_material.effect_rim_color.rgb;
    }

    let flow = raw.r * wuwa_material.effect_flow_strength * 0.1 * wuwa_material.use_effect_flow;
    let mask_uv = mix(input.uv0, input.uv23.xy, wuwa_material.effect_mask_uv2);
    let mask = wuwa_effect_mask_texel(mask_uv + vec2<f32>(flow));
    let fade = 1.0 - rim.w;
    let one = wuwa_pow0(dot(mask, wuwa_material.effect_mask_channel), fade);
    let split = vec3<f32>(
        wuwa_pow0(mask.r, fade),
        wuwa_pow0(mask.g, fade),
        wuwa_pow0(mask.b, fade),
    );
    return layer * mix(vec3<f32>(one), split, wuwa_material.effect_mask_split);
}
