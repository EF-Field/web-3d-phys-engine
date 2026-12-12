// Smoke and steam rising off a body, marched through the unit box they are drawn in (upright
// and unrotated: the model matrix is a scale and a translation). The plume starts `base` wide
// at the bottom of the box and fills its width at the top; the air it draws in thins it, so
// what it blocks per length falls with the square of its width. Two things block light: haze,
// which stays, and fog, which is there only while the plume's gas is more than `clears` of the
// mixture. Each scatters its share of what it blocks toward the eye and absorbs the rest.

@vertex
fn vs_main(input: VertexInput) -> StandardVertexOutput {
    var out: StandardVertexOutput;
    let world = mvp.model_matrix * vec4<f32>(input.position, 1.0);
    out.clip_position = mvp.projection_matrix * mvp.view_matrix * world;
    out.world_position = world.xyz;
    out.world_normal = input.normal;
    out.uv = input.uv;
    return out;
}

const PLUME_STEPS = 32;
// The longest a sway of two noise values in [-0.5, 0.5] can be
const SWAY_REACH = 0.70710678;

fn plume_hash(p: vec3<f32>) -> f32 {
    var q = fract(p * vec3<f32>(0.1031, 0.1030, 0.0973));
    q += dot(q, q.yxz + 33.33);
    return fract((q.x + q.y) * q.z);
}

// Value noise on the unit lattice, smoothly interpolated
fn plume_noise(p: vec3<f32>) -> f32 {
    let cell = floor(p);
    let f = fract(p);
    let u = f * f * (3.0 - 2.0 * f);
    let x00 = mix(plume_hash(cell), plume_hash(cell + vec3<f32>(1.0, 0.0, 0.0)), u.x);
    let x10 = mix(plume_hash(cell + vec3<f32>(0.0, 1.0, 0.0)), plume_hash(cell + vec3<f32>(1.0, 1.0, 0.0)), u.x);
    let x01 = mix(plume_hash(cell + vec3<f32>(0.0, 0.0, 1.0)), plume_hash(cell + vec3<f32>(1.0, 0.0, 1.0)), u.x);
    let x11 = mix(plume_hash(cell + vec3<f32>(0.0, 1.0, 1.0)), plume_hash(cell + vec3<f32>(1.0, 1.0, 1.0)), u.x);
    return mix(mix(x00, x10, u.y), mix(x01, x11, u.y), u.z);
}

fn plume_fbm(p: vec3<f32>) -> f32 {
    var sum = 0.0;
    var amplitude = 0.5;
    var q = p;
    for (var i = 0; i < 3; i++) {
        sum += amplitude * plume_noise(q);
        q = q * 2.03 + vec3<f32>(17.1, 3.7, 9.2);
        amplitude *= 0.5;
    }
    return sum / 0.875;
}

// Share of the source's concentration at a point of the box: p in [-0.5, 0.5]^3, y up.
// Returns (concentration, the plume gas's share of the mixture there).
fn plume_density(at: vec3<f32>, aspect: f32, clock: f32) -> vec2<f32> {
    // The wind carries the plume along as it rises: the box is wider by what the lean takes
    let p = vec3<f32>((at.x - shader_params.lean * at.y) * shader_params.slim, at.y, at.z);
    let h = p.y + 0.5;
    let grain = vec3<f32>(p.x, p.y * aspect, p.z) * shader_params.detail;
    let scroll = vec3<f32>(0.0, -clock, 0.0);
    let radius = 0.5 * mix(shader_params.base, 1.0, h);
    // No hard start above the source and no hard end at the top of the box
    let ends = smoothstep(0.0, 0.04, h) * (1.0 - smoothstep(0.85, 1.0, h));
    // Beyond the column's radius and the farthest its wander reaches there is none, whatever
    // the noise says: most of the box, and the noise is the cost of a step
    if (ends <= 0.0 || length(p.xz) >= radius * (1.0 + SWAY_REACH * 0.5 * h)) {
        return vec2<f32>(0.0);
    }
    // The column wanders more the higher it is
    let sway = vec2<f32>(
        plume_noise(grain * 0.35 + scroll * 0.5 + vec3<f32>(shader_params.seed, 0.0, 0.0)),
        plume_noise(grain * 0.35 + scroll * 0.5 + vec3<f32>(0.0, 0.0, shader_params.seed + 7.0)),
    ) - 0.5;
    let wider = radius / (0.5 * shader_params.base);
    let share = 1.0 / (wider * wider);
    let off_axis = length(p.xz - sway * 0.5 * h * radius) / radius;
    // Dense on the axis, nothing at the edge
    let column = exp(-4.5 * off_axis * off_axis) * (1.0 - smoothstep(0.75, 1.0, off_axis));
    if (column <= 0.0) {
        return vec2<f32>(0.0);
    }
    // Billows: the air folded in leaves holes
    let billow = plume_fbm(grain + scroll + vec3<f32>(shader_params.seed));
    let holes = smoothstep(0.25, 0.75, billow + 0.35 * (1.0 - h));
    return vec2<f32>(share * column * holes * ends * 2.2, share * column);
}

@fragment
fn fs_main(in: StandardVertexOutput) -> @location(0) vec4f {
    let origin = mvp.model_matrix[3].xyz;
    let scale = vec3<f32>(
        length(mvp.model_matrix[0].xyz),
        length(mvp.model_matrix[1].xyz),
        length(mvp.model_matrix[2].xyz),
    );
    let entry = (in.world_position - origin) / scale;
    let direction = normalize(in.world_position - mvp.camera_pos) / scale;
    let far = (sign(direction) * 0.5 - entry) / direction;
    let span = max(min(min(far.x, far.y), far.z), 0.0);
    let aspect = scale.y / scale.z;
    let clock = time_data.time * shader_params.rise;

    let stride = span / f32(PLUME_STEPS);
    let length_world = length(direction * stride * scale);
    var light = vec3<f32>(0.0);
    var cover = 0.0;
    for (var i = 0; i < PLUME_STEPS; i++) {
        let p = entry + direction * (stride * (f32(i) + 0.5));
        let density = plume_density(p, aspect, clock);
        if (density.x <= 0.0) {
            continue;
        }
        // Droplets are there only where the mixture is still saturated
        let fog = shader_params.fog * smoothstep(shader_params.clears, shader_params.clears * 1.6, density.y);
        let blocking = (shader_params.haze + fog) * density.x;
        if (blocking <= 0.0) {
            continue;
        }
        let blocked = 1.0 - exp(-blocking * length_world);
        let albedo = (shader_params.haze * shader_params.haze_albedo + fog * shader_params.fog_albedo)
            / (shader_params.haze + fog);
        // Lit from above: the top of the column is brighter than its underside
        let lit = shader_params.light_color * (0.55 + 0.45 * (p.y + 0.5));
        light += (1.0 - cover) * blocked * albedo * lit;
        cover += (1.0 - cover) * blocked;
    }
    return vec4f(light, cover);
}
