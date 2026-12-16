//! Turns of bodies spinning freely, as rotations to compose (`packages/physics` `relax.ts`).

use crate::column::{In, Out};
use wide::f32x4;

/// `spin_turn`: for each row, a spin of `rate` radians a second dying away with the time
/// constant `decay`, `age` seconds on: it has turned the body by rate·decay·approach(age, decay),
/// and the cosine and sine of half that angle (a quaternion's) go into `cos` and `sin`.
#[repr(C)]
pub struct TurnParams {
    decay: f32,
    age: In,
    rate: In,
    cos: Out,
    sin: Out,
}

#[no_mangle]
pub extern "C" fn spin_turn_words() -> u32 {
    (core::mem::size_of::<TurnParams>() / 4) as u32
}

/// # Safety
/// `params` must point at a filled block whose planes hold the rows `from .. to`.
#[no_mangle]
pub unsafe extern "C" fn spin_turn(params: *const TurnParams, from: u32, to: u32) {
    let p = &*params;
    let half = f32x4::splat(0.5 * p.decay);
    let per = f32x4::splat(-1.0 / p.decay);
    let one = f32x4::ONE;
    let mut row = from as usize;
    while row < to as usize {
        let angle = p.rate.quad(row) * half * (one - (p.age.quad(row) * per).exp());
        let (sin, cos) = angle.sin_cos();
        p.cos.set_quad(row, cos);
        p.sin.set_quad(row, sin);
        row += crate::QUAD;
    }
}
