// Noise that tiles: every function takes a period in lattice cells and wraps the lattice by it,
// so a texture filled over one period repeats without a seam. Values are deterministic per
// (cell, seed).

// pcg3d (Jarzynski & Olano 2020, "Hash Functions for GPU Rendering")
fn hash_pcg3d(seed: vec3<u32>) -> vec3<u32> {
    var v = seed * 1664525u + 1013904223u;
    v.x += v.y * v.z;
    v.y += v.z * v.x;
    v.z += v.x * v.y;
    v ^= v >> vec3<u32>(16u);
    v.x += v.y * v.z;
    v.y += v.z * v.x;
    v.z += v.x * v.y;
    return v;
}

// Three values in [0, 1) for a lattice cell wrapped by the period
fn tileable_hash3(cell: vec3<i32>, period: i32, seed: u32) -> vec3<f32> {
    let wrapped = vec3<u32>((cell % period + period) % period);
    return vec3<f32>(hash_pcg3d(wrapped + vec3<u32>(seed, seed * 7u, seed * 13u))) / 4294967296.0;
}

fn quintic(t: vec3<f32>) -> vec3<f32> {
    return t * t * t * (t * (t * 6.0 - 15.0) + 10.0);
}

// Gradient noise at p (lattice units), in about [-1, 1]
fn tileable_perlin3(p: vec3<f32>, period: i32, seed: u32) -> f32 {
    let cell = vec3<i32>(floor(p));
    let f = fract(p);
    let u = quintic(f);
    var corners: array<f32, 8>;
    for (var i = 0; i < 8; i++) {
        let offset = vec3<i32>(i & 1, (i >> 1) & 1, (i >> 2) & 1);
        let gradient = normalize(tileable_hash3(cell + offset, period, seed) * 2.0 - 1.0 + 1e-6);
        corners[i] = dot(gradient, f - vec3<f32>(offset));
    }
    let x0 = mix(mix(corners[0], corners[1], u.x), mix(corners[2], corners[3], u.x), u.y);
    let x1 = mix(mix(corners[4], corners[5], u.x), mix(corners[6], corners[7], u.x), u.y);
    return mix(x0, x1, u.z) * 1.15;
}

// One minus the distance to the nearest feature point, one point per cell: 1 at a point, about
// 0 between them (cellular noise, Worley 1996)
fn tileable_worley3(p: vec3<f32>, period: i32, seed: u32) -> f32 {
    let cell = vec3<i32>(floor(p));
    let f = fract(p);
    var nearest = 1.0;
    for (var z = -1; z <= 1; z++) {
        for (var y = -1; y <= 1; y++) {
            for (var x = -1; x <= 1; x++) {
                let offset = vec3<i32>(x, y, z);
                let point = vec3<f32>(offset) + tileable_hash3(cell + offset, period, seed);
                nearest = min(nearest, dot(point - f, point - f));
            }
        }
    }
    return 1.0 - sqrt(nearest);
}

// Gradient noise summed over octaves, each twice the frequency and half the weight, mapped to
// about [0, 1]; uv in [0, 1) over one tile of `period` cells
fn tileable_perlin_fbm(uv: vec3<f32>, period: i32, octaves: i32, seed: u32) -> f32 {
    var sum = 0.0;
    var weight = 0.5;
    var frequency = period;
    for (var i = 0; i < octaves; i++) {
        sum += weight * tileable_perlin3(uv * f32(frequency), frequency, seed + u32(i));
        weight *= 0.5;
        frequency *= 2;
    }
    return clamp(sum * 0.5 + 0.5, 0.0, 1.0);
}

// Cellular noise over three octaves (weights 0.625, 0.25, 0.125); uv in [0, 1) over one tile
fn tileable_worley_fbm(uv: vec3<f32>, period: i32, seed: u32) -> f32 {
    return tileable_worley3(uv * f32(period), period, seed) * 0.625 +
        tileable_worley3(uv * f32(period * 2), period * 2, seed + 1u) * 0.25 +
        tileable_worley3(uv * f32(period * 4), period * 4, seed + 2u) * 0.125;
}
