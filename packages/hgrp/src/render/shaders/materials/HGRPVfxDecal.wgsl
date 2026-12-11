// HGRP/Effect/VFXDecal — a box projector (its VFXDecal pass). The unit cube's back faces, drawn
// where they lie behind the opaque scene (Cull Front, ZTest Greater: render/material/descriptor.ts
// HGRP_FIXED_PASS_STATE), cover every scene pixel inside the box; each fragment reads the scene
// depth back to the world position of that pixel and shades it in box-local coordinates. The
// stencil keeps it off the characters (the 'decal' role, _StencilReadMask 32). On a particle
// system (_USE_IN_PARTICLE) every particle is such a box — the DecalMesh cube placed by the
// particle's center, rotation and 3D size — and its custom1 and color stand in for the
// material's custom-data scrolls and tint the base color.
//
//   local     p = the scene point in the box's local frame, Unity's (x mirrored, frames.ts);
//             inside when every |p_i| < 0.5. Layer UVs read p.xz + 0.5, or with _UsePolarUV the
//             polar set ((atan2(p.x, p.z) + π) / 2π, 2·|p.xz|) where the layer switches to it
//   layers    uv + speed.xy·t + speed.zw·custom, rotated about the centre, tiled; the disturb
//             offset × each layer's use flag; the parallax march offsets the main map and the crack
//   color     c = (B.rgb, B.a × TintColorAlpha) × main × mask, B = DecalBaseColor × the particle
//             color (white on a mesh);
//             rgb = lerp(c.rgb + blend + crack, DissolveEmissiveColor.rgb·e·DecalBaseColor.r, e)
//   alpha     a = sat(c.a × dissolve × near fade × height fade × edge fades x, z) × inside × angle
//   out       (clamp(rgb, 0, 1000) × exposure × a × a, a): the alpha twice, as authored, under
//             One / OneMinusSrcAlpha or One / One
//
// The angle blend (_USE_NORMALBLEND) reads the scene normal from the GBuffer in the reference;
// the forward renderer has none, so it is the reconstructed surface's own, from the screen
// derivatives of its world position. Left out: the screen UV set and _DisturbTex2, fog, and the
// 3D texture and scene-effect grading that no exported decal enables.

// The world position of the scene surface under a fragment, from the scene depth through the
// draw's projection (TAA jitter included) and the rigid view matrix
fn hgrp_vfxdecal_scene_position(frag_position: vec4<f32>) -> vec3<f32> {
    let size = vec2<f32>(textureDimensions(scene_depth));
    let depth = textureLoad(scene_depth, vec2<i32>(frag_position.xy), 0);
    let ndc = vec2<f32>(frag_position.x / size.x * 2.0 - 1.0, 1.0 - frag_position.y / size.y * 2.0);
    let proj = mvp.projection_matrix;
    let z = -proj[3][2] / (depth + proj[2][2]);
    let view_position = vec3<f32>(
        -z * (ndc.x + proj[2][0]) / proj[0][0],
        -z * (ndc.y + proj[2][1]) / proj[1][1],
        z,
    );
    let view = mvp.view_matrix;
    let rotation = mat3x3<f32>(view[0].xyz, view[1].xyz, view[2].xyz);
    return transpose(rotation) * (view_position - view[3].xyz);
}

// A world vector in the box's local frame, Unity's: each axis's coordinate is the projection on
// that axis over its squared length (the inverse of a rotation and a scale), x mirrored
fn hgrp_vfxdecal_box_vector(box: HGRPVfxDecalBox, v: vec3<f32>) -> vec3<f32> {
    let m = box.axes;
    return vec3<f32>(
        -dot(m[0].xyz, v) / dot(m[0].xyz, m[0].xyz),
        dot(m[1].xyz, v) / dot(m[1].xyz, m[1].xyz),
        dot(m[2].xyz, v) / dot(m[2].xyz, m[2].xyz),
    );
}

// The view direction in the box's tangent frame (tangent = box x, bitangent = box z, normal =
// box y), each axis unit length, Unity's frame
fn hgrp_vfxdecal_view_tangent(box: HGRPVfxDecalBox, world: vec3<f32>) -> vec3<f32> {
    let m = box.axes;
    let v = mvp.camera_pos - world;
    return normalize(vec3<f32>(
        -dot(normalize(m[0].xyz), v),
        dot(normalize(m[2].xyz), v),
        dot(normalize(m[1].xyz), v),
    ));
}

fn hgrp_vfxdecal_inside(p: vec3<f32>) -> f32 {
    return select(0.0, 1.0, all(p > vec3<f32>(-0.5)) && all(p < vec3<f32>(0.5)));
}

@fragment
fn fs_main(input: HGRPEffectVaryings) -> @location(0) vec4<f32> {
    let p = hgrp_vfxdecal;
    let box = hgrp_vfxdecal_box(input);
    let world = hgrp_vfxdecal_scene_position(input.position);
    let angle = hgrp_vfxdecal_normal_blend(world, normalize(box.axes[1]));
    let local = hgrp_vfxdecal_box_vector(box, world - box.center);
    let custom = hgrp_vfxdecal_custom(input.custom);
    let uv = HGRPVfxDecalUv(local.xz + vec2<f32>(0.5), local, custom);
    let weight = hgrp_vfxdecal_weight(uv);
    let disturb = hgrp_vfxdecal_disturb(uv, weight);

    let main_uv = hgrp_vfx_rotate(
        hgrp_vfxdecal_uv(uv, p.main_switch_uv) + p.main_uv_speed.xy * time_data.time +
            p.main_uv_speed.zw * custom.main,
        p.main_uv_rotate,
    ) * p.main_st.xy + p.main_st.zw;
    let parallax = hgrp_vfxdecal_parallax(main_uv, hgrp_vfxdecal_view_tangent(box, world));
    let main = textureSample(
        main_tex,
        main_tex_sampler,
        unity_uv(main_uv + disturb * p.main_use_disturb + parallax),
    );
    let tinted = p.base_color * input.tint;
    let base = vec4<f32>(tinted.rgb, tinted.a * p.tint_alpha)
        * hgrp_vfx_as_alpha(main, p.main_as_alpha)
        * hgrp_vfxdecal_mask(uv, disturb);
    let lit = hgrp_vfxdecal_blend(base, uv, disturb) +
        hgrp_vfxdecal_crack(main_uv + parallax, uv, disturb, parallax);
    let dissolve = hgrp_vfxdecal_dissolve(uv, disturb, weight);
    let rgb = mix(lit, p.dissolve_emissive_color.rgb * dissolve.y * p.base_color.r, vec3<f32>(dissolve.y));

    let edge = vec2<f32>(0.5 - p.edge_fade_x, 0.5 - p.edge_fade_z);
    let decal_depth = hgrp_vfx_view_metres(world);
    let fade = base.a * dissolve.x
        * hgrp_vfx_near_fade(decal_depth, p.near_fade, p.use_near_fade)
        * clamp(
            ((0.5 + abs(p.height_fade_offset)) - abs(local.y + p.height_fade_offset))
                / max(p.height_fade, 0.001) * 2.0,
            0.0,
            1.0,
        )
        * smoothstep(edge.x + p.edge_fade_intensity, edge.x, abs(local.x))
        * smoothstep(edge.y + p.edge_fade_intensity, edge.y, abs(local.z));
    let alpha = clamp(fade, 0.0, 1.0) * hgrp_vfxdecal_inside(local) * angle;
    var out_rgb = clamp(rgb, vec3<f32>(0.0), vec3<f32>(1000.0))
        * post_exposure_scale(p.ignore_post_exposure) * alpha * alpha;
    out_rgb = hgrp_vfxdecal_fog(out_rgb, decal_depth);
    return hgrp_debug_view(vec4<f32>(out_rgb, alpha), unity_uv(uv.mesh));
}
