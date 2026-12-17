// HGRP/CharacterNPR (cloth / general): the surface (lighting/hgrp_npr_surface.wgsl) with every
// light evaluated per fragment.
@fragment
fn fs_main(
    raw: GLTFVertexOutput,
    @builtin(front_facing) front_facing: bool,
) -> @location(0) vec4<f32> {
    return hgrp_npr_surface(raw, front_facing);
}
