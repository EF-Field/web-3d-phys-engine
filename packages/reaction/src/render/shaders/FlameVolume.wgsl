// A flame as an emitting volume, marched through the unit box it is drawn on (the box stands
// upright and unrotated: the model matrix is a scale and a translation). The box's height is
// the flame's height and its width a little more than the fire's base; what it emits is given:
// the colors of the hot body and of the cooling tip, the level, and how opaque the soot is.
// Shape and motion are noise drawn upward at the speed of a buoyant plume.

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

const FLAME_STEPS = 28;
// The longest a sway of two noise values in [-0.5, 0.5] can be
const SWAY_REACH = 0.70710678;

fn flame_hash(p: vec3<f32>) -> f32 {
    var q = fract(p * vec3<f32>(0.1031, 0.1030, 0.0973));
    q += dot(q, q.yxz + 33.33);
    return fract((q.x + q.y) * q.z);
}

// Value noise on the unit lattice, smoothly interpolated
fn flame_noise(p: vec3<f32>) -> f32 {
    let cell = floor(p);
    let f = fract(p);
    let u = f * f * (3.0 - 2.0 * f);
    let x00 = mix(flame_hash(cell), flame_hash(cell + vec3<f32>(1.0, 0.0, 0.0)), u.x);
    let x10 = mix(flame_hash(cell + vec3<f32>(0.0, 1.0, 0.0)), flame_hash(cell + vec3<f32>(1.0, 1.0, 0.0)), u.x);
    let x01 = mix(flame_hash(cell + vec3<f32>(0.0, 0.0, 1.0)), flame_hash(cell + vec3<f32>(1.0, 0.0, 1.0)), u.x);
    let x11 = mix(flame_hash(cell + vec3<f32>(0.0, 1.0, 1.0)), flame_hash(cell + vec3<f32>(1.0, 1.0, 1.0)), u.x);
    return mix(mix(x00, x10, u.y), mix(x01, x11, u.y), u.z);
}

fn flame_fbm(p: vec3<f32>) -> f32 {
    var sum = 0.0;
    var amplitude = 0.5;
    var q = p;
    for (var i = 0; i < 3; i++) {
        sum += amplitude * flame_noise(q);
        q = q * 2.03 + vec3<f32>(17.1, 3.7, 9.2);
        amplitude *= 0.5;
    }
    return sum / 0.875;
}

// How much burning gas there is at a point of the box: p in [-0.5, 0.5]^3, y up.
// `aspect` is the flame's height over its width, so the noise keeps its grain in world space.
fn flame_density(at: vec3<f32>, aspect: f32, clock: f32) -> f32 {
    // The wind leans the flame: its axis crosses the box from one bottom corner region to
    // the opposite top one, and the box is that much wider than the flame
    let p = vec3<f32>((at.x - shader_params.lean * at.y) * shader_params.slim, at.y, at.z);
    let h = p.y + 0.5;
    let grain = vec3<f32>(p.x, p.y * aspect, p.z) * shader_params.detail;
    let scroll = vec3<f32>(0.0, -clock, 0.0);
    // Wide at the base, drawn to a point at the tip
    let width = 0.4 * pow(max(1.0 - h, 0.0), 0.65) * (0.55 + 0.45 * smoothstep(0.0, 0.15, h));
    // Beyond the flame's width and the farthest its sway reaches there is none, whatever the
    // noise says: most of the box, and the noise is the cost of a step
    if (length(p.xz) >= width + SWAY_REACH * 0.45 * h) {
        return 0.0;
    }
    // The flame sways more the higher it is above what holds it
    let sway = vec2<f32>(
        flame_noise(grain * 0.5 + scroll * 0.6 + vec3<f32>(shader_params.seed, 0.0, 0.0)),
        flame_noise(grain * 0.5 + scroll * 0.6 + vec3<f32>(0.0, 0.0, shader_params.seed + 7.0)),
    ) - 0.5;
    let axis = p.xz - sway * 0.45 * h;
    let body = 1.0 - smoothstep(width * 0.35, width, length(axis));
    if (body <= 0.0) {
        return 0.0;
    }
    // Turbulence eats into it from the tip down
    let eaten = flame_fbm(grain + scroll + vec3<f32>(shader_params.seed));
    return clamp(body - eaten * (0.25 + 1.1 * h), 0.0, 1.0);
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
    // Where the ray leaves the box it entered through this fragment
    let far = (sign(direction) * 0.5 - entry) / direction;
    let span = max(min(min(far.x, far.y), far.z), 0.0);
    let aspect = scale.y / scale.z;
    let clock = time_data.time * shader_params.rise;

    let stride = span / f32(FLAME_STEPS);
    var light = vec3<f32>(0.0);
    var cover = 0.0;
    for (var i = 0; i < FLAME_STEPS; i++) {
        let p = entry + direction * (stride * (f32(i) + 0.5));
        let density = flame_density(p, aspect, clock);
        if (density <= 0.0) {
            continue;
        }
        let h = p.y + 0.5;
        // Hot where the gas is dense, cooling toward the tip and the edge
        let heat = density * (1.0 - 0.6 * h);
        var emitted = mix(shader_params.tip_color, shader_params.core_color, heat);
        // The thin shell at the base burns clean, without soot to glow
        let shell = (1.0 - smoothstep(0.0, 0.22, h)) * (1.0 - smoothstep(0.1, 0.6, density));
        emitted = mix(emitted, shader_params.base_color, shell * shader_params.premix);
        // World length of this step, so a bigger flame is a thicker one
        let length_world = length(direction * stride * scale);
        let absorbed = 1.0 - exp(-density * shader_params.opacity * length_world);
        light += (1.0 - cover) * emitted * shader_params.level * absorbed;
        // A thin flame is bright without hiding what is behind it
        cover += (1.0 - cover) * absorbed * shader_params.veil;
    }
    return vec4f(light, cover);
}
