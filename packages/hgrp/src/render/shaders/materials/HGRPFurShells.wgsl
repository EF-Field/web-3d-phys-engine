// The transparent fur shells of HGRP/CharacterNPR: the same surface (lighting/hgrp_npr_surface.wgsl)
// with its slowly varying lighting evaluated per vertex (lighting/hgrp_vertex_light.wgsl).
struct HGRPFurShellOutput {
    @builtin(position) position: vec4<f32>,
    @location(0) world_position: vec3<f32>,
    @location(1) world_normal: vec3<f32>,
    @location(2) world_tangent: vec3<f32>,
    @location(3) world_bitangent: vec3<f32>,
    @location(4) uv: vec4<f32>,
    @location(5) rest_position: vec3<f32>,
    @location(6) rest_normal: vec3<f32>,
    @location(7) col_keep: vec4<f32>,
    @location(8) shadow_tier: vec4<f32>,
    @location(9) albedo_tier: vec3<f32>,
    @location(10) spec: vec3<f32>,
    @location(11) added: vec3<f32>,
    @location(12) ambient_tint: vec3<f32>,
    @location(13) env: vec3<f32>,
}

@vertex
fn vs_main(input: GLTFVertexInput) -> HGRPFurShellOutput {
    let base = hgrp_npr_vertex(input);
    let n = hgrp_shading_normal_vertex(
        base.world_normal,
        base.world_tangent,
        base.world_bitangent,
        base.uv0,
    );
    let light = hgrp_vertex_light(base.world_position, n, base.uv0);
    return HGRPFurShellOutput(
        base.position,
        base.world_position,
        base.world_normal,
        base.world_tangent,
        base.world_bitangent,
        vec4<f32>(base.uv0, base.uv1),
        base.rest_position,
        base.rest_normal,
        light.col_keep,
        light.shadow_tier,
        light.albedo_tier,
        light.spec,
        light.added,
        light.ambient_tint,
        light.env,
    );
}

@fragment
fn fs_main(
    shell: HGRPFurShellOutput,
    @builtin(front_facing) front_facing: bool,
) -> @location(0) vec4<f32> {
    vertex_light = HGRPVertexLight(
        shell.col_keep,
        shell.shadow_tier,
        shell.albedo_tier,
        shell.spec,
        shell.added,
        shell.ambient_tint,
        shell.env,
    );
    var surface: GLTFVertexOutput;
    surface.position = shell.position;
    surface.world_position = shell.world_position;
    surface.world_normal = shell.world_normal;
    surface.world_tangent = shell.world_tangent;
    surface.world_bitangent = shell.world_bitangent;
    surface.uv0 = shell.uv.xy;
    surface.uv1 = shell.uv.zw;
    surface.rest_position = shell.rest_position;
    surface.rest_normal = shell.rest_normal;
    return hgrp_npr_surface(surface, front_facing);
}
