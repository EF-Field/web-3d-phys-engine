// The vertex stage of every wuwa main-pass shader (glTF vertex layout): morph targets, then
// linear-blend skinning, then the draw's transform. COLOR_0 carries the cook's raw vertex color
// (a data channel: skin band in R, outline width in G), passed through untouched. Fur cards stand
// off the body (wuwa_extrude_fur; a module with no material block includes the fragment without).

@group(0) @binding(0) var<uniform> time_data: TimeUniforms;
@group(1) @binding(0) var<uniform> mvp: MVPUniforms;
@group(1) @binding(1) var<storage, read> joint_matrices: array<mat4x4<f32>>;
@group(1) @binding(2) var<storage, read> morph_targets: GLTFMorphTargets;
@group(1) @binding(3) var<storage, read> morph_weights: array<f32>;

@vertex
fn vs_main(input: GLTFVertexInput) -> GLTFVertexOutput {
    var output: GLTFVertexOutput;

    let swapped = wuwa_uv12_swapped(input.color_0);
    let uv1 = select(input.texcoord_1, input.texcoord_2, swapped);
    let uv2 = select(input.texcoord_2, input.texcoord_1, swapped);

    let morphed = gltf_morph(input.vertex_index, input.position, input.normal);
    let skin = gltf_skin_matrix(input.joints_0, input.weights_0);
    var world_position = mvp.model_matrix * skin * vec4<f32>(morphed.position, 1.0);
    let skinned_normal = (skin * vec4<f32>(morphed.normal, 0.0)).xyz;
    output.world_normal = normalize((mvp.normal_matrix * vec4<f32>(skinned_normal, 0.0)).xyz);
    world_position = vec4<f32>(
        wuwa_extrude_fur(world_position.xyz, output.world_normal, input.color_0, uv2),
        1.0,
    );
    output.world_position = world_position.xyz;
    output.position = mvp.projection_matrix * mvp.view_matrix * world_position;

    if length(input.tangent.xyz) > 0.0 {
        let skinned_tangent = (skin * vec4<f32>(input.tangent.xyz, 0.0)).xyz;
        output.world_tangent = normalize((mvp.model_matrix * vec4<f32>(skinned_tangent, 0.0)).xyz);
        // The cook's glTF bitangent cross(N, T) * w is UE's TangentY: a normal map's green reads
        // along it as authored (DirectX convention)
        output.world_bitangent = cross(output.world_normal, output.world_tangent) * input.tangent.w;
    } else {
        output.world_tangent = vec3<f32>(1.0, 0.0, 0.0);
        output.world_bitangent = vec3<f32>(0.0, 0.0, 1.0);
    }

    output.uv0 = input.texcoord_0;
    output.uv1 = uv1;
    output.uv23 = vec4<f32>(uv2, input.texcoord_3);
    output.color = input.color_0;
    output.rest_position = morphed.position;
    output.rest_normal = morphed.normal;
    output.rest_tangent = input.tangent;
    return output;
}
