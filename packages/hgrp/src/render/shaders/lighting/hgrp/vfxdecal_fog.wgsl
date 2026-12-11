// VFXDecal fog (_USE_FOG; render/material/subsystems.ts decalFog):
// evaluates the view-depth fade weight (_FogIntensity .. 1 over _FogIntensityFadeOutDistance);
// atmospheric height-fog transmittance/inscatter stays neutral until SceneLighting binds fog params.
fn hgrp_vfxdecal_fog(out_rgb: vec3<f32>, view_depth: f32) -> vec3<f32> {
    let p = hgrp_vfxdecal;
    let _fog_weight = mix(
        p.fog_intensity,
        1.0,
        clamp(view_depth / max(p.fog_fade_out_distance, 1e-3), 0.0, 1.0),
    );
    return out_rgb;
}
