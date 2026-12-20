// M_Char_Eye: the iris and the eye white with their painted-on lights, under the toon combine. The
// lights are placed in the eye's own uv, not by the light's direction: a glint (EM.x, tinted
// HeightLight_Color) that fades toward the rim of the iris, a small disc with a soft edge
// (UseProLight) and the HeightLightMap's shape, colored by x, outlined by y and glowing by z.
// LightDisable takes the last two back. The shadow is the face's SDF read at the face's uv, so the
// shadow line crosses the eye and the skin around it as one. Read from the 3.8 material shaders
// (MI_R2T1QianXiaMd10011Eye_52BE8393, two irises MI_R2T1FuluoluoMd10011Eye_8D591784); not ported:
// the EyeEmissive glow, 0 in the game's own parameter set, and EyeLightSimulation, black on nearly
// every eye.

// The uv extent of a SecondLight_Width of 1
const WUWA_EYE_SHAPE_UNIT: f32 = 0.225;

struct WuwaEyeLights {
    color: vec3<f32>,
    emission: f32,
}

fn wuwa_eye_rotate(p: vec2<f32>, angle: f32) -> vec2<f32> {
    let s = sin(angle);
    let c = cos(angle);
    return vec2<f32>(c * p.x - s * p.y, s * p.x + c * p.y);
}

// How far the iris behind the cornea moves in the eye's uv: the view ray marched through the height
// field EM.y, one at the eye white (which stays put) and falling toward the pupil. `level` is EM.y
// at `uv`
fn wuwa_eye_parallax(input: GLTFVertexOutput, uv: vec2<f32>, level: f32) -> vec2<f32> {
    let dx = dpdx(uv);
    let dy = dpdy(uv);
    if wuwa_material.eye_parallax < 0.5 {
        return vec2<f32>(0.0);
    }
    let v = normalize(mvp.camera_pos - input.world_position);
    let view = vec3<f32>(
        dot(input.world_tangent, v),
        dot(input.world_bitangent, v),
        dot(normalize(input.world_normal), v),
    );
    let placed = wuwa_material.eye_parallax_offset.xyz;
    let p = vec3<f32>(mix(-placed.x, placed.x, input.color.g), placed.yz) + view;
    // An eye seen edge on has no iris to move
    let depth = max(p.z, 1e-2);
    let reach = -p.xy / depth * (1.0 - level) * wuwa_material.eye_parallax_height;

    let layers = 4.0 + 4.0 * min(abs(view.z), 1.0);
    let layer = 1.0 / layers;
    var offset = vec2<f32>(0.0);
    var ray = 1.0;
    var last_ray = 1.0;
    var last_height = 1.0;
    for (var i = 0; i < i32(layers) + 2; i++) {
        let height = textureSampleGrad(matcap_tex, matcap_tex_sampler, uv + offset, dx, dy).y;
        if ray < height {
            let past = height - ray;
            offset -= past / max(last_ray - last_height + past, 1e-5) * reach * layer;
            break;
        }
        offset += reach * layer;
        last_ray = ray;
        last_height = height;
        ray -= layer;
    }
    return offset;
}

// Where MainTex is read: EyeScale draws the iris larger or smaller about its centre, fading out
// toward the eye white (EM.w). With two irises the centre is the one of the half `uv` lies in.
fn wuwa_iris_uv(uv: vec2<f32>, toward_rim: f32, two_irises: bool) -> vec2<f32> {
    let inside = wuwa_smooth01(clamp((0.9 - toward_rim) / 0.7, 0.0, 1.0));
    let scale = mix(vec2<f32>(1.0), wuwa_material.eye_size.xy * wuwa_material.eye_scale, inside);
    let centre = vec2<f32>(select(0.5, select(0.75, 0.25, uv.x <= 0.5), two_irises), 0.5);
    return (uv - centre) * scale + centre;
}

fn wuwa_eye_lights(
    iris: vec3<f32>,
    uv: vec2<f32>,
    toward_rim: f32,
    side: f32,
) -> WuwaEyeLights {
    let placed = wuwa_material.eye_light_placement;

    let glint = wuwa_material.eye_glint;
    let glint_uv = (uv - glint.xy) / max(glint.zw, vec2<f32>(1e-3)) + vec2<f32>(0.5);
    let inside = wuwa_smooth01(
        clamp((1.0 - toward_rim) / max(wuwa_material.eye_glint_scale, 1e-3), 0.0, 1.0),
    );
    let glint_color = wuwa_material.eye_glint_color;
    let base = iris + textureSample(matcap_tex, matcap_tex_sampler, glint_uv).x * inside *
        glint_color.rgb * glint_color.w;

    // The disc: the distance in its own turned and scaled frame, half a unit its radius
    let disc = wuwa_material.eye_disc;
    let disc_shape = wuwa_material.eye_disc_shape;
    let turned = wuwa_eye_rotate(uv - disc.xy - placed.xy, disc_shape.x * 2.0 * PI);
    let d = length(turned * disc.zw * placed.w);
    let feather = max(fwidth(d), 1e-4);
    let whitened = base + vec3<f32>(clamp((0.5 - d) / feather + 0.5, 0.0, 1.0));
    let across = clamp((1.0 - 1.5384616 * d) * 1.8867924, 0.0, 1.0) - 0.5;
    let edge_lo = disc_shape.y * 1.22 - 0.22;
    let edge_hi = disc_shape.y + 0.22;
    let edge = wuwa_smooth01(
        clamp((1.0 - 2.0 * abs(across) - edge_lo) / max(edge_hi - edge_lo, 1e-3), 0.0, 1.0),
    );
    var color = mix(
        base,
        mix(whitened, wuwa_material.eye_edge_color.rgb, edge),
        disc_shape.z,
    );

    // The shape map, its place moved by SecondLight_Position_02 on the eye vertex color G marks
    let shape = wuwa_material.eye_shape;
    let centre = wuwa_material.eye_shape_place.xy + side * wuwa_material.eye_shape_place.zw +
        placed.xy + vec2<f32>(0.05, 0.0);
    let shape_size = shape.xy * WUWA_EYE_SHAPE_UNIT * placed.w;
    let shape_uv = wuwa_eye_rotate(
        (uv - centre) / max(shape_size, vec2<f32>(1e-3)),
        shape.z,
    ) + vec2<f32>(0.5);
    let map = textureSample(height_light_tex, height_light_tex_sampler, shape_uv);
    color = mix(color, wuwa_material.height_light_color.rgb, map.x);
    color = mix(color, wuwa_material.eye_outline_color.rgb * wuwa_material.eye_outline_color.w, map.y);

    var out: WuwaEyeLights;
    out.color = mix(color, base, placed.z);
    out.emission = map.z * wuwa_material.light_emissive_int * (1.0 - placed.z);
    return out;
}

@fragment
fn fs_main(input: GLTFVertexOutput) -> @location(0) vec4<f32> {
    // UseDifferentColorEyes: MainTex holds an iris per eye, read at UV2
    let two_irises = wuwa_material.eye_different_colors >= 0.5;
    let placed = select(input.uv0, input.uv23.xy, two_irises);
    let em = textureSample(matcap_tex, matcap_tex_sampler, placed);
    let sunk = placed + wuwa_eye_parallax(input, placed, em.y);
    let iris_uv = wuwa_iris_uv(sunk, em.w, two_irises);
    let main = textureSample(main_tex, main_tex_sampler, iris_uv);
    wuwa_alpha_clip(main.a);
    if wuwa_step_depth_only() {
        return vec4<f32>(0.0);
    }
    let n = normalize(input.world_normal);
    let head = wuwa_head_light(key_light_dir());

    // UV1 is the eye's place on the face
    let lit = wuwa_face_sdf_lit(wuwa_face_sdf(input.uv1, head), head, wuwa_material.shadow_width);

    let lights = wuwa_eye_lights(
        main.rgb * wuwa_material.eye_main_tint.rgb,
        input.uv0,
        em.w,
        input.color.g,
    );
    let self_shadow = sample_character_shadow(input.world_position, n, input.position.xy);
    let color = wuwa_toon_combine(
        lights.color,
        wuwa_material.subsurface_color.rgb,
        lit,
        self_shadow,
        1.0,
    );
    return vec4<f32>(color + vec3<f32>(lights.emission), 1.0);
}
