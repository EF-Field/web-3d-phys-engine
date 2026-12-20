// Kuro's screen-space toon rim, which the deferred toon pass adds to every toon pixel but the
// outline's (kb wuwa design/render-pipeline/lighting.md §4.5): the scene depth is read a few
// pixels away along the view-space normal, and where that neighbour lies clearly farther (past
// the threshold ToonRimWidth sets) the surface is an edge and takes the rim. Its strength follows
// the key light's angle (a back light widens and brightens it), a GGX lobe and the character's
// own shadow; dark albedo takes up to 15x the rim. The game's distances are in centimetres; these
// are metres. The scene depth of the opaque walk holds the depth prepass's characters, so the
// rim lights where a character stands against anything the prepass does not draw.

// cb0[0].x of the capture: the base of the sampling offset
const WUWA_RIM_OFFSET_BASE: f32 = 0.5;
// K.z of the capture: how far the rim follows the albedo (the dark-albedo boost) over (1 + albedo)
const WUWA_RIM_ALBEDO_WEIGHT: f32 = 1.0;
// The widest field of view the rim's distance narrowing is scaled against (100 degrees)
const WUWA_RIM_MAX_FOV: f32 = 1.74533;

// View distance in metres of a device depth (a perspective projection, depth 0 near, 1 far)
fn wuwa_view_distance(device_z: f32) -> f32 {
    return mvp.projection_matrix[3][2] / (device_z + mvp.projection_matrix[2][2]);
}

fn wuwa_toon_rim(
    frag_position: vec4<f32>,
    world_position: vec3<f32>,
    n: vec3<f32>,
    albedo: vec3<f32>,
    shadow: f32,
) -> vec3<f32> {
    let rim_width = wuwa_material.toon_rim_width;
    let wide = clamp(rim_width - 0.1, 0.0, 1.0);
    let reach = 0.8 * WUWA_RIM_OFFSET_BASE * clamp(10.0 * rim_width, 0.0, 1.0) + 2.0 * wide;
    if reach <= 0.0 {
        return vec3<f32>(0.0);
    }
    let threshold = 10.0 * wide;
    let falloff = 0.5 + 20.0 * wide;

    let z = wuwa_view_distance(frag_position.z);
    let v = normalize(mvp.camera_pos - world_position);
    let l = normalize(wuwa_material.rim_direction);
    let ndl = dot(l, n);
    let facing = wuwa_smooth01(clamp(5.0 * (ndl + 0.2), 0.0, 1.0));
    let ndh = clamp(dot(n, normalize(l + v)), 0.0, 1.0);
    let ggx = 1.0 - 0.8 * ndh * ndh;
    let spec = shadow * 0.2 / (PI * ggx * ggx);
    let ldv = dot(l, v);
    // A light behind the character widens the rim up to twice
    let back = 1.0 + wuwa_smooth01(clamp(2.0 * (-0.5 - ldv), 0.0, 1.0));
    let fresnel = 1.5 * max(0.0, 0.8 - clamp(dot(v, n), 0.0, 1.0));

    // Narrower with distance, by as much as the field of view is wide; a wide rim keeps its width
    let fov = 2.0 * atan(1.0 / mvp.projection_matrix[0][0]);
    let fov_k = min(max(fov, 0.0), WUWA_RIM_MAX_FOV) / WUWA_RIM_MAX_FOV;
    let far_k = (30.0 - min(z, 30.0)) / 30.0;
    let near_k = (0.5 - min(z, 0.5)) / 0.5;
    let distance_k = mix(1.0 + fov_k * (pow(far_k, 8.0) + near_k - 1.0), 1.0, wide);
    let len = 0.01 * (0.5 + 0.25 * (ndl + 1.0)) * fresnel * distance_k * back;

    // The offset is in viewport units, y down
    let view_n = (mvp.view_matrix * vec4<f32>(n, 0.0)).xy + vec2<f32>(1e-4);
    let dir = normalize(view_n) * reach;
    let size = vec2<f32>(textureDimensions(scene_depth));
    let offset = vec2<f32>(dir.x * len, -0.5 * dir.y * len) * size;
    let texel = clamp(
        vec2<i32>(frag_position.xy + offset),
        vec2<i32>(0),
        vec2<i32>(size) - vec2<i32>(1),
    );
    let neighbour = textureLoad(scene_depth, texel, 0);
    // Nothing drawn there (the cleared far plane) is as far as it gets
    var gap = 1e6;
    if neighbour < 1.0 {
        gap = max(1e-4, wuwa_view_distance(neighbour) - z);
    }
    let mask = wuwa_smooth01(clamp((gap - threshold) / falloff, 0.0, 1.0));

    // C_rim (KuroCharacterRimColor) of the calibration block, tinted by the scene's key light
    let rim_light = scene_lighting.light_color.rgb * wuwa_material.character_rim;
    let strength = (0.4 * (1.0 - ldv) * (0.2 + 0.8 * facing) + 1.5 * spec * facing) *
        (0.5 + 0.5 * shadow);
    let grey = vec3<f32>(dot(rim_light, WUWA_LUMA));
    let color = mix(mix(grey, rim_light, 0.75), rim_light, shadow) * strength * 0.1;
    let boost = vec3<f32>(1.0) + 14.0 * vec3<f32>(
        wuwa_smooth01(clamp(1.0 - 1.2 * albedo.r, 0.0, 1.0)),
        wuwa_smooth01(clamp(1.0 - 1.2 * albedo.g, 0.0, 1.0)),
        wuwa_smooth01(clamp(1.0 - 1.2 * albedo.b, 0.0, 1.0)),
    );
    let rim = mix((vec3<f32>(1.0) + albedo) * color, boost * color * albedo, WUWA_RIM_ALBEDO_WEIGHT);
    // Faded out between 100 and 150 m
    let fade = (50.0 - clamp(z - 100.0, 0.0, 50.0)) / 50.0;
    return rim * mask * fade;
}
