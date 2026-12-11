// CharacterNPR_VFX emission map (_EMISSION; render/material/subsystems.ts vfxEmission):
// _EmissionTex sampled with _EmissionTex_ST and scaled by HDR _EmissionColor before exposure clamp.
fn hgrp_vfx_emission(uv0: vec2<f32>) -> vec3<f32> {
    let p = hgrp_vfx;
    let em_uv = uv0 * p.emission_st.xy + p.emission_st.zw;
    return textureSample(emission_tex, emission_tex_sampler, unity_uv(em_uv)).rgb * p.emission_color.rgb;
}
