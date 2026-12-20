// The fur relief (UseFurryParallax): cloth under fur cards reads its maps through strands marched
// in a height map, their tips combed by a flow map, so the cloth looks furred where the cards
// that face the camera fade out. Read from the 3.8 base passes of MI_R2T1DaniyaMd10011Cloth
// (M_CharV2_Com) and MI_R2T1ZanniMd20011Up (M_Char_Com); the latter's formulas: wuwa kb
// design/render-pipeline/base-pass-layers.md §7.2.

// HeightMap, in the slot the material has no other use for: a material with fur cards keeps its
// strand mask in fur_tex (material/layers.ts)
fn wuwa_relief_height(uv: vec2<f32>, ddx: vec2<f32>, ddy: vec2<f32>) -> f32 {
    if wuwa_material.use_furry >= 0.5 {
        return textureSampleGrad(height_light_tex, height_light_tex_sampler, uv, ddx, ddy).x;
    }
    return textureSampleGrad(fur_tex, fur_tex_sampler, uv, ddx, ddy).x;
}

fn wuwa_relief_flow(uv: vec2<f32>, ddx: vec2<f32>, ddy: vec2<f32>) -> vec2<f32> {
    return textureSampleGrad(sparkle_tex, sparkle_tex_sampler, uv, ddx, ddy).xy * 2.0 -
        vec2<f32>(1.0);
}

// The UV the cloth's maps are read at. `share` is 1 on the texels the relief covers and 0 off
// them, `height_share` scales its height there. Both gradients are the marched surface's, for the
// height map too, whatever its tiling. Called under uniform control flow
fn wuwa_relief_uv(input: GLTFVertexOutput, share: f32, height_share: f32) -> vec2<f32> {
    let shape = wuwa_material.relief_shape;
    let flow = wuwa_material.relief_flow;
    let size = shape.y;
    let n = normalize(input.world_normal);
    let v = normalize(mvp.camera_pos - input.world_position);
    let ndv = dot(n, v);
    let along = vec2<f32>(dot(input.world_tangent, v), dot(input.world_bitangent, v));
    // The view ray's run over the UV, per the whole height
    let run = -along / select(ndv, 1e-4, abs(ndv) < 1e-4) * (shape.x * 0.01 * share);
    let lifted = -(1.0 - shape.w) * run;
    let start = input.uv0 + lifted;
    let ddx = dpdx(start);
    let ddy = dpdy(start);
    if wuwa_material.use_fur_relief < 0.5 || share < 0.5 {
        return input.uv0;
    }

    let steps = max(mix(flow.w, flow.z, min(abs(ndv), 1.0)), 1.0);
    let drop = 1.0 / steps;
    let stride = run * size * drop;
    let last = floor(steps) + 2.0;
    let fade = wuwa_material.relief_fade;
    let height = height_share * wuwa_smooth01(
        clamp((ndv - fade.x) / max(max(fade.y, 1e-4) - fade.x, 1e-4), 0.0, 1.0),
    );
    let flow_start = input.uv0 * shape.z + lifted;

    var offset = vec2<f32>(0.0);
    var ray = 1.0;
    var ray_before = 1.0;
    var height_before = 1.0;
    for (var i = 0.0; i < last; i += 1.0) {
        let flow_uv = flow_start + stride * (i + 1.0) * (shape.z / size);
        let comb = wuwa_relief_flow(flow_uv, ddx, ddy) * flow.x * drop;
        let surface = height * wuwa_relief_height(start * size + offset, ddx, ddy);
        if ray < surface {
            let over = surface - ray;
            let back = over / (over + ray_before - height_before);
            offset -= back * (comb * (1.0 - 2.0 * flow.y) + stride);
            break;
        }
        offset = stride * (i + 1.0) + comb * (i + flow.y * (last - 2.0 * i));
        ray_before = ray;
        height_before = surface;
        ray -= drop;
    }
    return start + offset / size;
}
