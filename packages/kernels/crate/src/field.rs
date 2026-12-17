//! Force fields laid in space (`packages/physics` `field/`, the regions of `volume/`).

use crate::column::{In, Out};
use wide::{f32x4, CmpGe, CmpGt, CmpLe, CmpLt};

/// The region's shape: what `a`, `b` and `radius` of the params are.
const SPHERE: i32 = 0;
const CYLINDER: i32 = 1;
const CAPSULE: i32 = 2;

/// The law: what `at`, `strength` and `core` of the params are.
const UNIFORM: i32 = 0;
const INVERSE_SQUARE: i32 = 2;

/// `field_source`: one source of a field (`Physics.Field.Source`) added to each row it reaches —
/// its acceleration at the row's `point` to `gained`, its `damping` to `rate`; a row outside its
/// region keeps what it had. `low` and `high` are the region's bounds. The region is a sphere
/// (`a` its center), an upright cylinder (`a` its base, `b[1]` its height), a capsule (from `a`
/// to `b`) or a box (`a` its center, `b` half its size); the law uniform (`at` the acceleration)
/// or radial from `at` (constant beyond its core, or falling off as the inverse square).
#[repr(C)]
pub struct SourceParams {
    low: [f32; 3],
    high: [f32; 3],
    shape: i32,
    a: [f32; 3],
    b: [f32; 3],
    radius: f32,
    law: i32,
    at: [f32; 3],
    strength: f32,
    core: f32,
    damping: f32,
    point: [In; 3],
    gained: [Out; 3],
    rate: Out,
}

#[no_mangle]
pub extern "C" fn field_source_words() -> u32 {
    (core::mem::size_of::<SourceParams>() / 4) as u32
}

#[inline(always)]
fn splat3(v: [f32; 3]) -> [f32x4; 3] {
    [f32x4::splat(v[0]), f32x4::splat(v[1]), f32x4::splat(v[2])]
}

/// # Safety
/// `params` must point at a filled block whose planes hold the rows `from .. to`.
#[no_mangle]
pub unsafe extern "C" fn field_source(params: *const SourceParams, from: u32, to: u32) {
    let p = &*params;
    let (low, high) = (splat3(p.low), splat3(p.high));
    let (a, b, at) = (splat3(p.a), splat3(p.b), splat3(p.at));
    let within = f32x4::splat(p.radius * p.radius);
    let (strength, core) = (f32x4::splat(p.strength), f32x4::splat(p.core));
    let damping = f32x4::splat(p.damping);
    let zero = f32x4::ZERO;
    // A capsule's axis, and one over its length squared (none for a point)
    let ab = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
    let length = (p.b[0] - p.a[0]).powi(2) + (p.b[1] - p.a[1]).powi(2) + (p.b[2] - p.a[2]).powi(2);
    let per = f32x4::splat(if length > 0.0 { 1.0 / length } else { 0.0 });
    let mut row = from as usize;
    while row < to as usize {
        let x = p.point[0].quad(row);
        let y = p.point[1].quad(row);
        let z = p.point[2].quad(row);
        let boxed = x.cmp_ge(low[0])
            & x.cmp_le(high[0])
            & y.cmp_ge(low[1])
            & y.cmp_le(high[1])
            & z.cmp_ge(low[2])
            & z.cmp_le(high[2]);
        let (dx, dy, dz) = (x - a[0], y - a[1], z - a[2]);
        let inside = boxed
            & match p.shape {
                SPHERE => (dx * dx + dy * dy + dz * dz).cmp_le(within),
                CYLINDER => dy.cmp_ge(zero) & dy.cmp_le(b[1]) & (dx * dx + dz * dz).cmp_le(within),
                CAPSULE => {
                    let t = ((dx * ab[0] + dy * ab[1] + dz * ab[2]) * per)
                        .max(zero)
                        .min(f32x4::ONE);
                    let (ox, oy, oz) = (dx - t * ab[0], dy - t * ab[1], dz - t * ab[2]);
                    (ox * ox + oy * oy + oz * oz).cmp_le(within)
                }
                _ => dx.abs().cmp_le(b[0]) & dy.abs().cmp_le(b[1]) & dz.abs().cmp_le(b[2]),
            };
        let (gx, gy, gz) = if p.law == UNIFORM {
            (at[0], at[1], at[2])
        } else {
            let (rx, ry, rz) = (x - at[0], y - at[1], z - at[2]);
            let distance = (rx * rx + ry * ry + rz * rz).sqrt();
            // Within the core it grows with the distance; at the source itself it is nothing
            let beyond = if p.law == INVERSE_SQUARE {
                strength * core * core / (distance * distance * distance)
            } else {
                strength / distance
            };
            let scale = distance
                .cmp_lt(core)
                .blend(strength / core, distance.cmp_gt(zero).blend(beyond, zero));
            (rx * scale, ry * scale, rz * scale)
        };
        p.gained[0].set_quad(row, p.gained[0].quad(row) + inside.blend(gx, zero));
        p.gained[1].set_quad(row, p.gained[1].quad(row) + inside.blend(gy, zero));
        p.gained[2].set_quad(row, p.gained[2].quad(row) + inside.blend(gz, zero));
        p.rate
            .set_quad(row, p.rate.quad(row) + inside.blend(damping, zero));
        row += crate::QUAD;
    }
}
