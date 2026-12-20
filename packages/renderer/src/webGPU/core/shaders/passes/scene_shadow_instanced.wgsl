// Scene shadow casters drawn from instance batches: the batch's glTF primitive per instance
// record (frame/types.ts MESH_INSTANCE), depth-only from the key light. Alpha-tested materials
// cut their texels out of the occluder. Imported by SceneShadowPass.ts after
// core/gltf_types.wgsl (GLTFVertexInput, GLTFPBRMaterial).

struct InstanceInput {
    @location(8) row0: vec4<f32>,
    @location(9) row1: vec4<f32>,
    @location(10) row2: vec4<f32>,
}

struct ShadowCamera {
    light_view_proj: mat4x4<f32>,
}

@group(0) @binding(0) var<uniform> shadow_camera: ShadowCamera;

// The batch's material group as the forward pass binds it (MaterialBinder): only the base color
// and the alpha cutoff are read
@group(1) @binding(0) var<uniform> material: GLTFPBRMaterial;
@group(1) @binding(1) var base_color_texture: texture_2d<f32>;
@group(1) @binding(2) var base_color_sampler: sampler;

struct CasterOutput {
    @builtin(position) position: vec4<f32>,
    @location(0) uv0: vec2<f32>,
    @location(1) uv1: vec2<f32>,
}

@vertex
fn vs_main(input: GLTFVertexInput, instance: InstanceInput) -> CasterOutput {
    let local = vec4<f32>(input.position, 1.0);
    let world = vec3<f32>(dot(instance.row0, local), dot(instance.row1, local), dot(instance.row2, local));
    var output: CasterOutput;
    output.position = shadow_camera.light_view_proj * vec4<f32>(world, 1.0);
    output.uv0 = input.texcoord_0;
    output.uv1 = input.texcoord_1;
    return output;
}

@fragment
fn fs_cutout(input: CasterOutput) {
    let uv = gltf_map_uv(input.uv0, input.uv1, material.uv_sets.x, material.base_color_tiling);
    let alpha = textureSample(base_color_texture, base_color_sampler, uv).a *
        material.base_color_factor.a;
    if alpha < material.alpha_cutoff {
        discard;
    }
}
