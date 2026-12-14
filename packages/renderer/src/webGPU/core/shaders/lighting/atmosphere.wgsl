// The physical atmosphere (renderer/sceneEnvironment.ts `atmosphere`): a planet's air as
// Rayleigh scattering by molecules, Mie scattering by aerosols and ozone absorption, each with
// its own density profile over altitude, lit by the sun (the key light). Its look-up tables
// follow Hillaire 2020, "A Scalable and Production Ready Sky and Atmosphere Rendering
// Technique": the transmittance to the top of the atmosphere, the multiple scattering as an
// isotropic transfer, and the sky as seen from the observer (compute/atmosphere_luts.wgsl). One
// definition for every reader: the LUT kernels, the environment bake and the sky stage.
// Needs core/constants.wgsl and core/atmosphere_types.wgsl.
//
// Lengths are kilometres and coefficients per kilometre here; the CPU packs them from SI.
// The sun's irradiance is 1 outside the atmosphere: the level is only relative, the shading
// scales the baked environment to the requested ambient intensity.

fn atmosphere_medium(a: Atmosphere, altitude: f32) -> AtmosphereMedium {
    let h = max(altitude, 0.0);
    let rayleigh = a.rayleigh.rgb * exp(h * a.rayleigh.w);
    let mie_density = exp(h * a.mie.w);
    let ozone_density = max(0.0, 1.0 - abs(h - a.ozone_layer.x) / a.ozone_layer.y);
    var m: AtmosphereMedium;
    m.rayleigh = rayleigh;
    m.mie = a.mie.x * mie_density;
    m.scattering = rayleigh + vec3<f32>(m.mie);
    m.extinction = rayleigh + vec3<f32>(a.mie.y * mie_density) + a.ozone.rgb * ozone_density;
    return m;
}

fn rayleigh_phase(cos_theta: f32) -> f32 {
    return 3.0 / (16.0 * PI) * (1.0 + cos_theta * cos_theta);
}

// Cornette-Shanks: Henyey-Greenstein with Rayleigh's (1 + cos²) shape folded in
fn mie_phase(cos_theta: f32, g: f32) -> f32 {
    let g2 = g * g;
    let denom = max(1.0 + g2 - 2.0 * g * cos_theta, 1e-4);
    return 3.0 / (8.0 * PI) * ((1.0 - g2) * (1.0 + cos_theta * cos_theta)) /
        ((2.0 + g2) * denom * sqrt(denom));
}

// Henyey-Greenstein: a single forward (g > 0) or backward (g < 0) lobe, normalized over the sphere
fn henyey_greenstein(cos_theta: f32, g: f32) -> f32 {
    let g2 = g * g;
    let denom = max(1.0 + g2 - 2.0 * g * cos_theta, 1e-4);
    return (1.0 - g2) / (4.0 * PI * denom * sqrt(denom));
}

// Distance along a ray from radius r with cos zenith mu to the sphere of `radius`, the far
// intersection; negative when there is none
fn ray_to_sphere(r: f32, mu: f32, radius: f32) -> f32 {
    let discriminant = r * r * (mu * mu - 1.0) + radius * radius;
    if discriminant < 0.0 {
        return -1.0;
    }
    return -r * mu + sqrt(discriminant);
}

// Distance to the ground, the near intersection; negative when the ray misses it
fn ray_to_ground(r: f32, mu: f32, ground: f32) -> f32 {
    let discriminant = r * r * (mu * mu - 1.0) + ground * ground;
    if discriminant < 0.0 || mu > 0.0 {
        return -1.0;
    }
    return -r * mu - sqrt(discriminant);
}

// The transmittance from radius r along cos zenith mu to the top of the atmosphere, integrated
const TRANSMITTANCE_STEPS: u32 = 40u;

fn atmosphere_transmittance(a: Atmosphere, r: f32, mu: f32) -> vec3<f32> {
    let distance = max(ray_to_sphere(r, mu, a.radii.y), 0.0);
    let dt = distance / f32(TRANSMITTANCE_STEPS);
    var depth = vec3<f32>(0.0);
    for (var i = 0u; i < TRANSMITTANCE_STEPS; i++) {
        let t = (f32(i) + 0.5) * dt;
        let radius = sqrt(r * r + t * t + 2.0 * r * mu * t);
        depth += atmosphere_medium(a, radius - a.radii.x).extinction * dt;
    }
    return exp(-depth);
}

// The sun's light reaching the observer (the key light), relative to its irradiance outside
// the atmosphere, integrated without the tables: nothing once the planet stands in the way
fn atmosphere_observer_sunlight(a: Atmosphere) -> vec3<f32> {
    let mu = a.sun.y;
    if ray_to_ground(a.radii.z, mu, a.radii.x) > 0.0 {
        return vec3<f32>(0.0);
    }
    return atmosphere_transmittance(a, a.radii.z, mu);
}

// --- Transmittance LUT: (r, mu) of rays that reach the top, Bruneton's parametrization ----

fn transmittance_uv(a: Atmosphere, r: f32, mu: f32) -> vec2<f32> {
    let ground = a.radii.x;
    let top = a.radii.y;
    let horizon = sqrt(top * top - ground * ground);
    let rho = sqrt(max(r * r - ground * ground, 0.0));
    let d = max(ray_to_sphere(r, mu, top), 0.0);
    let d_min = top - r;
    let d_max = rho + horizon;
    return vec2<f32>((d - d_min) / max(d_max - d_min, 1e-6), rho / horizon);
}

fn transmittance_r_mu(a: Atmosphere, uv: vec2<f32>) -> vec2<f32> {
    let ground = a.radii.x;
    let top = a.radii.y;
    let horizon = sqrt(top * top - ground * ground);
    let rho = horizon * uv.y;
    let r = sqrt(rho * rho + ground * ground);
    let d_min = top - r;
    let d_max = rho + horizon;
    let d = d_min + uv.x * (d_max - d_min);
    var mu = 1.0;
    if d > 0.0 {
        mu = clamp((horizon * horizon - rho * rho - d * d) / (2.0 * r * d), -1.0, 1.0);
    }
    return vec2<f32>(r, mu);
}

// --- Multiple scattering LUT: (cos sun zenith, altitude) ------------------------------------

fn multiscattering_uv(a: Atmosphere, r: f32, mu_sun: f32) -> vec2<f32> {
    return vec2<f32>(
        mu_sun * 0.5 + 0.5,
        clamp((r - a.radii.x) / (a.radii.y - a.radii.x), 0.0, 1.0),
    );
}

// --- Sky-view LUT: the sky from the observer, (azimuth from the sun, zenith angle) ----------
// The horizon sits at v = 0.5, with the rows squeezed toward it on both sides, where the sky
// changes fastest; the azimuth is symmetric about the sun's vertical, so u covers 0..π, packed
// toward the sun.

fn sky_view_horizon_zenith(a: Atmosphere) -> f32 {
    return PI - asin(clamp(a.radii.x / a.radii.z, -1.0, 1.0));
}

fn sky_view_uv(a: Atmosphere, dir: vec3<f32>) -> vec2<f32> {
    let horizon = sky_view_horizon_zenith(a);
    let zenith = acos(clamp(dir.y, -1.0, 1.0));
    var v: f32;
    if zenith < horizon {
        v = 0.5 * (1.0 - sqrt(max(1.0 - zenith / horizon, 0.0)));
    } else {
        v = 0.5 + 0.5 * sqrt((zenith - horizon) / max(PI - horizon, 1e-4));
    }
    let to_sun = normalize(a.sun.xyz);
    let flat_dir = vec2<f32>(dir.x, dir.z);
    let flat_sun = vec2<f32>(to_sun.x, to_sun.z);
    var cos_azimuth = 1.0;
    if dot(flat_dir, flat_dir) > 1e-8 && dot(flat_sun, flat_sun) > 1e-8 {
        cos_azimuth = dot(normalize(flat_dir), normalize(flat_sun));
    }
    let u = sqrt(clamp(0.5 - 0.5 * cos_azimuth, 0.0, 1.0));
    return vec2<f32>(u, v);
}

// The direction through a sky-view texel, in a frame where the sun lies at azimuth 0 (+x)
fn sky_view_direction(a: Atmosphere, uv: vec2<f32>) -> vec3<f32> {
    let horizon = sky_view_horizon_zenith(a);
    var zenith: f32;
    if uv.y < 0.5 {
        let c = 1.0 - 2.0 * uv.y;
        zenith = horizon * (1.0 - c * c);
    } else {
        let c = 2.0 * uv.y - 1.0;
        zenith = horizon + c * c * (PI - horizon);
    }
    let cos_azimuth = 1.0 - 2.0 * uv.x * uv.x;
    let sin_azimuth = sqrt(max(1.0 - cos_azimuth * cos_azimuth, 0.0));
    let s = sin(zenith);
    return vec3<f32>(s * cos_azimuth, cos(zenith), s * sin_azimuth);
}

// The sun in the sky-view frame: elevation kept, azimuth 0
fn sky_view_sun(a: Atmosphere) -> vec3<f32> {
    let to_sun = normalize(a.sun.xyz);
    return vec3<f32>(sqrt(max(1.0 - to_sun.y * to_sun.y, 0.0)), to_sun.y, 0.0);
}

// The sun's disc as the observer sees it through the air along `dir`: its radiance is its
// irradiance (1) spread over the disc's solid angle, a one-pixel soft edge, nothing where the
// view ray meets the ground
fn atmosphere_sun_disc(a: Atmosphere, dir: vec3<f32>, transmittance: vec3<f32>) -> vec3<f32> {
    let cos_angle = dot(dir, normalize(a.sun.xyz));
    let edge = fwidth(cos_angle);
    let disc = smoothstep(a.sun.w - edge, a.sun.w + edge, cos_angle);
    let solid_angle = 2.0 * PI * (1.0 - a.sun.w);
    let r = a.radii.z;
    let visible = select(1.0, 0.0, ray_to_ground(r, dir.y, a.radii.x) > 0.0);
    return transmittance * (disc * visible / solid_angle);
}
