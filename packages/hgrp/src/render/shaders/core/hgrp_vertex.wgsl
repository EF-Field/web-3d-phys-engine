// Shared vertex stage body for every HGRP variant shader (glTF 26-float vertex layout). Lives
// in one include so skeletal skinning lands here once instead of in four copies; the entry
// point wrapping it is core/hgrp_npr_vertex_main.wgsl for the CharacterNPR shading family
// (base-map tiling, fur extrusion) and core/hgrp_vertex_main.wgsl for the rest. The pass
// shaders with their own vertex stage (outline, eye overlay, depth prepass) must apply the
// same skin matrix — a hull or prepass depth left in bind pose tears away from the body.

struct HGRPVertexSkinned {
    base: GLTFVertexOutput,
    skin: mat4x4<f32>,
}

fn hgrp_vfx_model_matrix() -> mat4x4<f32> {
    return mvp.model_matrix;
}

fn hgrp_model_mirror_sign() -> f32 {
    let model = mat3x3<f32>(
        mvp.model_matrix[0].xyz,
        mvp.model_matrix[1].xyz,
        mvp.model_matrix[2].xyz,
    );
    return select(1.0, -1.0, determinant(model) < 0.0);
}

fn hgrp_vertex_output_skinned(input: GLTFVertexInput) -> HGRPVertexSkinned {
    var output: GLTFVertexOutput;

    let morphed = gltf_morph(input.vertex_index, input.position, input.normal);
    let skin = gltf_skin_matrix(input.joints_0, input.weights_0);
    let world_position = mvp.model_matrix * skin * vec4<f32>(morphed.position, 1.0);
    output.world_position = world_position.xyz;
    output.position = mvp.projection_matrix * mvp.view_matrix * world_position;

    // The skin matrix is applied before the normal matrix: joints are rigid enough that its
    // inverse transpose is not worth the per-vertex cost (standard LBS practice).
    let skinned_normal = (skin * vec4<f32>(morphed.normal, 0.0)).xyz;
    output.world_normal = normalize((mvp.normal_matrix * vec4<f32>(skinned_normal, 0.0)).xyz);
    if length(input.tangent.xyz) > 0.0 {
        let skinned_tangent = (skin * vec4<f32>(input.tangent.xyz, 0.0)).xyz;
        output.world_tangent =
            normalize((mvp.model_matrix * vec4<f32>(skinned_tangent, 0.0)).xyz);
        output.world_bitangent = cross(output.world_normal, output.world_tangent) * input.tangent.w;
    } else {
        output.world_tangent = vec3<f32>(1.0, 0.0, 0.0);
        output.world_bitangent = vec3<f32>(0.0, 0.0, 1.0);
    }

    output.uv0 = input.texcoord_0;
    output.uv1 = input.texcoord_1;
    output.color = input.color_0;
    output.rest_position = morphed.position;
    output.rest_normal = morphed.normal;
    output.rest_tangent = input.tangent;

    return HGRPVertexSkinned(output, skin);
}

fn hgrp_vertex_output(input: GLTFVertexInput) -> GLTFVertexOutput {
    return hgrp_vertex_output_skinned(input).base;
}
