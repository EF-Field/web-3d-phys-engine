// A ProceduralMaterial (material/procedural.ts) drawn once per instance of an InstanceBatch: the
// permutation's shape (procedural/shapes/*.wgsl) bends the grid and cuts, colours and bumps its
// surface from the instance's seed (MESH_INSTANCE params.x). Shaded by the scene's Default Lit
// model, plus the key light let through from behind; double sided, alpha-tested. A precipitation
// batch (InstanceBatch.precipitation) moves its instances itself: each record's translation is its
// place in a box kept about the camera, which it falls, sways and turns through, wrapping
// around the box's faces or landing on a ground (InstancePrecipitation.ground).

struct InstanceInput {
    @location(8) row0: vec4<f32>,
    @location(9) row1: vec4<f32>,
    @location(10) row2: vec4<f32>,
    @location(11) params: vec4<f32>,
}

struct ProceduralVertexOutput {
    @builtin(position) position: vec4<f32>,
    @location(0) world_position: vec3<f32>,
    @location(1) world_normal: vec3<f32>,
    @location(2) world_tangent: vec3<f32>,
    @location(3) world_bitangent: vec3<f32>,
    @location(4) uv: vec2<f32>,
    @location(5) @interpolate(flat) seed: u32,
    @location(6) @interpolate(flat) tint: vec3<f32>,
}

// MESH_INSTANCE params.zw (frame/types.ts encodeInstanceEmission); white when unset
fn decode_instance_tint(params: vec2<f32>) -> vec3<f32> {
    if params.y <= 0.0 {
        return vec3<f32>(1.0);
    }
    let packed = u32(params.x);
    let hue = vec3<f32>(f32((packed >> 16u) & 255u), f32((packed >> 8u) & 255u), f32(packed & 255u));
    return hue / 255.0 * params.y;
}

struct PrecipitationPose {
    position: vec3<f32>,
    rotation: vec4<f32>,
    // Shrinks an instance to nothing at the box's faces, where it wraps, at the camera, and at
    // the end of its time on the ground
    scale: f32,
}

// Where a falling instance is now: falling through the box about the camera, wrapping around
// its faces, or, over a ground, cycling through a fall from the box's height and a rest on the
// ground, landing at a new place every cycle
fn precipitation_pose(birth: vec3<f32>, seed: u32, size: f32) -> PrecipitationPose {
    let box = batch.precipitation.x;
    let t = time_data.time;
    let linger = batch.precipitation_wind.w;
    let phase = 6.2831853 * seed_random(seed, 40u);
    let rate = seed_range(seed, 41u, 0.6, 1.4);
    let fall = batch.precipitation.y * seed_range(seed, 42u, 0.7, 1.3);
    let wind = batch.precipitation_wind.xyz;

    var pose: PrecipitationPose;
    pose.scale = 1.0;
    var moved: vec3<f32>;
    var airborne = t;
    var resting = false;
    if linger > 0.0 {
        let fall_time = box / fall;
        let period = fall_time + linger;
        let clock = t + seed_random(seed, 47u) * period;
        let cycle = floor(clock / period);
        let age = clock - cycle * period;
        airborne = min(age, fall_time);
        resting = age > fall_time;
        let shift = box * vec2<f32>(seed_random(seed + u32(cycle) * 7919u, 48u), seed_random(seed + u32(cycle) * 7919u, 49u));
        moved = vec3<f32>(birth.x + shift.x, batch.precipitation_ground.x + box - fall * airborne, birth.z + shift.y) +
            vec3<f32>(wind.x, 0.0, wind.z) * airborne;
        pose.scale = 1.0 - smoothstep(0.5 * linger, linger, age - fall_time);
    } else {
        moved = birth + (wind - vec3<f32>(0.0, fall, 0.0)) * t;
    }
    moved += batch.precipitation.z * vec3<f32>(sin(airborne * rate + phase), 0.0, cos(0.8 * airborne * rate + 1.3 * phase));

    let origin = mvp.camera_pos - vec3<f32>(0.5 * box);
    var local = moved - origin - box * floor((moved - origin) / box);
    var gap = min(local, vec3<f32>(box) - local);
    if linger > 0.0 {
        // Wrapped across the ground only: its height is the fall's
        local.y = moved.y - origin.y;
        gap.y = box;
    }
    pose.position = origin + local;
    if resting {
        // Lying on the ground, clear of it by a little of its own size
        pose.position.y = batch.precipitation_ground.x + 0.05 * size;
        pose.rotation = vec4<f32>(0.0, sin(0.5 * phase), 0.0, cos(0.5 * phase));
    } else {
        let axis = normalize(vec3<f32>(seed_random(seed, 43u), seed_random(seed, 44u), seed_random(seed, 45u)) - 0.5 + vec3<f32>(0.0, 1e-3, 0.0));
        let angle = batch.precipitation.w * seed_range(seed, 46u, 0.5, 1.5) * airborne + phase;
        pose.rotation = vec4<f32>(axis * sin(0.5 * angle), cos(0.5 * angle));
    }
    let edge = min(gap.x, min(gap.y, gap.z));
    let near = length(pose.position - mvp.camera_pos);
    pose.scale *= smoothstep(0.0, 0.08 * box, edge) * smoothstep(0.02 * box, 0.06 * box, near);
    return pose;
}

@vertex
fn vs_main(input: GLTFVertexInput, instance: InstanceInput) -> ProceduralVertexOutput {
    var output: ProceduralVertexOutput;
    let seed = u32(max(instance.params.x, 0.0));

    // The bent surface, and its frame by finite differences along u and v
    let delta = 0.01;
    let uv = input.texcoord_0;
    var p = shape_bend(input.position, uv, seed);
    var du = shape_bend(input.position + vec3<f32>(delta, 0.0, 0.0), uv + vec2<f32>(delta, 0.0), seed) - p;
    var dv = shape_bend(input.position + vec3<f32>(0.0, 0.0, delta), uv + vec2<f32>(0.0, delta), seed) - p;

    // Rotation and uniform scale only (MESH_INSTANCE): the linear part carries directions too
    var linear = transpose(mat3x3<f32>(instance.row0.xyz, instance.row1.xyz, instance.row2.xyz));
    var translation = vec3<f32>(instance.row0.w, instance.row1.w, instance.row2.w);
    var scale = 1.0;
    if batch.precipitation.x > 0.0 {
        // A precipitation instance's record gives its size and place; its turning is all the precipitation's
        let size = length(instance.row0.xyz);
        let pose = precipitation_pose(translation, seed, size);
        translation = pose.position;
        scale = pose.scale;
        linear = mat3x3<f32>(vec3<f32>(size, 0.0, 0.0), vec3<f32>(0.0, size, 0.0), vec3<f32>(0.0, 0.0, size));
        p = quat_rotate(pose.rotation, p);
        du = quat_rotate(pose.rotation, du);
        dv = quat_rotate(pose.rotation, dv);
    }

    let world_position = linear * p * scale + translation;
    output.world_position = world_position;
    output.position = mvp.projection_matrix * mvp.view_matrix * vec4<f32>(world_position, 1.0);
    output.world_tangent = normalize(linear * du);
    output.world_bitangent = normalize(linear * dv);
    output.world_normal = normalize(cross(output.world_bitangent, output.world_tangent));
    output.uv = uv;
    output.seed = seed;
    output.tint = decode_instance_tint(instance.params.zw);
    return output;
}

@fragment
fn fs_main(input: ProceduralVertexOutput) -> @location(0) vec4<f32> {
    let shape = shape_sample(input.uv, input.seed);
    if shape.distance > 0.0 {
        discard;
    }
    let tbn = mat3x3<f32>(
        normalize(input.world_tangent),
        normalize(input.world_bitangent),
        normalize(input.world_normal),
    );
    let view = normalize(mvp.camera_pos - input.world_position);
    var normal = normalize(tbn * shape.normal);
    // Seen from behind, the surface is the same one turned over
    if dot(tbn[2], view) < 0.0 {
        normal = -normal;
    }

    var surface: DefaultLitSurface;
    surface.albedo = shape.albedo * input.tint;
    surface.metallic = 0.0;
    surface.roughness = clamp(material.roughness, 0.02, 1.0);
    surface.occlusion = 1.0;
    surface.normal = normal;
    var color = default_lit(surface, view, input.world_position);

    // The key light behind the surface, filtered through it by its own colour
    let light = key_light_dir();
    let through = clamp(-dot(normal, light), 0.0, 1.0) * material.transmission * (1.0 - shape.thickness);
    color += surface.albedo * through * scene_lighting.light_color.rgb *
        sample_scene_shadow(input.world_position, -normal);
    return vec4<f32>(color, 1.0);
}
