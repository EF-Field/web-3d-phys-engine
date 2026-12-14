// The atmosphere's look-up tables (renderer/passes/AtmosphereLUTs.ts), each a compute pass over
// its texels, in order: the transmittance, the multiple scattering (reads the transmittance) and
// the sky from the observer (reads both). Imported by the pass with lighting/atmosphere.wgsl
// prepended, otherwise standalone. One binding layout for all three kernels; each reads what it
// needs and writes its own table.

@group(0) @binding(0) var<uniform> atmosphere: Atmosphere;
@group(0) @binding(1) var lut_sampler: sampler;
@group(0) @binding(2) var transmittance_lut: texture_2d<f32>;
@group(0) @binding(3) var multiscattering_lut: texture_2d<f32>;
@group(0) @binding(4) var output: texture_storage_2d<rgba16float, write>;

const TRANSMITTANCE_STEPS: u32 = 40u;
const MULTISCATTERING_STEPS: u32 = 20u;
// Directions the multiple scattering integrates over: one per thread of its workgroup
const MULTISCATTERING_DIRECTIONS: u32 = 64u;
const SKY_VIEW_STEPS: u32 = 32u;

fn texel_uv(id: vec2<u32>) -> vec2<f32> {
    let size = vec2<f32>(textureDimensions(output));
    return (vec2<f32>(id) + 0.5) / size;
}

fn transmittance_to_top(r: f32, mu: f32) -> vec3<f32> {
    let uv = transmittance_uv(atmosphere, r, mu);
    return textureSampleLevel(transmittance_lut, lut_sampler, uv, 0.0).rgb;
}

// The sun's light reaching radius r, cos sun zenith mu_sun: the transmittance to the top, nothing
// where the planet stands in the way
fn sunlight(r: f32, mu_sun: f32) -> vec3<f32> {
    if ray_to_ground(r, mu_sun, atmosphere.radii.x) > 0.0 {
        return vec3<f32>(0.0);
    }
    return transmittance_to_top(r, mu_sun);
}

fn multiscattering(r: f32, mu_sun: f32) -> vec3<f32> {
    let uv = multiscattering_uv(atmosphere, r, mu_sun);
    return textureSampleLevel(multiscattering_lut, lut_sampler, uv, 0.0).rgb;
}

// Where a ray from radius r along cos zenith mu leaves the air: the ground or the top
fn ray_length(r: f32, mu: f32) -> vec2<f32> {
    let ground = ray_to_ground(r, mu, atmosphere.radii.x);
    if ground > 0.0 {
        return vec2<f32>(ground, 1.0);
    }
    return vec2<f32>(max(ray_to_sphere(r, mu, atmosphere.radii.y), 0.0), 0.0);
}

// --- Transmittance ----------------------------------------------------------------------------

@compute @workgroup_size(8, 8)
fn cs_transmittance(@builtin(global_invocation_id) id: vec3<u32>) {
    let size = textureDimensions(output);
    if id.x >= size.x || id.y >= size.y {
        return;
    }
    let r_mu = transmittance_r_mu(atmosphere, texel_uv(id.xy));
    let r = r_mu.x;
    let mu = r_mu.y;
    let distance = max(ray_to_sphere(r, mu, atmosphere.radii.y), 0.0);
    let dt = distance / f32(TRANSMITTANCE_STEPS);
    var depth = vec3<f32>(0.0);
    for (var i = 0u; i < TRANSMITTANCE_STEPS; i++) {
        let t = (f32(i) + 0.5) * dt;
        let radius = sqrt(r * r + t * t + 2.0 * r * mu * t);
        depth += atmosphere_medium(atmosphere, radius - atmosphere.radii.x).extinction * dt;
    }
    textureStore(output, id.xy, vec4<f32>(exp(-depth), 1.0));
}

// --- Multiple scattering ----------------------------------------------------------------------
// Per texel, the light a point receives by second order scattering from every direction, L2,
// and the fraction f of light it scatters back to itself; the infinite series of higher orders
// is then L2 / (1 - f), with isotropic phase (Hillaire 2020 §5.2).

var<workgroup> shared_l2: array<vec3<f32>, MULTISCATTERING_DIRECTIONS>;
var<workgroup> shared_f: array<vec3<f32>, MULTISCATTERING_DIRECTIONS>;

// The i-th of n directions spread evenly over the sphere (a Fibonacci spiral)
fn sphere_direction(i: u32, n: u32) -> vec3<f32> {
    let golden = 2.39996323;
    let y = 1.0 - 2.0 * (f32(i) + 0.5) / f32(n);
    let s = sqrt(max(1.0 - y * y, 0.0));
    let phi = golden * f32(i);
    return vec3<f32>(s * cos(phi), y, s * sin(phi));
}

@compute @workgroup_size(1, 1, 64)
fn cs_multiscattering(
    @builtin(workgroup_id) group: vec3<u32>,
    @builtin(local_invocation_index) lane: u32,
) {
    let size = textureDimensions(output);
    let uv = texel_uv(group.xy);
    let mu_sun = uv.x * 2.0 - 1.0;
    let r = mix(atmosphere.radii.x + 1e-3, atmosphere.radii.y - 1e-3, uv.y);
    let sun = vec3<f32>(sqrt(max(1.0 - mu_sun * mu_sun, 0.0)), mu_sun, 0.0);
    let dir = sphere_direction(lane, MULTISCATTERING_DIRECTIONS);
    let isotropic = 1.0 / (4.0 * ATMOSPHERE_PI);

    let hit = ray_length(r, dir.y);
    let dt = hit.x / f32(MULTISCATTERING_STEPS);
    var throughput = vec3<f32>(1.0);
    var l2 = vec3<f32>(0.0);
    var f = vec3<f32>(0.0);
    for (var i = 0u; i < MULTISCATTERING_STEPS; i++) {
        let t = (f32(i) + 0.5) * dt;
        let p = vec3<f32>(0.0, r, 0.0) + dir * t;
        let radius = length(p);
        let medium = atmosphere_medium(atmosphere, radius - atmosphere.radii.x);
        let step_transmittance = exp(-medium.extinction * dt);
        // ∫ over the step of the throughput, per unit of the source: (1 - e^-σΔt) / σ
        let integral = (1.0 - step_transmittance) / max(medium.extinction, vec3<f32>(1e-8));
        let lit = sunlight(radius, dot(p, sun) / radius);
        l2 += throughput * integral * medium.scattering * lit * isotropic;
        f += throughput * integral * medium.scattering;
        throughput *= step_transmittance;
    }
    if hit.y > 0.5 {
        let p = vec3<f32>(0.0, r, 0.0) + dir * hit.x;
        let up = normalize(p);
        let mu_ground = dot(up, sun);
        l2 += throughput * sunlight(atmosphere.radii.x + 1e-4, mu_ground) * max(mu_ground, 0.0) *
            atmosphere.ground_albedo.rgb / ATMOSPHERE_PI;
    }
    // Every direction carries 1 / n of the sphere, and f's isotropic phase is that sphere's
    shared_l2[lane] = l2 / f32(MULTISCATTERING_DIRECTIONS);
    shared_f[lane] = f / f32(MULTISCATTERING_DIRECTIONS);
    workgroupBarrier();
    for (var stride = MULTISCATTERING_DIRECTIONS / 2u; stride > 0u; stride /= 2u) {
        if lane < stride {
            shared_l2[lane] += shared_l2[lane + stride];
            shared_f[lane] += shared_f[lane + stride];
        }
        workgroupBarrier();
    }
    if lane == 0u && group.x < size.x && group.y < size.y {
        let series = shared_l2[0] / max(vec3<f32>(1.0) - shared_f[0], vec3<f32>(1e-4));
        textureStore(output, group.xy, vec4<f32>(series, 1.0));
    }
}

// --- Sky view ---------------------------------------------------------------------------------
// The radiance reaching the observer along each sky-view direction: single scattering of the
// sun with both phase functions, the multiple scattering's isotropic transfer, and where the ray
// meets the ground, the ground's diffuse reflection of the sun.

@compute @workgroup_size(8, 8)
fn cs_sky_view(@builtin(global_invocation_id) id: vec3<u32>) {
    let size = textureDimensions(output);
    if id.x >= size.x || id.y >= size.y {
        return;
    }
    let dir = sky_view_direction(atmosphere, texel_uv(id.xy));
    let sun = sky_view_sun(atmosphere);
    let r = atmosphere.radii.z;
    let cos_theta = dot(dir, sun);
    let phase_r = rayleigh_phase(cos_theta);
    let phase_m = mie_phase(cos_theta, atmosphere.radii.w);

    let hit = ray_length(r, dir.y);
    var radiance = vec3<f32>(0.0);
    var throughput = vec3<f32>(1.0);
    var t0 = 0.0;
    for (var i = 0u; i < SKY_VIEW_STEPS; i++) {
        // Steps grow quadratically: the air is densest, and changes fastest, near the observer
        let t1 = hit.x * pow((f32(i) + 1.0) / f32(SKY_VIEW_STEPS), 2.0);
        let dt = t1 - t0;
        let t = 0.5 * (t0 + t1);
        t0 = t1;
        let p = vec3<f32>(0.0, r, 0.0) + dir * t;
        let radius = length(p);
        let mu_sun = dot(p, sun) / radius;
        let medium = atmosphere_medium(atmosphere, radius - atmosphere.radii.x);
        let step_transmittance = exp(-medium.extinction * dt);
        let integral = (1.0 - step_transmittance) / max(medium.extinction, vec3<f32>(1e-8));
        let single = (medium.rayleigh * phase_r + vec3<f32>(medium.mie * phase_m)) *
            sunlight(radius, mu_sun);
        let multiple = medium.scattering * multiscattering(radius, mu_sun);
        radiance += throughput * integral * (single + multiple);
        throughput *= step_transmittance;
    }
    if hit.y > 0.5 {
        let p = vec3<f32>(0.0, r, 0.0) + dir * hit.x;
        let mu_ground = dot(normalize(p), sun);
        radiance += throughput * sunlight(atmosphere.radii.x + 1e-4, mu_ground) *
            max(mu_ground, 0.0) * atmosphere.ground_albedo.rgb / ATMOSPHERE_PI;
    }
    textureStore(output, id.xy, vec4<f32>(radiance, 1.0));
}
