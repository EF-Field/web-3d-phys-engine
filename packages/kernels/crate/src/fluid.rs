//! Bodies moved through a fluid by its drag (`packages/physics` `fluid/drag.ts`).

use crate::column::{In, Out};
use wide::{f32x4, CmpGt};

/// `fluid_fly`: `flyThroughAir` for each row — its position and velocity moved on by `dt` under
/// `gravity` (down) and the drag of the fluid moving at `flow` past it, drag rate `rate`.
#[repr(C)]
pub struct FlyParams {
    gravity: f32,
    dt: f32,
    flow: [In; 3],
    rate: In,
    position: [Out; 3],
    velocity: [Out; 3],
}

#[no_mangle]
pub extern "C" fn fluid_fly_words() -> u32 {
    (core::mem::size_of::<FlyParams>() / 4) as u32
}

/// # Safety
/// `params` must point at a filled block whose planes hold the rows `from .. to`.
#[no_mangle]
pub unsafe extern "C" fn fluid_fly(params: *const FlyParams, from: u32, to: u32) {
    let p = &*params;
    let dt = f32x4::splat(p.dt);
    let fall = f32x4::splat(0.5 * p.gravity * p.dt);
    let one = f32x4::ONE;
    let mut row = from as usize;
    while row < to as usize {
        let (fx, fy, fz) = (
            p.flow[0].quad(row),
            p.flow[1].quad(row),
            p.flow[2].quad(row),
        );
        // Gravity in two halves about the drag, as the reference takes it
        let (rx, ry, rz) = (
            p.velocity[0].quad(row) - fx,
            p.velocity[1].quad(row) - fall - fy,
            p.velocity[2].quad(row) - fz,
        );
        let pace = p.rate.quad(row) * (rx * rx + ry * ry + rz * rz).sqrt();
        let kept = one / (one + pace * dt);
        // Seconds of the relative motion at its starting speed the step's distance is worth
        let carried = pace.cmp_gt(f32x4::ZERO).blend(-kept.ln() / pace, dt);
        p.position[0].set_quad(row, p.position[0].quad(row) + fx * dt + rx * carried);
        p.position[1].set_quad(row, p.position[1].quad(row) + fy * dt + ry * carried);
        p.position[2].set_quad(row, p.position[2].quad(row) + fz * dt + rz * carried);
        p.velocity[0].set_quad(row, fx + rx * kept);
        p.velocity[1].set_quad(row, fy + ry * kept - fall);
        p.velocity[2].set_quad(row, fz + rz * kept);
        row += crate::QUAD;
    }
}
