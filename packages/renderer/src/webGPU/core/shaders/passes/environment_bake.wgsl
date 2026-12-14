// Environment bake (renderer/passes/EnvironmentBakePass.ts): turns the scene's environment
// source — an equirectangular HDR image or the physical atmosphere's sky — into the two things the HGRP
// shading reads in place of the authored `_CharMaxCubemap` and irradiance-volume probe
// (hgrp-shading-model §1.4 / §1.10):
//
//   1. a source cubemap with a full mip chain (fs_equirect / fs_procedural, then fs_downsample);
//   2. the IBL cubemap, GGX-prefiltered per mip at the roughness the shading's mip formula
//      `1.2 log2(r) + 5` maps to that mip (fs_prefilter);
//   3. the L1 spherical harmonics of the source in Unity's `SHAr/SHAg/SHAb` form, so that
//      dot(SHA_c, float4(N, 1)) is the radiance a white Lambertian surface facing N reflects,
//      plus the peak the shading normalizes the environment's level with (cs_sh).
//
// Imported by the pass with lighting/atmosphere.wgsl prepended, otherwise standalone (same
// rule as tonemap.wgsl). Every face/mip draw is
// a fullscreen triangle; the instance index carries face + 6 x mip, so no per-draw uniform is
// written (queue writes all land before the submit, which would make one buffer last-write-wins).

const PI: f32 = 3.14159265;

struct BakeVertexOutput {
    @builtin(position) position: vec4<f32>,
    @location(0) uv: vec2<f32>,
    @location(1) @interpolate(flat) face: u32,
    @location(2) @interpolate(flat) mip: u32,
}

@vertex
fn vs_face(@builtin(vertex_index) vertex: u32, @builtin(instance_index) instance: u32) -> BakeVertexOutput {
    let corner = vec2<f32>(f32((vertex << 1u) & 2u), f32(vertex & 2u));
    var out: BakeVertexOutput;
    out.position = vec4<f32>(corner * 2.0 - 1.0, 0.0, 1.0);
    // Texture rows run top to bottom: uv (0, 0) is the face's top-left texel
    out.uv = vec2<f32>(corner.x, 1.0 - corner.y);
    out.face = instance % 6u;
    out.mip = instance / 6u;
    return out;
}

// The direction through a face texel, in the WebGPU (D3D) cube face convention:
// +X, -X, +Y, -Y, +Z, -Z, with u left to right and v top to bottom on each face.
fn face_direction(face: u32, uv: vec2<f32>) -> vec3<f32> {
    let u = uv.x * 2.0 - 1.0;
    let v = uv.y * 2.0 - 1.0;
    var d: vec3<f32>;
    switch face {
        case 0u: { d = vec3<f32>(1.0, -v, -u); }
        case 1u: { d = vec3<f32>(-1.0, -v, u); }
        case 2u: { d = vec3<f32>(u, 1.0, v); }
        case 3u: { d = vec3<f32>(u, -1.0, -v); }
        case 4u: { d = vec3<f32>(u, -v, 1.0); }
        default: { d = vec3<f32>(-u, -v, -1.0); }
    }
    return normalize(d);
}

// --- 1. Source cubemap ----------------------------------------------------------------------

// rgba32float is not filterable without an optional feature, so the bilinear filter is done
// by hand from four loads: u wraps around the horizon, v clamps at the poles.
@group(0) @binding(0) var equirect: texture_2d<f32>;

fn sample_equirect(dir: vec3<f32>) -> vec3<f32> {
    let size = vec2<f32>(textureDimensions(equirect));
    let uv = vec2<f32>(atan2(dir.z, dir.x) / (2.0 * PI) + 0.5, acos(clamp(dir.y, -1.0, 1.0)) / PI);
    let p = uv * size - 0.5;
    let base = floor(p);
    let f = p - base;
    let w = i32(size.x);
    let h = i32(size.y);
    let x0 = (i32(base.x) % w + w) % w;
    let x1 = (x0 + 1) % w;
    let y0 = clamp(i32(base.y), 0, h - 1);
    let y1 = clamp(i32(base.y) + 1, 0, h - 1);
    let top = mix(
        textureLoad(equirect, vec2<i32>(x0, y0), 0).rgb,
        textureLoad(equirect, vec2<i32>(x1, y0), 0).rgb,
        f.x,
    );
    let bottom = mix(
        textureLoad(equirect, vec2<i32>(x0, y1), 0).rgb,
        textureLoad(equirect, vec2<i32>(x1, y1), 0).rgb,
        f.x,
    );
    return mix(top, bottom, f.y);
}

@fragment
fn fs_equirect(in: BakeVertexOutput) -> @location(0) vec4<f32> {
    return vec4<f32>(sample_equirect(face_direction(in.face, in.uv)), 1.0);
}

// The atmosphere (lighting/atmosphere.wgsl, prepended by the pass) as its sky-view table holds
// it, without the sun's disc
@group(0) @binding(1) var<uniform> atmosphere: Atmosphere;
@group(0) @binding(2) var sky_view_lut: texture_2d<f32>;
@group(0) @binding(3) var lut_sampler: sampler;

@fragment
fn fs_procedural(in: BakeVertexOutput) -> @location(0) vec4<f32> {
    let uv = sky_view_uv(atmosphere, face_direction(in.face, in.uv));
    return vec4<f32>(textureSampleLevel(sky_view_lut, lut_sampler, uv, 0.0).rgb, 1.0);
}

// --- Mip chain of the source ------------------------------------------------------------------

@group(0) @binding(0) var source_cube: texture_cube<f32>;
@group(0) @binding(1) var linear_sampler: sampler;

// Bound with the previous level only, so the bilinear tap at the texel's center averages the
// 2x2 texels beneath it
@fragment
fn fs_downsample(in: BakeVertexOutput) -> @location(0) vec4<f32> {
    return textureSampleLevel(source_cube, linear_sampler, face_direction(in.face, in.uv), 0.0);
}

// --- 2. GGX prefilter ----------------------------------------------------------------------------

const PREFILTER_SAMPLES: u32 = 128u;

fn hammersley(i: u32, n: u32) -> vec2<f32> {
    var bits = i;
    bits = (bits << 16u) | (bits >> 16u);
    bits = ((bits & 0x55555555u) << 1u) | ((bits & 0xAAAAAAAAu) >> 1u);
    bits = ((bits & 0x33333333u) << 2u) | ((bits & 0xCCCCCCCCu) >> 2u);
    bits = ((bits & 0x0F0F0F0Fu) << 4u) | ((bits & 0xF0F0F0F0u) >> 4u);
    bits = ((bits & 0x00FF00FFu) << 8u) | ((bits & 0xFF00FF00u) >> 8u);
    return vec2<f32>(f32(i) / f32(n), f32(bits) * 2.3283064365386963e-10);
}

// The roughness a mip of the IBL cubemap holds: the inverse of the shading's
// mip = 1.2 log2(r) + 5 (hgrp-shading-model §1.10), so r = 1 lands on mip 5
fn mip_roughness(mip: u32) -> f32 {
    return min(1.0, exp2((f32(mip) - 5.0) / 1.2));
}

// Split-sum prefilter with N = V = R (Karis 2013), alpha = r^2 like the shading's GGX. Each
// sample reads the source at the mip whose texel covers the sample's solid angle, which keeps
// the narrow source from aliasing into fireflies at low sample counts.
@fragment
fn fs_prefilter(in: BakeVertexOutput) -> @location(0) vec4<f32> {
    let n = face_direction(in.face, in.uv);
    let r = mip_roughness(in.mip);
    let a = r * r;
    let a2 = a * a;
    let up = select(vec3<f32>(1.0, 0.0, 0.0), vec3<f32>(0.0, 1.0, 0.0), abs(n.y) < 0.999);
    let tx = normalize(cross(up, n));
    let ty = cross(n, tx);
    let source_size = f32(textureDimensions(source_cube).x);
    let texel_solid_angle = 4.0 * PI / (6.0 * source_size * source_size);
    let max_level = f32(textureNumLevels(source_cube) - 1u);

    var color = vec3<f32>(0.0);
    var weight = 0.0;
    for (var i = 0u; i < PREFILTER_SAMPLES; i++) {
        let xi = hammersley(i, PREFILTER_SAMPLES);
        let phi = 2.0 * PI * xi.x;
        let cos_theta = sqrt((1.0 - xi.y) / (1.0 + (a2 - 1.0) * xi.y));
        let sin_theta = sqrt(1.0 - cos_theta * cos_theta);
        let h = tx * (sin_theta * cos(phi)) + ty * (sin_theta * sin(phi)) + n * cos_theta;
        let l = 2.0 * dot(n, h) * h - n;
        let nl = dot(n, l);
        if nl > 0.0 {
            let nh = max(dot(n, h), 0.0);
            let d_denom = nh * nh * (a2 - 1.0) + 1.0;
            let d = a2 / (PI * d_denom * d_denom);
            // pdf of l = D (n.h) / (4 v.h), and v.h = n.h with N = V
            let pdf = max(d * 0.25, 1e-6);
            let sample_solid_angle = 1.0 / (f32(PREFILTER_SAMPLES) * pdf);
            let level = clamp(0.5 * log2(sample_solid_angle / texel_solid_angle) + 1.0, 0.0, max_level);
            color += textureSampleLevel(source_cube, linear_sampler, l, level).rgb * nl;
            weight += nl;
        }
    }
    return vec4<f32>(color / max(weight, 1e-4), 1.0);
}

// --- 3. L1 spherical harmonics ---------------------------------------------------------------

// One level of the source (a few thousand texels) is plenty for L1: a single workgroup sums it.
@group(0) @binding(0) var sh_source: texture_2d_array<f32>;
@group(0) @binding(1) var<storage, read_write> sh_out: array<vec4<f32>, 4>;

const SH_THREADS: u32 = 64u;
// Per thread: L00 and the three L1 coefficients for r, g, b
var<workgroup> partial: array<array<vec4<f32>, 3>, SH_THREADS>;

@compute @workgroup_size(64)
fn cs_sh(@builtin(local_invocation_index) thread: u32) {
    let size = textureDimensions(sh_source).x;
    let texels = size * size * 6u;
    var acc = array<vec4<f32>, 3>(vec4<f32>(0.0), vec4<f32>(0.0), vec4<f32>(0.0));
    for (var t = thread; t < texels; t += SH_THREADS) {
        let face = t / (size * size);
        let xy = vec2<u32>(t % size, (t / size) % size);
        let uv = (vec2<f32>(xy) + 0.5) / f32(size);
        let st = uv * 2.0 - 1.0;
        // Solid angle of the texel: (2 / size)^2 / (1 + s^2 + t^2)^(3/2)
        let solid_angle = (4.0 / f32(size * size)) / pow(1.0 + dot(st, st), 1.5);
        let dir = face_direction(face, uv);
        let radiance = textureLoad(sh_source, xy, face, 0).rgb * solid_angle;
        // Basis Y00 = 0.282095, Y1 = 0.488603 x (x, y, z); kept as (x, y, z, dc) per channel
        let basis = vec4<f32>(0.488603 * dir, 0.282095);
        acc[0] += basis * radiance.r;
        acc[1] += basis * radiance.g;
        acc[2] += basis * radiance.b;
    }
    partial[thread] = acc;
    workgroupBarrier();
    if thread != 0u {
        return;
    }
    var sum = array<vec4<f32>, 3>(vec4<f32>(0.0), vec4<f32>(0.0), vec4<f32>(0.0));
    for (var i = 0u; i < SH_THREADS; i++) {
        sum[0] += partial[i][0];
        sum[1] += partial[i][1];
        sum[2] += partial[i][2];
    }
    // Cosine-lobe convolution divided by pi (a white Lambertian's reflected radiance):
    // band 0 x pi / pi, band 1 x (2 pi / 3) / pi — then each basis function's constant folds in,
    // giving Unity's SHA layout where dot(SHA, float4(N, 1)) evaluates the irradiance / pi.
    var sha = array<vec4<f32>, 3>();
    for (var c = 0u; c < 3u; c++) {
        sha[c] = vec4<f32>(sum[c].xyz * (2.0 / 3.0) * 0.488603, sum[c].w * 0.282095);
    }
    // The peak the shading's probe path takes as the ambient intensity (hgrp-shading-model §1.4):
    // the irradiance along the luma-weighted dominant direction, folded to the upper hemisphere
    let luma_dir = sha[0].xyz * 0.2126 + sha[1].xyz * 0.7152 + sha[2].xyz * 0.0722;
    var dom = luma_dir * inverseSqrt(max(dot(luma_dir, luma_dir), 1e-30));
    dom.y = abs(dom.y);
    let d4 = vec4<f32>(dom, 1.0);
    let peak = max(max(dot(sha[0], d4), dot(sha[1], d4)), max(dot(sha[2], d4), 0.0));
    sh_out[0] = sha[0];
    sh_out[1] = sha[1];
    sh_out[2] = sha[2];
    sh_out[3] = vec4<f32>(peak, 0.0, 0.0, 0.0);
}
