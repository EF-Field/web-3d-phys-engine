// Eye matcap subsystem (_UseMatcap), the _MATCAP_ON path of the eye shader
// (hgrp-shading-model.md §4): the iris parallax — the tangent-space view direction times
// _ParallaxScale, a quarter of it along v, fading out toward the rim of the UV disc — and the
// matcap read by the view-space sphere normal, composed as M.rgb x _MatcapColor.a +
// _MatcapColor.rgb x M.a. The eye shader adds the term on top of the shaded iris, lit and
// shadow-attenuated like a highlight. The card's UV square holds a disc of radius 0.5: inside it
// the matcap normal is a full sphere's and the shading normal a gently domed one, outside it
// both are flat. Off-stub: no offset, no term and the mesh normal — the brow's UVs lie on the
// face atlas, where a disc would cut across the strokes.
fn hgrp_eye_matcap(
    view_tangent: vec3<f32>,
    disc: vec2<f32>,
    t: vec3<f32>,
    b: vec3<f32>,
    n: vec3<f32>,
) -> HGRPEyeMatcap {
    let disc_r2 = dot(disc, disc);
    let tbn = mat3x3<f32>(t, b, n);
    let q = disc * 2.0;
    let qz = max(1e-8, sqrt(1.0 - clamp(dot(q, q), 0.0, 1.0)));
    let s = hgrp_material.matcap_normal_scale;
    let n_matcap = normalize(tbn * vec3<f32>(-s * q, qz));
    let n_shade = normalize(
        tbn * mix(vec3<f32>(0.125 * s * q, qz), vec3<f32>(0.0, 0.0, 1.0), step(0.25, disc_r2)),
    );
    let uv_offset = view_tangent.xy *
        (hgrp_material.parallax_scale * vec2<f32>(1.0, 0.25) * smoothstep(0.25, 0.05, disc_r2));
    let n_view = normalize((mvp.view_matrix * vec4<f32>(n_matcap, 0.0)).xyz);
    // Unity's v grows upward; the texture is uploaded in file row order
    let uv = vec2<f32>(n_view.x, -n_view.y) * 0.5 + 0.5;
    let m = textureSample(matcap_tex, base_sampler, uv);
    let mc = hgrp_material.matcap_color;
    return HGRPEyeMatcap(uv_offset, m.rgb * mc.a + mc.rgb * m.a, n_shade);
}
