@vertex
fn vs_main(input: GLTFVertexInput) -> GLTFVertexOutput {
    var output: GLTFVertexOutput;
    
    let skin = gltf_skin_matrix(input.joints_0, input.weights_0);
    let morphed = gltf_morph(input.vertex_index, input.position, input.normal);
    let world_position = mvp.model_matrix * skin * vec4<f32>(morphed.position, 1.0);
    output.world_position = world_position.xyz;
    
    // Clip-space position
    output.position = mvp.projection_matrix * mvp.view_matrix * world_position;
    
    // Transform the normal and tangent to world space
    output.world_normal = normalize((mvp.normal_matrix * skin * vec4<f32>(morphed.normal, 0.0)).xyz);
    
    // Handle the tangent (when present)
    if length(input.tangent.xyz) > 0.0 {
        output.world_tangent = normalize((mvp.model_matrix * skin * vec4<f32>(input.tangent.xyz, 0.0)).xyz);
        output.world_bitangent = cross(output.world_normal, output.world_tangent) * input.tangent.w;
    } else {
        // Default tangent space
        output.world_tangent = vec3<f32>(1.0, 0.0, 0.0);
        output.world_bitangent = vec3<f32>(0.0, 0.0, 1.0);
    }
    
    // Pass through UVs and color
    output.uv0 = input.texcoord_0;
    output.uv1 = input.texcoord_1;
    output.color = input.color_0;

    return output;
}

// Shaded by the scene's Default Lit model (lighting/default_lit.wgsl), as instanced glTF and the
// scene's other PBR surfaces are.
@fragment
fn fs_main(input: GLTFVertexOutput) -> @location(0) vec4<f32> {
    let base_uv = gltf_map_uv(
        input.uv0, input.uv1, material.uv_sets.x, material.base_color_tiling);
    let surface_uv = gltf_map_uv(
        input.uv0, input.uv1, material.uv_sets.y, material.surface_tiling);
    var base_color = textureSample(base_color_texture, base_color_sampler, base_uv);
    base_color = base_color * material.base_color_factor * input.color;
    if material.alpha_cutoff > 0.0 && base_color.a < material.alpha_cutoff {
        discard;
    }

    // The ORM map: occlusion, roughness, metallic in R, G, B
    let orm = textureSample(metallic_roughness_texture, metallic_roughness_sampler, surface_uv);
    let occlusion = textureSample(occlusion_texture, occlusion_sampler, surface_uv).r;
    let tangent_normal = (textureSample(normal_texture, normal_sampler, surface_uv).xyz * 2.0 - 1.0) *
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
    let emissive = textureSample(emissive_texture, emissive_sampler, input.uv0).rgb *
        material.emissive_factor;
    let color = default_lit(surface, view, input.world_position) + emissive;
    return vec4<f32>(color, base_color.a);
}
