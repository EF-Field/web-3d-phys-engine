// Needs core/gltf_morphing.wgsl. Layout: MVPUniformManager's mvpBindGroupLayout, bound as group 1.
// The per-draw joint palette and morph targets beside the MVP (core/gltf_skinning.wgsl,
// core/gltf_morphing.wgsl): a skinned mesh's vertices are in its bind space, which only the
// palette places in the model

@group(1) @binding(1) var<storage, read> joint_matrices: array<mat4x4<f32>>;
@group(1) @binding(2) var<storage, read> morph_targets: GLTFMorphTargets;
@group(1) @binding(3) var<storage, read> morph_weights: array<f32>;
