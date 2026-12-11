// A lit solid whose color and glow are runtime parameters: the look of an object that follows
// a simulated state (a temperature, a phase) instead of a texture. Char shrinks as it forms and
// checks into blocks; each block stands a little tilted, the cracks between are deep and dark,
// and where the char is hot they glow brightest, open to the air that burns it. Ash settles on
// the blocks' faces before it fills the cracks.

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

// A fixed key from above the camera's shoulder and a flat fill: enough to read the shape
const STATE_COLOR_KEY = vec3<f32>(0.35, 0.8, 0.5);
const STATE_COLOR_FILL = 0.35;
// How much brighter than the body's mean glow a crack is, and how dim the faces of the blocks
const CRACK_GLOW = 2.5;
const FACE_GLOW = 0.5;
// Width of a crack and of the rounded rim along it, as a share of a block
const CRACK_WIDTH = 0.07;
const RIM_WIDTH = 0.25;
// How far a block's face leans off the surface, and the sheen of fresh char
const BLOCK_TILT = 0.35;
const CHAR_SHEEN = 0.25;

fn state_hash(p: vec3<f32>) -> vec3<f32> {
    var q = fract(p * vec3<f32>(0.1031, 0.1030, 0.0973));
    q += dot(q, q.yxz + 33.33);
    return fract((q.xxy + q.yxx) * q.zyx);
}

// Value noise on the unit lattice, smoothly interpolated
fn state_noise(p: vec3<f32>) -> f32 {
    let cell = floor(p);
    let f = fract(p);
    let u = f * f * (3.0 - 2.0 * f);
    let x00 = mix(state_hash(cell).x, state_hash(cell + vec3<f32>(1.0, 0.0, 0.0)).x, u.x);
    let x10 = mix(state_hash(cell + vec3<f32>(0.0, 1.0, 0.0)).x, state_hash(cell + vec3<f32>(1.0, 1.0, 0.0)).x, u.x);
    let x01 = mix(state_hash(cell + vec3<f32>(0.0, 0.0, 1.0)).x, state_hash(cell + vec3<f32>(1.0, 0.0, 1.0)).x, u.x);
    let x11 = mix(state_hash(cell + vec3<f32>(0.0, 1.0, 1.0)).x, state_hash(cell + vec3<f32>(1.0, 1.0, 1.0)).x, u.x);
    return mix(mix(x00, x10, u.y), mix(x01, x11, u.y), u.z);
}

// The Voronoi cell a point lies in, on the plane of a face (u, v): the distance to the nearest
// edge between cells (F2 - F1) and the nearest cell's random vector
struct Block {
    edge: f32,
    id: vec3<f32>,
}

fn state_block(p: vec2<f32>, layer: f32) -> Block {
    let cell = floor(p);
    var first = 8.0;
    var second = 8.0;
    var id = vec3<f32>(0.0);
    for (var y = -1; y <= 1; y++) {
        for (var x = -1; x <= 1; x++) {
            let neighbour = cell + vec2<f32>(f32(x), f32(y));
            let jitter = state_hash(vec3<f32>(neighbour, layer));
            let d = length(neighbour + jitter.xy - p);
            if (d < first) {
                second = first;
                first = d;
                id = jitter;
            } else if (d < second) {
                second = d;
            }
        }
    }
    return Block(second - first, id);
}

@fragment
fn fs_main(in: StandardVertexOutput) -> @location(0) vec4f {
    let normal = normalize(in.world_normal);
    // The face's own plane: the pattern of one face does not smear over the next
    let axis = abs(normal);
    let p = in.world_position / shader_params.cell + vec3<f32>(shader_params.seed * 7.31);
    var plane = p.xy;
    var layer = 0.0;
    if (axis.x >= axis.y && axis.x >= axis.z) {
        plane = p.zy;
        layer = 1.0;
    } else if (axis.y >= axis.z) {
        plane = p.xz;
        layer = 2.0;
    }
    let block = state_block(plane, layer + sign(normal.x + normal.y + normal.z));

    // Char takes the surface over in patches; with all of it char the patches are gone
    let front = 0.05 + 0.9 * state_noise(p * 0.35);
    let charred = 1.0 - smoothstep(shader_params.char - 0.05, shader_params.char + 0.05, front);
    // Widened to a pixel at least, so a crack seen from afar thins out instead of flickering
    let pixel = fwidth(block.edge);
    let crack = (1.0 - smoothstep(0.0, max(CRACK_WIDTH, pixel), block.edge)) * charred;
    let rim = smoothstep(CRACK_WIDTH, max(RIM_WIDTH, 2.0 * pixel), block.edge);
    // Ash lies on the faces first, thickest on what faces up, and fills the cracks last
    let lying = shader_params.ash * (0.6 + 0.4 * max(normal.y, 0.0)) * (0.7 + 0.6 * state_noise(p * 1.7));
    let ashen = clamp(lying * (1.0 - crack), 0.0, 1.0) * charred;

    // A block leans off the surface: it catches the key light differently from its neighbours
    let lean = (block.id - 0.5) * 2.0 * BLOCK_TILT * charred;
    let tilted = normalize(normal + lean - normal * dot(lean, normal));
    let lit = normalize(STATE_COLOR_KEY);
    let diffuse = max(dot(tilted, lit), 0.0);
    let shade = (STATE_COLOR_FILL + (1.0 - STATE_COLOR_FILL) * diffuse) * mix(1.0, 0.55 + 0.45 * rim, charred);
    let view = normalize(mvp.camera_pos - in.world_position);
    let sheen = CHAR_SHEEN * pow(max(dot(reflect(-lit, tilted), view), 0.0), 24.0) * charred * (1.0 - ashen);

    let char_color = shader_params.char_color * (0.75 + 0.5 * block.id.z);
    var color = mix(shader_params.color, char_color, charred);
    color = mix(color, shader_params.ash_color, ashen) * (1.0 - 0.95 * crack);

    // An ember breathes: its blocks brighten and dim as the air reaches them
    let breath = state_noise(p * 0.7 + vec3<f32>(0.0, 0.0, time_data.time * 0.6));
    let ember = mix(1.0, FACE_GLOW * (0.6 + 0.8 * breath) * (1.0 - 0.6 * ashen) + CRACK_GLOW * crack, charred);
    return vec4f(color * shade + vec3<f32>(sheen) + shader_params.glow * ember, 1.0);
}
