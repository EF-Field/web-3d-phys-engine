//! 4D simplex noise at many points, the same noise as the `simplex-noise` package's `noise4D`
//! given that package's permutation table and the gradients it leads to.

use crate::column::{gather, In, Out};
use wide::{f32x4, CmpGe, CmpGt, CmpLt};

const F4: f32 = 0.309_017;
const G4: f32 = 0.138_196_6;

/// The lookup tables of one noise function: 512 permuted bytes, and for each the four
/// components of its gradient.
pub struct Tables<'a> {
    pub perm: &'a [u8],
    pub grad: [&'a [f32]; 4],
}

impl Tables<'_> {
    #[inline(always)]
    fn hash(&self, i: usize, j: usize, k: usize, l: usize) -> usize {
        let p = self.perm;
        i + p[j + p[k + p[l] as usize] as usize] as usize
    }

    /// The noise at four points.
    #[inline(always)]
    pub fn at(&self, x: f32x4, y: f32x4, z: f32x4, w: f32x4) -> f32x4 {
        let one = f32x4::ONE;
        let zero = f32x4::ZERO;
        let skew = (x + y + z + w) * F4;
        let (i, j, k, l) = (
            (x + skew).floor(),
            (y + skew).floor(),
            (z + skew).floor(),
            (w + skew).floor(),
        );
        let unskew = (i + j + k + l) * G4;
        let (x0, y0, z0, w0) = (
            x - (i - unskew),
            y - (j - unskew),
            z - (k - unskew),
            w - (l - unskew),
        );
        // How many of the other coordinates each exceeds: the order the simplex's corners are
        // stepped to in
        let over = |a: f32x4, b: f32x4| a.cmp_gt(b).blend(one, zero);
        let (xy, xz, xw) = (over(x0, y0), over(x0, z0), over(x0, w0));
        let (yz, yw, zw) = (over(y0, z0), over(y0, w0), over(z0, w0));
        let rank = [
            xy + xz + xw,
            (one - xy) + yz + yw,
            (one - xz) + (one - yz) + zw,
            (one - xw) + (one - yw) + (one - zw),
        ];
        let cell = [i, j, k, l].map(|c| c.trunc_int().to_array().map(|c| (c & 255) as usize));
        let mut sum = zero;
        for corner in 0..5 {
            // A corner is one step further along every coordinate whose rank it has reached
            let step = rank.map(|r| match corner {
                0 => zero,
                4 => one,
                _ => r.cmp_ge(f32x4::splat(3.5 - corner as f32)).blend(one, zero),
            });
            let shift = corner as f32 * G4;
            let d = [
                x0 - step[0] + shift,
                y0 - step[1] + shift,
                z0 - step[2] + shift,
                w0 - step[3] + shift,
            ];
            let falloff = f32x4::splat(0.6) - d[0] * d[0] - d[1] * d[1] - d[2] * d[2] - d[3] * d[3];
            let stepped = step.map(|s| s.to_array());
            let mut index = [0usize; 4];
            for lane in 0..4 {
                index[lane] = self.hash(
                    cell[0][lane] + stepped[0][lane] as usize,
                    cell[1][lane] + stepped[1][lane] as usize,
                    cell[2][lane] + stepped[2][lane] as usize,
                    cell[3][lane] + stepped[3][lane] as usize,
                );
            }
            let dot = gather(self.grad[0], index) * d[0]
                + gather(self.grad[1], index) * d[1]
                + gather(self.grad[2], index) * d[2]
                + gather(self.grad[3], index) * d[3];
            let squared = falloff * falloff;
            sum += falloff.cmp_lt(zero).blend(zero, squared * squared * dot);
        }
        sum * 27.0
    }
}

/// `noise_simplex4`: for each row, the noise at its point times `frequency` plus `offset`, at
/// `w` in the fourth dimension.
#[repr(C)]
pub struct Simplex4Params {
    frequency: f32,
    offset: [f32; 3],
    w: f32,
    perm: *const u8,
    grad: [*const f32; 4],
    point: [In; 3],
    out: Out,
}

#[no_mangle]
pub extern "C" fn noise_simplex4_words() -> u32 {
    (core::mem::size_of::<Simplex4Params>() / 4) as u32
}

/// # Safety
/// `params` must point at a filled block whose planes hold the rows `from .. to` and whose
/// tables hold 512 values each.
#[no_mangle]
pub unsafe extern "C" fn noise_simplex4(params: *const Simplex4Params, from: u32, to: u32) {
    let p = &*params;
    let tables = Tables {
        perm: core::slice::from_raw_parts(p.perm, 512),
        grad: p.grad.map(|g| core::slice::from_raw_parts(g, 512)),
    };
    let w = f32x4::splat(p.w);
    let mut row = from as usize;
    while row < to as usize {
        let x = p.point[0].quad(row) * p.frequency + p.offset[0];
        let y = p.point[1].quad(row) * p.frequency + p.offset[1];
        let z = p.point[2].quad(row) * p.frequency + p.offset[2];
        p.out.set_quad(row, tables.at(x, y, z, w));
        row += crate::QUAD;
    }
}

/// `noise_simplex4_vector`: for each row, a vector of three noises of one function, each at the
/// row's point times `frequency` plus its own offset, at `w` in the fourth dimension.
#[repr(C)]
pub struct Simplex4VectorParams {
    frequency: f32,
    offset: [[f32; 3]; 3],
    w: f32,
    perm: *const u8,
    grad: [*const f32; 4],
    point: [In; 3],
    out: [Out; 3],
}

#[no_mangle]
pub extern "C" fn noise_simplex4_vector_words() -> u32 {
    (core::mem::size_of::<Simplex4VectorParams>() / 4) as u32
}

/// # Safety
/// `params` must point at a filled block whose planes hold the rows `from .. to` and whose
/// tables hold 512 values each.
#[no_mangle]
pub unsafe extern "C" fn noise_simplex4_vector(
    params: *const Simplex4VectorParams,
    from: u32,
    to: u32,
) {
    let p = &*params;
    let tables = Tables {
        perm: core::slice::from_raw_parts(p.perm, 512),
        grad: p.grad.map(|g| core::slice::from_raw_parts(g, 512)),
    };
    let w = f32x4::splat(p.w);
    let mut row = from as usize;
    while row < to as usize {
        let x = p.point[0].quad(row) * p.frequency;
        let y = p.point[1].quad(row) * p.frequency;
        let z = p.point[2].quad(row) * p.frequency;
        for (out, offset) in p.out.iter().zip(p.offset.iter()) {
            out.set_quad(
                row,
                tables.at(x + offset[0], y + offset[1], z + offset[2], w),
            );
        }
        row += crate::QUAD;
    }
}
