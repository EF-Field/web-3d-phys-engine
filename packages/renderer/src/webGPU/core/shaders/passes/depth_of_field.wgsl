// Depth of field (DepthOfFieldPass.ts): each point drawn as the disc a thin lens images it as,
// or as a range set by hand has it,
// in linear HDR ahead of the bloom, so a highlight spreads into a disc of its own brightness.
// Three steps. The prefilter halves the scene and works out each texel's circle of confusion.
// The gather collects, at half resolution, what reaches a texel: what lies behind the focus
// and what lies in front of it apart, since only the front spreads over what is in focus. The
// composite lays both over the scene at full resolution, where the scene is out of focus.
//
// A circle's radius is signed: positive behind the focus, negative in front.

// The gather's disc: rings of 7, 14, 21... taps about one in the middle, each tap standing for an
// equal share of the disc's area
const RINGS: i32 = 4;
const TAPS_PER_RING: i32 = 7;
const TAPS: f32 = f32(1 + TAPS_PER_RING * RINGS * (RINGS + 1) / 2);
const TAP_ANGLE: f32 = TWO_PI / f32(TAPS_PER_RING);

@vertex
fn vs_main(@builtin(vertex_index) index: u32) -> FullscreenVertex {
    return fullscreen_vertex(index, 0.0);
}

fn circle_radius(depth: f32) -> f32 {
    let distance = depth_of_field.projection.y / (depth + depth_of_field.projection.x);
    let lens = depth_of_field.lens;
    let near = depth_of_field.near;
    let far = depth_of_field.far;
    let radius = lens.y * (1.0 - lens.x / distance)
        + far.z * saturate((distance - far.x) / far.y)
        - near.z * saturate((near.x - distance) / near.y);
    return clamp(radius, -depth_of_field.reach, depth_of_field.reach);
}

// How far a pixel has gone from the sharp scene to the blurred one, by its circle's radius
fn blurred(radius: f32) -> f32 {
    return smoothstep(0.25, 1.0, radius);
}

// The spacing of the gather's taps, half-resolution pixels
fn tap_spacing() -> f32 {
    return max(depth_of_field.reach / (f32(RINGS) + 0.5), 1.0);
}

// The four scene texels under a half-resolution one, the more blurred the heavier, so what is in
// focus stays out of the blur beside it; Karis weights keep one very bright texel from flickering
// as a whole disc
@fragment
fn fs_prefilter(input: FullscreenVertex) -> @location(0) vec4<f32> {
    let base = vec2<i32>(input.position.xy) * 2;
    let last = vec2<i32>(textureDimensions(scene_color)) - 1;
    var color = vec3<f32>(0.0);
    var weights = 0.0;
    var widest = 0.0;
    for (var i = 0; i < 4; i++) {
        let texel = min(base + vec2<i32>(i & 1, i >> 1), last);
        let tap = textureLoad(scene_color, texel, 0).rgb;
        let radius = circle_radius(textureLoad(scene_depth, texel, 0));
        let peak = max(tap.r, max(tap.g, tap.b)) * depth_of_field.exposure;
        let weight = (abs(radius) + 1e-3) / (1.0 + peak);
        color += tap * weight;
        weights += weight;
        widest = select(widest, radius, abs(radius) > abs(widest));
    }
    return vec4<f32>(color / weights, widest);
}

struct Gathered {
    // The scene behind the focus, premultiplied by how blurred the texel itself is there: a
    // texel in focus weighs nothing in the composite's filtering
    @location(0) far: vec4<f32>,
    // The scene in front of the focus, premultiplied by how much of the texel it covers
    @location(1) near: vec4<f32>,
}

@fragment
fn fs_gather(input: FullscreenVertex) -> Gathered {
    let texel = vec2<i32>(input.position.xy);
    let last = vec2<i32>(textureDimensions(half_scene)) - 1;
    let own = textureLoad(half_scene, texel, 0);
    let spacing = tap_spacing();
    // The radius of the disc all the taps fill, and the area each stands for, as a squared radius
    let filled = (f32(RINGS) + 0.5) * spacing;
    let tap_area = filled * filled / TAPS;

    var far = vec4<f32>(0.0);
    var near = vec4<f32>(0.0);
    for (var ring = 0; ring <= RINGS; ring++) {
        let distance = f32(ring) * spacing;
        let taps = max(ring * TAPS_PER_RING, 1);
        for (var i = 0; i < taps; i++) {
            let angle = f32(i) * TAP_ANGLE / f32(max(ring, 1));
            let offset = vec2<i32>(round(distance * vec2<f32>(cos(angle), sin(angle))));
            let tap = textureLoad(half_scene, clamp(texel + offset, vec2<i32>(0), last), 0);
            // Behind the focus a tap reaches no further than this texel's own circle: what is
            // blurred there never spreads over what stands sharp before it
            let behind = max(min(own.a, tap.a), 0.0);
            far += vec4<f32>(tap.rgb, 1.0) * saturate((behind - distance) / spacing + 1.0);
            // In front it spreads over all its circle, as thin as that is wide
            let before = -tap.a;
            if (before > 0.0) {
                // The taps it lands on thin out over one spacing, as a disc half of that wider
                let width = min(before + 0.5 * spacing, filled);
                let cover = saturate((before - distance) / spacing + 1.0)
                    * min(tap_area / (width * width), 1.0) * blurred(before);
                near += vec4<f32>(tap.rgb, 1.0) * cover;
            }
        }
    }
    var out: Gathered;
    out.far = vec4<f32>(far.rgb / far.a, 1.0) * blurred(own.a);
    // Half its disc covers what stands at its own outline, and what lies behind it there was never
    // drawn: taken twice, the cover is whole up to the outline and thins out beyond it, where the
    // scene behind is known
    out.near = near * (saturate(2.0 * near.a) / max(near.a, 1e-4));
    return out;
}

// Over the scene by the blend state: C = C_scene · (1 − a) + rgb
@fragment
fn fs_composite(input: FullscreenVertex) -> @location(0) vec4<f32> {
    let radius = circle_radius(textureLoad(scene_depth, vec2<i32>(input.position.xy), 0));
    let uv = ndc_to_uv(input.ndc);
    // A tent as wide as the gather's taps are apart fills in between them
    let stride = 0.5 * tap_spacing() / vec2<f32>(textureDimensions(far_field));
    var far = vec4<f32>(0.0);
    var near = vec4<f32>(0.0);
    for (var y = -1; y <= 1; y++) {
        for (var x = -1; x <= 1; x++) {
            let at = uv + vec2<f32>(f32(x), f32(y)) * stride;
            let weight = f32((2 - abs(x)) * (2 - abs(y))) / 16.0;
            far += textureSampleLevel(far_field, linear_clamp, at, 0.0) * weight;
            near += textureSampleLevel(near_field, linear_clamp, at, 0.0) * weight;
        }
    }
    let behind = blurred(radius);
    // A pixel itself in front of the focus is blurred through, also where its own disc thins out
    let before = max(near.a, blurred(-radius));
    let near_color = near.rgb / max(near.a, 1e-4);
    return vec4<f32>(
        near_color * before + far.rgb / max(far.a, 1e-4) * behind * (1.0 - before),
        1.0 - (1.0 - behind) * (1.0 - before),
    );
}
