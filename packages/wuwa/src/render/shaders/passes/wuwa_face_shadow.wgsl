// M_FaceShadowMesh (the bangs section's FS_* pass): the bangs shifted by PositionOffset, along
// the component's own axes, onto the face below them (kb wuwa design/render-pipeline/
// extra-passes.md §4). It writes only the stencil; the face is shaded again in shadow where it
// lands.

@group(0) @binding(0) var<uniform> time_data: TimeUniforms;
@group(1) @binding(0) var<uniform> mvp: MVPUniforms;
@group(1) @binding(1) var<storage, read> joint_matrices: array<mat4x4<f32>>;
@group(1) @binding(2) var<storage, read> morph_targets: GLTFMorphTargets;
@group(1) @binding(3) var<storage, read> morph_weights: array<f32>;

struct WuwaFaceShadowVertexOutput {
    @builtin(position) position: vec4<f32>,
}

// UE's component axes (x forward, y right, z up) in the glb's model frame, centimetres to metres
fn wuwa_ue_component_offset(offset: vec3<f32>) -> vec3<f32> {
    return vec3<f32>(offset.x, offset.z, offset.y) * 0.01;
}

@vertex
fn vs_main(input: GLTFVertexInput) -> WuwaFaceShadowVertexOutput {
    var output: WuwaFaceShadowVertexOutput;
    let morphed = gltf_morph(input.vertex_index, input.position, input.normal);
    let skin = gltf_skin_matrix(input.joints_0, input.weights_0);
    let scale = mix(1.0, input.color_0.r, wuwa_face_shadow.use_distance_offset);
    let offset = wuwa_ue_component_offset(wuwa_face_shadow.position_offset.xyz) * scale;
    let world_position = mvp.model_matrix *
        (skin * vec4<f32>(morphed.position, 1.0) + vec4<f32>(offset, 0.0));
    output.position = mvp.projection_matrix * mvp.view_matrix * world_position;
    return output;
}

@fragment
fn fs_main() -> @location(0) vec4<f32> {
    return vec4<f32>(0.0);
}
