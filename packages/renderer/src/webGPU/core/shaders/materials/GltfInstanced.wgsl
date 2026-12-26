// A glTF material drawn once per instance of an InstanceBatch (frame/types.ts MESH_INSTANCE):
// the world matrix comes from the instance record instead of the draw's MVP block, whose
// model matrix is identity here. With an atlas, the instance's cell is laid over the base
// color through the second UV set. With a vertex animation texture, the vertices follow its
// bones at the instance's frame. With an emission, the emissive map's red channel glows in the
// instance's colour, its green and blue channels in the batch's. Shaded by the scene's Default Lit model (key light and the
// baked environment, lighting/default_lit.wgsl), or by its own surroundings
// (lighting/surroundings.wgsl), or by the light baked over its set
// (lighting/irradiance_volume.wgsl); a ghost batch is that colour tinted and
// see-through.

struct InstanceInput {
    @location(8) row0: vec4<f32>,
    @location(9) row1: vec4<f32>,
    @location(10) row2: vec4<f32>,
    @location(11) params: vec4<f32>,
}

struct InstanceBatchUniforms {
    // x: columns, y: rows, z: 1 when the batch has an atlas; w: 1 when it has a vertex animation
    atlas: vec4<f32>,
    // rgb: the tint a ghost batch's colour turns toward; a: its opacity, 0 for a solid batch
    ghost: vec4<f32>,
    // x: what the flow material's speeds are multiplied by
    flow: vec4<f32>,
    // x: 1 when the batch emits; y: the emissive map's UV set; z: 1 when the emission is
    // multiplied by the base colour; w: 1 when it is kept through the post pass's exposure
    emission: vec4<f32>,
    // rgb: the green channel's colour; w: the power of n·v the green and blue glow fades by
    emission_green: vec4<f32>,
    emission_blue: vec4<f32>,
    // x: the radius kept clear of the batch about the camera's target, in view half heights
    // (0: none); y: the camera's distance to its target; z: 1 when the instances have colours of
    // their own
    camera_clearance: vec4<f32>,
}

// GLTFVertexOutput, without the rest pose, with the instance's emission colour
struct InstancedVertexOutput {
    @builtin(position) position: vec4<f32>,
    @location(0) world_position: vec3<f32>,
    @location(1) world_normal: vec3<f32>,
    @location(2) world_tangent: vec3<f32>,
    @location(3) world_bitangent: vec3<f32>,
    @location(4) uv0: vec2<f32>,
    @location(5) uv1: vec2<f32>,
    @location(6) color: vec4<f32>,
    // The emissive map's UV, and the colour of its red channel
    @location(7) emission_uv: vec2<f32>,
    @location(8) @interpolate(flat) emission: vec3<f32>,
    // The base color map's UV, and the normal, roughness and occlusion maps'
    @location(9) base_uv: vec2<f32>,
    @location(10) surface_uv: vec2<f32>,
}

@group(1) @binding(1) var<uniform> batch: InstanceBatchUniforms;
@group(1) @binding(2) var atlas_texture: texture_2d<f32>;
@group(1) @binding(3) var atlas_sampler: sampler;
// Row = frame; per bone two texels, its rotation quaternion and its translation (w = 1)
@group(1) @binding(4) var vat_texture: texture_2d<f32>;

struct VatPose {
    rotation: vec4<f32>,
    translation: vec3<f32>,
}

// MESH_INSTANCE params.zw (frame/types.ts encodeInstanceEmission)
fn decode_instance_emission(params: vec2<f32>) -> vec3<f32> {
    let packed = u32(params.x);
    let hue = vec3<f32>(f32((packed >> 16u) & 255u), f32((packed >> 8u) & 255u), f32(packed & 255u));
    return hue / 255.0 * params.y;
}

// A tinted batch's MESH_INSTANCE params.y: sRGB 0xRRGGBB, linear
fn decode_instance_tint(value: f32) -> vec3<f32> {
    let packed = u32(value);
    let srgb = vec3<f32>(vec3<u32>(packed >> 16u, packed >> 8u, packed) & vec3<u32>(255u)) / 255.0;
    return select(
        pow((srgb + 0.055) / 1.055, vec3<f32>(2.4)),
        srgb / 12.92,
        srgb <= vec3<f32>(0.04045),
    );
}

// A bone's pose at a fractional frame, between that row and the next
fn vat_pose(bone: u32, frame: f32) -> VatPose {
    let row = i32(floor(frame));
    let next = min(row + 1, i32(textureDimensions(vat_texture).y) - 1);
    let blend = frame - floor(frame);
    let column = i32(bone) * 2;
    let q0 = textureLoad(vat_texture, vec2<i32>(column, row), 0);
    var q1 = textureLoad(vat_texture, vec2<i32>(column, next), 0);
    if dot(q0, q1) < 0.0 {
        q1 = -q1;
    }
    var pose: VatPose;
    pose.rotation = normalize(mix(q0, q1, blend));
    pose.translation = mix(
        textureLoad(vat_texture, vec2<i32>(column + 1, row), 0).xyz,
        textureLoad(vat_texture, vec2<i32>(column + 1, next), 0).xyz,
        blend,
    );
    return pose;
}

// Whether a fragment dithers out of the clearance about the camera's target: a circle a fixed
// fraction of the view's half height across, so the cut keeps one size on screen at every depth
// and zoom (a cone for a perspective lens, a cylinder for an orthographic one), easing out over
// the last tenth before the target. A batch the figure stands on (ground) carries no clearance.
// Interleaved gradient noise (Jimenez) offset per TAA frame, so the accumulated picture fades
// instead of showing the pattern.
fn camera_clearance_cut(world_position: vec3<f32>, pixel: vec2<f32>) -> bool {
    let screen = batch.camera_clearance.x;
    let reach = batch.camera_clearance.y;
    let offset = world_position - mvp.camera_pos;
    let depth = dot(offset, mvp.camera_forward);
    if screen <= 0.0 || depth <= 0.0 || depth >= reach {
        return false;
    }
    // The view's half height at this depth: clip w over the projection's y scale
    let projection = mvp.projection_matrix;
    let half_height = (projection[3][3] - projection[2][3] * depth) / projection[1][1];
    let radius = screen * half_height;
    let axial = length(offset - depth * mvp.camera_forward);
    let fade = (1.0 - smoothstep(0.75 * radius, radius, axial)) *
        (1.0 - smoothstep(0.9 * reach, reach, depth));
    let noise = fract(52.982918 * fract(dot(
        pixel + vec2<f32>(scene_lighting.frame_params.x),
        vec2<f32>(0.06711056, 0.00583715),
    )));
    return fade > noise;
}

@vertex
fn vs_main(input: GLTFVertexInput, instance: InstanceInput) -> InstancedVertexOutput {
    var output: InstancedVertexOutput;

    // A vertex follows up to two bones, q·p + t of its rest position; one with no weight rests
    var position = input.position;
    var normal = input.normal;
    var tangent = input.tangent.xyz;
    if batch.atlas.w > 0.0 {
        let rest = 1.0 - input.weights_0.x - input.weights_0.y;
        position = input.position * rest;
        normal = input.normal * rest;
        tangent = input.tangent.xyz * rest;
        for (var k = 0u; k < 2u; k++) {
            let weight = input.weights_0[k];
            if weight > 0.0 {
                let pose = vat_pose(input.joints_0[k], instance.params.y);
                position += weight * (quat_rotate(pose.rotation, input.position) + pose.translation);
                normal += weight * quat_rotate(pose.rotation, input.normal);
                tangent += weight * quat_rotate(pose.rotation, input.tangent.xyz);
            }
        }
    }

    let local = vec4<f32>(position, 1.0);
    let world_position = vec3<f32>(dot(instance.row0, local), dot(instance.row1, local), dot(instance.row2, local));
    output.world_position = world_position;
    output.position = mvp.projection_matrix * mvp.view_matrix * vec4<f32>(world_position, 1.0);

    // Rotation and uniform scale only (MESH_INSTANCE): the linear part carries normals too
    let linear = transpose(mat3x3<f32>(instance.row0.xyz, instance.row1.xyz, instance.row2.xyz));
    output.world_normal = normalize(linear * normal);
    if length(tangent) > 0.0 {
        output.world_tangent = normalize(linear * tangent);
        output.world_bitangent = cross(output.world_normal, output.world_tangent) * input.tangent.w;
    } else {
        output.world_tangent = vec3<f32>(1.0, 0.0, 0.0);
        output.world_bitangent = vec3<f32>(0.0, 0.0, 1.0);
    }

    output.uv0 = input.texcoord_0;
    output.uv1 = input.texcoord_1;
    output.base_uv = gltf_map_uv(
        input.texcoord_0, input.texcoord_1, material.uv_sets.x, material.base_color_tiling);
    output.surface_uv = gltf_map_uv(
        input.texcoord_0, input.texcoord_1, material.uv_sets.y, material.surface_tiling);
    output.emission_uv = select(input.texcoord_0, input.texcoord_1, batch.emission.y > 0.0);
    output.emission = decode_instance_emission(instance.params.zw);
    if batch.atlas.z > 0.0 {
        let columns = batch.atlas.x;
        let cell = instance.params.x;
        let corner = vec2<f32>(cell - columns * floor(cell / columns), floor(cell / columns));
        output.uv1 = (corner + input.texcoord_1) / batch.atlas.xy;
    }
    output.color = input.color_0;
    if batch.camera_clearance.z > 0.0 {
        output.color = vec4<f32>(output.color.rgb * decode_instance_tint(instance.params.y), output.color.a);
    }
    return output;
}

@fragment
fn fs_main(input: InstancedVertexOutput) -> @location(0) vec4<f32> {
    if camera_clearance_cut(input.world_position, input.position.xy) {
        discard;
    }
    var base_color = textureSample(base_color_texture, base_color_sampler, input.base_uv);
    let cell = textureSample(atlas_texture, atlas_sampler, input.uv1);
    if batch.atlas.z > 0.0 {
        base_color = vec4<f32>(mix(base_color.rgb, cell.rgb, cell.a), base_color.a);
    }
    base_color = base_color * material.base_color_factor * input.color;
    if material.alpha_cutoff > 0.0 && base_color.a < material.alpha_cutoff {
        discard;
    }

    // The ORM map: occlusion, roughness, metallic in R, G, B
    let orm = textureSample(metallic_roughness_texture, metallic_roughness_sampler, input.surface_uv);
    let occlusion = textureSample(occlusion_texture, occlusion_sampler, input.surface_uv).r;
    let tangent_normal = (textureSample(normal_texture, normal_sampler, input.surface_uv).xyz * 2.0 - 1.0) *
        vec3<f32>(material.normal_scale, material.normal_scale, 1.0);
    let tbn = mat3x3<f32>(
        normalize(input.world_tangent),
        normalize(input.world_bitangent),
        normalize(input.world_normal),
    );
    var surface: DefaultLitSurface;
    surface.albedo = base_color.rgb;
    surface.metallic = orm.b * material.metallic_factor;
    surface.roughness = clamp(orm.g * material.roughness_factor, 0.02, 1.0);
    surface.occlusion = mix(1.0, occlusion, material.occlusion_strength);
    surface.normal = normalize(tbn * normalize(tangent_normal));
    let view = normalize(mvp.camera_pos - input.world_position);
    var emissive = textureSample(emissive_texture, emissive_sampler, input.uv0).rgb *
        material.emissive_factor;
    let mask = textureSample(emissive_texture, emissive_sampler, input.emission_uv).rgb;
    if batch.emission.x > 0.0 {
        let facing = pow(clamp(dot(surface.normal, view), 1e-4, 1.0), batch.emission_green.w);
        let glow = mask.r * input.emission +
            facing * (mask.g * batch.emission_green.rgb + mask.b * batch.emission_blue.rgb);
        emissive += glow * mix(vec3<f32>(1.0), base_color.rgb, batch.emission.z) *
            post_exposure_scale(batch.emission.w);
    }
    var lit: vec3<f32>;
    if surroundings.center.w > 0.0 {
        lit = default_lit_in_surroundings(surface, view, input.world_position);
    } else if in_irradiance_volume(input.world_position) {
        lit = default_lit_in_irradiance_volume(
            surface, view, input.world_position, normalize(input.world_normal));
    } else {
        lit = default_lit(surface, view, input.world_position);
    }
    let color = lit + emissive;

    if batch.ghost.a > 0.0 {
        return vec4<f32>(mix(color, batch.ghost.rgb, 0.6), batch.ghost.a);
    }
    return vec4<f32>(color, base_color.a);
}
