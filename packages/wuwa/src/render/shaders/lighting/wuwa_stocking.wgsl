// M_Char_Com's stockings (UseStocking), on the TypeMask.x band [0.5, 0.9]; they take no PBR block.
// Read from the 3.8 material shaders; formulas: wuwa kb design/render-pipeline/base-pass-v1.md §5.
// The knee's own tint needs the knee positions the game's code writes, and is left out.

// The terminator's half width on stockings
const WUWA_STOCKING_SHADOW_WIDTH: f32 = 0.2;

// 1 on the texels that are stocking; `type_id` is TypeMask.x
fn wuwa_stocking_band(type_id: f32) -> f32 {
    return select(
        0.0,
        1.0,
        wuwa_material.use_stocking >= 0.5 && type_id >= 0.5 && type_id <= 0.9,
    );
}

// The stocking over `albedo`; `normal_x` is the normal map's x scaled by NormalStrength and
// `light_mask` TypeMask.z
fn wuwa_stocking_color(
    albedo: vec3<f32>,
    n: vec3<f32>,
    v: vec3<f32>,
    l: vec3<f32>,
    tangent: vec3<f32>,
    normal_x: f32,
    light_mask: f32,
) -> vec3<f32> {
    let range = wuwa_material.stocking_range;
    let sheen = wuwa_material.stocking_sheen;
    let ndv = dot(n, v);
    let thread = mix(
        wuwa_material.stocking_edge_color.rgb,
        wuwa_material.stocking_color.rgb,
        wuwa_smooth_range(range.x, range.y, ndv),
    );
    let light = wuwa_smooth_range(sheen.x, sheen.y, clamp(ndv, 0.0, 1.0)) *
        (1.0 - light_mask * range.w);
    let color = mix(albedo, albedo * thread, range.z) +
        light * wuwa_material.stocking_light_color.rgb;

    let along = dot(normalize(tangent), normalize(v + l));
    let strand = wuwa_pow0(1.0 - along * along, sheen.z) *
        wuwa_smooth01(clamp(along + 1.0, 0.0, 1.0));
    return color + clamp(strand - normal_x * sheen.w, 0.0, 1.0) *
        wuwa_material.stocking_sheen_color.rgb;
}
