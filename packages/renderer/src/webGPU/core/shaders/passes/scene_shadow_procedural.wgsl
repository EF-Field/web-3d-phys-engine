// Scene shadow casters drawn from procedural instance batches (materials/ProceduralInstanced.wgsl
// without precipitation): the permutation's shape bends the grid as the forward pass does and cuts its
// outline out of the occluder, depth-only from the key light.

struct InstanceInput {
    @location(8) row0: vec4<f32>,
    @location(9) row1: vec4<f32>,
    @location(10) row2: vec4<f32>,
    @location(11) params: vec4<f32>,
}

struct ShadowCamera {
    light_view_proj: mat4x4<f32>,
}

@group(0) @binding(0) var<uniform> shadow_camera: ShadowCamera;
@group(1) @binding(0) var<uniform> material: ProceduralMaterial;

struct CasterOutput {
    @builtin(position) position: vec4<f32>,
    @location(0) uv: vec2<f32>,
    @location(1) @interpolate(flat) seed: u32,
}

@vertex
fn vs_main(input: GLTFVertexInput, instance: InstanceInput) -> CasterOutput {
    let seed = u32(max(instance.params.x, 0.0));
    let local = vec4<f32>(shape_bend(input.position, input.texcoord_0, seed), 1.0);
    let world = vec3<f32>(dot(instance.row0, local), dot(instance.row1, local), dot(instance.row2, local));
    var output: CasterOutput;
    output.position = shadow_camera.light_view_proj * vec4<f32>(world, 1.0);
    output.uv = input.texcoord_0;
    output.seed = seed;
    return output;
}

@fragment
fn fs_cutout(input: CasterOutput) {
    if shape_sample(input.uv, input.seed).distance > 0.0 {
        discard;
    }
}
