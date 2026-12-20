// M_CharV2_Com's regions: a texel belongs to one of five (0..4), and a quantity given per region
// is a table of the material's params.

// How open M_CharV2_Com's painted shadow leaves a texel (body and hair): its mask's share of
// SolidShadowProcess, its contrast raised about one half by SolidShadowWidth
fn wuwa_v2_solid(shadow_mask: f32) -> f32 {
    let process = wuwa_material.solid_shadow_process;
    let level = min(shadow_mask, process) / max(process, 1e-3);
    let band = wuwa_material.solid_shadow_width;
    let lo = 0.5 - 0.5 * band;
    let hi = 0.5 + 0.5 * band;
    return (clamp(level, lo, hi) - lo) / max(hi - lo, 1e-4);
}

// A region's value of one quantity: regions 0..3 in `table`, region 4 in `fifth`, none above
fn wuwa_region_value(table: vec4<f32>, fifth: f32, region: u32) -> f32 {
    let low = table[min(region, 3u)];
    return select(select(low, fifth, region == 4u), 0.0, region > 4u);
}

// Whether a region lies in the table's [lo, hi]
fn wuwa_in_regions(region: f32, range: vec2<f32>) -> f32 {
    return select(0.0, 1.0, region + 0.5 >= range.x && range.y >= region - 0.5);
}

// Light through thin cloth (UseTranslucentCloth; the GBuffer's RT6.z): strongest where the cloth is
// thin (a low `opacity`), the light stands behind it as the camera sees it and it faces the camera.
// `n` is the vertex normal. The combine brightens the shadow color by it.
fn wuwa_cloth_transmission(
    opacity: f32,
    region: f32,
    n: vec3<f32>,
    l: vec3<f32>,
    v: vec3<f32>,
) -> f32 {
    if wuwa_material.use_translucent_cloth < 0.5 {
        return 0.0;
    }
    let mask = wuwa_material.cloth_light_mask;
    let facing = wuwa_material.cloth_light_facing;
    let thin = 1.0 - wuwa_smooth01(clamp((opacity - mask.x) / max(mask.y, 1e-4), 0.0, 1.0));
    let behind = 1.0 -
        wuwa_smooth01(clamp((dot(l, v) * 0.5 + 0.5 - mask.z) / max(mask.w, 1e-4), 0.0, 1.0));
    let turned = wuwa_smooth01(
        clamp((dot(v, n) - facing.x) / max(facing.y - facing.x, 1e-4), 0.0, 1.0),
    );
    return wuwa_in_regions(region, wuwa_material.cloth_light_regions.xy) *
        clamp(thin * behind * facing.w * clamp(turned + facing.z, 0.0, 1.0), 0.0, 1.0);
}

// The region of RegionIDTex's texel: the low nibble, the high one where TypeMask.w takes it
fn wuwa_region_of(region_id: f32, type_mask_w: f32) -> u32 {
    let id = u32(region_id * 255.5);
    let secondary = id >> 4u;
    return select(id & 15u, secondary, secondary > 0u && type_mask_w >= 0.5);
}

// The region where UseRegionID is off: fifths of TypeMask.w
fn wuwa_region_of_mask(type_mask_w: f32) -> u32 {
    return u32(floor(min(type_mask_w, 0.99) * 5.0));
}
