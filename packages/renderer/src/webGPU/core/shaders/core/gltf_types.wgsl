struct GLTFVertexInput {
    @location(0) position: vec3<f32>,      // POSITION
    @location(1) normal: vec3<f32>,        // NORMAL  
    @location(2) texcoord_0: vec2<f32>,    // TEXCOORD_0
    @location(3) texcoord_1: vec2<f32>,    // TEXCOORD_1 (optional)
    @location(4) color_0: vec4<f32>,       // COLOR_0 (optional)
    @location(5) joints_0: vec4<u32>,      // JOINTS_0 (optional)
    @location(6) weights_0: vec4<f32>,     // WEIGHTS_0 (optional)
    @location(7) tangent: vec4<f32>,       // TANGENT (optional)
    @location(12) texcoord_2: vec2<f32>,   // TEXCOORD_2 (optional)
    @location(13) texcoord_3: vec2<f32>,   // TEXCOORD_3 (optional)
    // Indexes the morph-target deltas (core/gltf_morphing.wgsl): the loader keeps the vertex
    // buffer in glTF accessor order
    @builtin(vertex_index) vertex_index: u32,
}


struct GLTFVertexOutput {
    // Invariant: a draw tested _ZTest Equal against a pre-draw of the same geometry from another
    // module (the HGRP depth pre-draws, passes/hgrp_depth_prepass.wgsl) needs bit-identical depth.
    @builtin(position) @invariant position: vec4<f32>,
    @location(0) world_position: vec3<f32>,
    @location(1) world_normal: vec3<f32>,
    @location(2) world_tangent: vec3<f32>,
    @location(3) world_bitangent: vec3<f32>,
    @location(4) uv0: vec2<f32>,
    @location(5) uv1: vec2<f32>,
    @location(6) color: vec4<f32>,
    // The vertex in the mesh's bind pose (object space, morphed but not skinned): what the
    // character weather's triplanar rain is projected from, so the drops stay pinned to the
    // cloth as it moves (lighting/hgrp_weather.wgsl)
    @location(7) rest_position: vec3<f32>,
    @location(8) rest_normal: vec3<f32>,
    @location(9) rest_tangent: vec4<f32>,
    // xy: UV2, zw: UV3; zero from a vertex stage that does not write them
    @location(10) uv23: vec4<f32>,
}

struct GLTFJointMatrices {
    matrices: array<mat4x4<f32>, 512>,  // at most 512 joints
}

struct GLTFPBRMaterial {
    // base color
    base_color_factor: vec4<f32>,           // default (1,1,1,1)
    
    // metallic roughness
    metallic_factor: f32,                   // default 1.0
    roughness_factor: f32,                  // default 1.0
    
    // normal map strength
    normal_scale: f32,                      // default 1.0
    
    // occlusion strength
    occlusion_strength: f32,                // default 1.0
    
    // emissive factor
    emissive_factor: vec3<f32>,            // default (0,0,0)
    
    // alpha related
    alpha_cutoff: f32,                     // MASK mode threshold, default 0.5

    // xy: scale, zw: offset of the base color map's UVs, then of the normal, metallic-roughness
    // and occlusion maps'
    base_color_tiling: vec4<f32>,
    surface_tiling: vec4<f32>,
    // x: the base color map's UV set; y: the other maps'
    uv_sets: vec4<f32>,
}

// A map's UVs in its set (0 or 1) and tiling
fn gltf_map_uv(uv0: vec2<f32>, uv1: vec2<f32>, uv_set: f32, tiling: vec4<f32>) -> vec2<f32> {
    return select(uv0, uv1, uv_set > 0.0) * tiling.xy + tiling.zw;
}
