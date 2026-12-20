// M_WriteStencil (a face or eye section's HET_* pass): the part drawn again over itself, writing
// only the stencil, where its _HET mask's red passes the material's cutoff (kb wuwa
// design/render-pipeline/extra-passes.md §2). The colour target is masked off; the vertex stage
// is the main pass's, so the stamp lies exactly on the depth the part left.

@fragment
fn fs_main(input: GLTFVertexOutput) -> @location(0) vec4<f32> {
    if wuwa_stencil.use_mask >= 0.5 {
        let mask = textureSample(het_mask_tex, het_mask_sampler, input.uv0).r;
        if mask < wuwa_stencil.alpha_cutoff {
            discard;
        }
    }
    return vec4<f32>(0.0);
}
