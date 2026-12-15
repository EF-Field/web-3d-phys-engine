//! Planes of a table as the kernels read and write them, four rows at a time.

use wide::f32x4;

/// A plane to read: one `f32` a row.
#[derive(Clone, Copy)]
#[repr(transparent)]
pub struct In(*const f32);

/// A plane to write.
#[derive(Clone, Copy)]
#[repr(transparent)]
pub struct Out(*mut f32);

impl In {
    /// Rows `row .. row + 4`.
    ///
    /// # Safety
    /// The plane must hold those rows.
    #[inline(always)]
    pub unsafe fn quad(self, row: usize) -> f32x4 {
        f32x4::new(core::ptr::read_unaligned(self.0.add(row) as *const [f32; 4]))
    }
}

impl Out {
    /// Rows `row .. row + 4`.
    ///
    /// # Safety
    /// The plane must hold those rows.
    #[inline(always)]
    pub unsafe fn quad(self, row: usize) -> f32x4 {
        f32x4::new(core::ptr::read_unaligned(self.0.add(row) as *const [f32; 4]))
    }

    /// Writes rows `row .. row + 4`.
    ///
    /// # Safety
    /// The plane must hold those rows, and no other call may be writing them.
    #[inline(always)]
    pub unsafe fn set_quad(self, row: usize, value: f32x4) {
        core::ptr::write_unaligned(self.0.add(row) as *mut [f32; 4], value.to_array());
    }
}

/// The four values of `table` at `index`, one a lane.
#[inline(always)]
pub fn gather(table: &[f32], index: [usize; 4]) -> f32x4 {
    f32x4::new([
        table[index[0]],
        table[index[1]],
        table[index[2]],
        table[index[3]],
    ])
}
