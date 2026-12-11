// SDF face shadow subsystem (_UseSDFLightmap), the face shader's shade value and albedo tint
// (hgrp-shading-model.md §2). Object space is the material's object frame — the head
// joint's posed frame when the material names one (hgrp_object_to_world), so the face's
// field turns with the head rather than with the body.
//
// Shade value: _SDFLightmap is sampled at u mirrored when the light comes from the object's -x
// side and read as (R + G) / 2 — the face island carries G = 1 so the near-light side lands in
// [0.5, 1], the mirrored half carries R = 0 so the far side lands in [0, 0.5]. The light's
// horizontal yaw cosine c sets the window of a wide smoothstep over that value and lifts the
// result (2 s + c - 1), so a light 30° off the front leaves the far side at a partial shadow
// instead of black. _SDFMask.g blends back to the biased geometric n.l where the field has no
// authority (ears, jaw underside, sides).
//
// Tint: _SDFRimColor multiplies the albedo at grazing view (1 - (0.15 + 0.85 n.v)), weighted by
// _SDFMask.r, by a camera-azimuth gate (full from the front, half from the side, off from
// behind unless _SDFMask.g) and by the material's _FaceRimOffScale / _SkinRimOffScale chosen
// by _SDFMask.b. Not a rim light: it recolors the albedo that the lit tier and F0 read.
//
// Shadow gate: the face takes the character's own shadow (_ScreenSpaceShadowMask.y) only where
// max(_SDFMask.g, _SDFMask.b x smoothstep(0.75, 0.25, camera azimuth)) allows — the jaw, ears
// and sides always, the face's front only when seen from the side. From the front the hair's shadow on the forehead is the OverlayShadow shell alone,
// which follows the fringe exactly; the shadow map's lookup would lay a coarser band there.
//
// Returns (shade value in [-1, 1], tint weight, _SDFMask.g — the specular gate, which scales
// the dielectric F0, and the deep tier's occlusion weight — and the shadow gate). Off-stub:
// (shade_nl, 0, 1, 1).
fn hgrp_sdf_eval_field(field: f32, c2: f32) -> f32 {
    let t = clamp(0.5 - c2, 0.001, 0.999);
    let s = smoothstep(max(2.0 * t - 1.0, 0.0), min(2.0 * t, 1.0), field);
    return abs(-s - c2 * ceil(c2));
}

fn hgrp_shade_coord(
    uv0: vec2<f32>,
    shade_nl: f32,
    n: vec3<f32>,
    view_dir: vec3<f32>,
) -> vec4<f32> {
    // The frame carries the draw's uniform scale; every use below normalizes or takes a sign
    let to_object = transpose(hgrp_object_to_world());
    let light_object = to_object * key_light_dir();
    let mirror = light_object.x > 0.0;
    let uv_sdf = vec2<f32>(select(1.0 - uv0.x, uv0.x, mirror), uv0.y);
    let sdf = textureSampleLevel(sdf_lightmap, ramp_sampler, uv_sdf, 0.0);
    let field = (sdf.r + sdf.g) * 0.5;

    let light_h = normalize(vec3<f32>(light_object.x, 6.1e-5, light_object.z));
    let biased_z = clamp(
        light_h.z + scene_lighting.char_skin_light_color.w * scene_lighting.light_dir.w,
        -1.0,
        1.0,
    );
    let sdf_lit = mix(-1.0, 1.0, hgrp_sdf_eval_field(field, biased_z * 0.5));

    let mask = textureSample(sdf_mask, base_sampler, uv0);
    let shade = mix(sdf_lit, shade_nl, mask.g);

    let cam_object = to_object * hgrp_cam_dir();
    let cam_azimuth = normalize(cam_object.xz).y;
    let face_scale = mask.r * mix(clamp(cam_azimuth + 0.5, 0.0, 1.0), 1.0, mask.g);
    let ndotv = clamp(dot(n, view_dir), 0.0, 1.0);
    let off_scale = mix(
        hgrp_material.face_rim_off_scale,
        hgrp_material.skin_rim_off_scale,
        mask.b,
    );
    let grazing = 1.0 - clamp(0.85 * ndotv + 0.15, 0.0, 1.0);
    let tint = clamp(grazing * face_scale * off_scale, 0.0, 1.0);

    let shadow_gate = max(mask.g, mask.b * smoothstep(0.75, 0.25, cam_azimuth));
    return vec4<f32>(shade, tint, mask.g, shadow_gate);
}

// The skin's weather (lighting/hgrp_weather.wgsl): the face drips, gated by _SDFMask.g where
// the body skin beads (the off-stub). `specular` is the material's specular amount, which the
// face gates by _SDFMask.g as its dry F0 does (lighting/hgrp_npr.wgsl spec_gate).
fn hgrp_skin_weather(
    input: GLTFVertexOutput,
    raw: GLTFVertexOutput,
    n: vec3<f32>,
    view_dir: vec3<f32>,
    specular: f32,
    roughness: f32,
) -> HGRPWetSkin {
    let mask_g = textureSample(sdf_mask, base_sampler, input.uv0).g;
    return hgrp_weather_face(input, n, specular * mask_g, roughness, mask_g);
}

// Where snow may settle on the face: the mask's skin area (G) times the rim tint's
// face scale (R, gated by the camera azimuth unless G); 1 on the body (the off-stub)
fn hgrp_skin_snow_weight(uv0: vec2<f32>) -> f32 {
    let mask = textureSample(sdf_mask, base_sampler, uv0);
    let cam_object = transpose(hgrp_object_to_world()) * hgrp_cam_dir();
    let cam_azimuth = normalize(cam_object.xz).y;
    return mask.g * mask.r * mix(clamp(cam_azimuth + 0.5, 0.0, 1.0), 1.0, mask.g);
}

// SDF face rim gate & extra face rim factor. Off-stub: hgrp_no_sdf_rim().
fn hgrp_sdf_rim_info(uv0: vec2<f32>) -> HGRPSdfRimInfo {
    let to_object = transpose(hgrp_object_to_world());
    let cam_object = to_object * hgrp_cam_dir();
    let cam_azimuth = normalize(cam_object.xz).y;
    let mask = textureSample(sdf_mask, base_sampler, uv0);

    // Sample _SDFLightmap unconditionally so HGRP_LIGHT_RAMP punctual lights can read sdf.a
    // even when m_EnableFaceRim is off.
    let light_object = to_object * key_light_dir();
    let mirror = light_object.x > 0.0;
    let uv_sdf = vec2<f32>(select(1.0 - uv0.x, uv0.x, mirror), uv0.y);
    let sdf = textureSampleLevel(sdf_lightmap, ramp_sampler, uv_sdf, 0.0);

    var face_rim_mask = 0.0;
    let face_rim_rgb = scene_lighting.char_face_rim_color_dir.rgb;
    if face_rim_rgb.r + face_rim_rgb.g + face_rim_rgb.b > 0.0 {
        let field = (sdf.r + sdf.g) * 0.5;
        let u = clamp(
            hgrp_sdf_eval_field(field, 0.5 * scene_lighting.char_face_rim_color_dir.w) * 2.0 - 0.5,
            0.0,
            1.0,
        );
        face_rim_mask = u * u * (3.0 - 2.0 * u) * (1.0 - mask.g);
    }
    let auto_rim_scale = max(0.0, 1.0 - scene_lighting.char_skin_shadow_tint.w * (1.0 - mask.g));
    return HGRPSdfRimInfo(cam_azimuth, mask.a, face_rim_mask, auto_rim_scale, true, mask.g, sdf.a);
}
