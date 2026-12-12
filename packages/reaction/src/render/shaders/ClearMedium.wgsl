// A clear solid or liquid in an upright box (water, ice): what the eye gets from it is the
// light its surface reflects, the light that crosses it, and the light scattered inside it.
// The path through the box is exact (the model matrix is a scale and a translation), so the
// absorption and the scattering follow Beer-Lambert over the real thickness.

@vertex
fn vs_main(input: VertexInput) -> StandardVertexOutput {
    var out: StandardVertexOutput;
    let world = mvp.model_matrix * vec4<f32>(input.position, 1.0);
    out.clip_position = mvp.projection_matrix * mvp.view_matrix * world;
    out.world_position = world.xyz;
    out.world_normal = (mvp.normal_matrix * vec4<f32>(input.normal, 0.0)).xyz;
    out.uv = input.uv;
    return out;
}

const CLEAR_KEY = vec3<f32>(0.35, 0.8, 0.5);
const CLEAR_STEPS = 24;

fn clear_hash(p: vec3<f32>) -> f32 {
    var q = fract(p * vec3<f32>(0.1031, 0.1030, 0.0973));
    q += dot(q, q.yxz + 33.33);
    return fract((q.x + q.y) * q.z);
}

fn clear_noise(p: vec3<f32>) -> f32 {
    let cell = floor(p);
    let f = fract(p);
    let u = f * f * (3.0 - 2.0 * f);
    let x00 = mix(clear_hash(cell), clear_hash(cell + vec3<f32>(1.0, 0.0, 0.0)), u.x);
    let x10 = mix(clear_hash(cell + vec3<f32>(0.0, 1.0, 0.0)), clear_hash(cell + vec3<f32>(1.0, 1.0, 0.0)), u.x);
    let x01 = mix(clear_hash(cell + vec3<f32>(0.0, 0.0, 1.0)), clear_hash(cell + vec3<f32>(1.0, 0.0, 1.0)), u.x);
    let x11 = mix(clear_hash(cell + vec3<f32>(0.0, 1.0, 1.0)), clear_hash(cell + vec3<f32>(1.0, 1.0, 1.0)), u.x);
    return mix(mix(x00, x10, u.y), mix(x01, x11, u.y), u.z);
}

// One family of fracture sheets: parallel planes across `normal`, bent a little, each a thin
// shell that scatters
fn clear_sheets(p: vec3<f32>, normal: vec3<f32>, offset: f32) -> f32 {
    let bend = 0.12 * (clear_noise(p * 1.7 + vec3<f32>(offset)) - 0.5);
    let across = dot(p, normal) * shader_params.crack_scale * 0.5 + offset + bend;
    // Only some of the sheets broke through: a slow noise decides where
    let broken = smoothstep(0.45, 0.6, clear_noise(p * 0.9 + vec3<f32>(offset * 3.1)));
    return (1.0 - smoothstep(0.0, 0.012, abs(fract(across) - 0.5))) * broken;
}

// Fracture sheets inside the solid, along three unrelated directions
fn clear_cracks(p: vec3<f32>) -> f32 {
    return clear_sheets(p, vec3<f32>(0.80, 0.27, 0.53), 0.13)
        + clear_sheets(p, vec3<f32>(-0.36, 0.48, 0.80), 0.61)
        + clear_sheets(p, vec3<f32>(0.19, -0.91, 0.37), 0.37);
}

@fragment
fn fs_main(in: StandardVertexOutput) -> @location(0) vec4f {
    let origin = mvp.model_matrix[3].xyz;
    let scale = vec3<f32>(
        length(mvp.model_matrix[0].xyz),
        length(mvp.model_matrix[1].xyz),
        length(mvp.model_matrix[2].xyz),
    );
    let view = normalize(in.world_position - mvp.camera_pos);
    var normal = normalize(in.world_normal);
    // Ripples on a face that looks up: a liquid's surface is never still
    let up = max(normal.y, 0.0);
    let ripple_at = vec3<f32>(in.world_position.xz * shader_params.ripple_scale, time_data.time * 0.6);
    let slope = vec2<f32>(
        clear_noise(ripple_at) - clear_noise(ripple_at + vec3<f32>(0.37, 0.0, 0.0)),
        clear_noise(ripple_at) - clear_noise(ripple_at + vec3<f32>(0.0, 0.37, 0.0)),
    );
    normal = normalize(normal + vec3<f32>(slope.x, 0.0, slope.y) * shader_params.ripple * up);

    // Schlick's Fresnel: a clear medium is a mirror at a grazing angle and a window head-on
    let facing = max(dot(-view, normal), 0.0);
    let fresnel = shader_params.f0 + (1.0 - shader_params.f0) * pow(1.0 - facing, 5.0);

    // What the surface mirrors: the surroundings' light, brighter toward the sky, and the key
    // light's own image, sharp on a smooth (wet) surface and spread on a frosted one
    let mirrored = reflect(view, normal);
    let surroundings = shader_params.sky_color * (0.35 + 0.65 * max(mirrored.y, 0.0));
    let shine = mix(24.0, 600.0, shader_params.gloss);
    let highlight = pow(max(dot(mirrored, normalize(CLEAR_KEY)), 0.0), shine) * (0.3 + 2.2 * shader_params.gloss);
    let reflected = surroundings + vec3<f32>(highlight);

    // The ray's way through the box, refracted at the surface it enters by
    let bent = refract(view, normal, 1.0 / shader_params.ior);
    let inside = select(bent, view, dot(bent, bent) < 0.5);
    let entry = (in.world_position - origin) / scale;
    let direction = inside / scale;
    let far = (sign(direction) * 0.5 - entry) / direction;
    let span = max(min(min(far.x, far.y), far.z), 0.0);
    let path = length(direction * span * scale);

    // Cracks met on the way add to the scattering
    var cracks = 0.0;
    if (shader_params.cracks > 0.0) {
        for (var i = 0; i < CLEAR_STEPS; i++) {
            let p = entry + direction * (span * (f32(i) + 0.5) / f32(CLEAR_STEPS));
            cracks += clear_cracks(p * scale + vec3<f32>(shader_params.seed));
        }
        cracks = cracks / f32(CLEAR_STEPS) * shader_params.cracks;
    }

    let passed = exp(-shader_params.absorption * path);
    let scattered = 1.0 - exp(-(shader_params.scatter * path + cracks));
    // Scattered light is the key and the fill on the cloud inside, tinted by the medium
    let diffuse = 0.45 + 0.55 * max(dot(normal, normalize(CLEAR_KEY)), 0.0);
    let cloud = shader_params.scatter_color * diffuse;

    let through = (passed.x + passed.y + passed.z) / 3.0 * (1.0 - scattered);
    let body_light = cloud * scattered + shader_params.glow;
    let color = reflected * fresnel + body_light * (1.0 - fresnel);
    let alpha = 1.0 - (1.0 - fresnel) * through;
    return vec4f(color, alpha);
}
