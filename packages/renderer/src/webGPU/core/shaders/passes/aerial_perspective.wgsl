// Aerial perspective over the opaque scene (renderer/passes/AerialPerspectiveStage.ts): a
// fullscreen draw that passes the depth test only where the opaque walks drew, so the sky keeps
// its own atmosphere. Each pixel takes the froxel at its distance:
// L = L_surface · T + S, blended as one minus the mean transmittance, in the sky's level
// (env_scale) so the haze and the sky behind it meet.

@vertex
fn vs_main(@builtin(vertex_index) index: u32) -> FullscreenVertex {
    return fullscreen_vertex(index, FAR_DEPTH);
}

@fragment
fn fs_main(input: FullscreenVertex) -> @location(0) vec4<f32> {
    let depth = textureLoad(scene_depth, vec2<i32>(input.position.xy), 0);
    let surface = aerial.inv_view_proj * vec4<f32>(input.ndc, depth, 1.0);
    let km = length(surface.xyz / surface.w - aerial.camera.xyz) / aerial.camera.w;
    let slices = f32(textureDimensions(aerial_volume).z);
    // The inverse of the slices' quadratic spacing; slice i holds the sums to its far end
    let w = sqrt(clamp(km / aerial.params.x, 0.0, 1.0)) - 0.5 / slices;
    let sample = textureSampleLevel(aerial_volume, aerial_sampler, vec3<f32>(ndc_to_uv(input.ndc), w), 0.0);
    return vec4<f32>(sample.rgb * env_scale(), 1.0 - sample.a);
}
