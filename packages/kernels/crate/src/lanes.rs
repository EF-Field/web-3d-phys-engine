//! Several quads of rows worked on at once, for a kernel each of whose steps waits for the one
//! before: one quad would leave most of the core idle between them.

use crate::column::{In, Out};
use core::ops::{Add, BitAnd, Div, Mul, Sub};
use wide::{f32x4, CmpGt, CmpLt};

/// One value a row of `N` quads of rows.
#[derive(Clone, Copy)]
pub struct Lanes<const N: usize>([f32x4; N]);

macro_rules! each {
    ($trait:ident, $name:ident) => {
        impl<const N: usize> $trait for Lanes<N> {
            type Output = Self;
            #[inline(always)]
            fn $name(self, other: Self) -> Self {
                self.zip(other, |a, b| $trait::$name(a, b))
            }
        }
    };
}
each!(Add, add);
each!(Sub, sub);
each!(Mul, mul);
each!(Div, div);
each!(BitAnd, bitand);

impl<const N: usize> Lanes<N> {
    #[inline(always)]
    pub fn splat(value: f32) -> Self {
        Lanes([f32x4::splat(value); N])
    }

    /// Rows `row .. row + 4 N` of `plane`.
    ///
    /// # Safety
    /// The plane must hold those rows.
    #[inline(always)]
    pub unsafe fn read(plane: In, row: usize) -> Self {
        Lanes(core::array::from_fn(|i| plane.quad(row + 4 * i)))
    }

    /// The same of a plane that is written too.
    ///
    /// # Safety
    /// The plane must hold those rows.
    #[inline(always)]
    pub unsafe fn read_out(plane: Out, row: usize) -> Self {
        Lanes(core::array::from_fn(|i| plane.quad(row + 4 * i)))
    }

    /// Writes rows `row .. row + 4 N` of `plane`.
    ///
    /// # Safety
    /// The plane must hold those rows, and no other call may be writing them.
    #[inline(always)]
    pub unsafe fn write(self, plane: Out, row: usize) {
        for i in 0..N {
            plane.set_quad(row + 4 * i, self.0[i]);
        }
    }

    #[inline(always)]
    fn map(self, f: impl Fn(f32x4) -> f32x4) -> Self {
        let mut out = self;
        for i in 0..N {
            out.0[i] = f(self.0[i]);
        }
        out
    }

    #[inline(always)]
    fn zip(self, other: Self, f: impl Fn(f32x4, f32x4) -> f32x4) -> Self {
        let mut out = self;
        for i in 0..N {
            out.0[i] = f(self.0[i], other.0[i]);
        }
        out
    }

    #[inline(always)]
    pub fn abs(self) -> Self {
        self.map(|a| a.abs())
    }

    #[inline(always)]
    pub fn sqrt(self) -> Self {
        self.map(|a| a.sqrt())
    }

    #[inline(always)]
    pub fn max(self, other: Self) -> Self {
        self.zip(other, |a, b| a.fast_max(b))
    }

    /// All ones where it is greater, for `&` and `pick`.
    #[inline(always)]
    pub fn above(self, other: Self) -> Self {
        self.zip(other, |a, b| a.cmp_gt(b))
    }

    /// All ones where it is less.
    #[inline(always)]
    pub fn below(self, other: Self) -> Self {
        self.zip(other, |a, b| a.cmp_lt(b))
    }

    /// Where this mask is set `then`, elsewhere `other`.
    #[inline(always)]
    pub fn pick(self, then: Self, other: Self) -> Self {
        let mut out = self;
        for i in 0..N {
            out.0[i] = self.0[i].blend(then.0[i], other.0[i]);
        }
        out
    }

    #[inline(always)]
    pub fn any(self) -> bool {
        self.0.iter().any(|quad| quad.any())
    }
}

/// A vector a row.
pub type Vec3<const N: usize> = [Lanes<N>; 3];

#[inline(always)]
pub fn dot<const N: usize>(a: Vec3<N>, b: Vec3<N>) -> Lanes<N> {
    a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
}

#[inline(always)]
pub fn cross<const N: usize>(a: Vec3<N>, b: Vec3<N>) -> Vec3<N> {
    [
        a[1] * b[2] - a[2] * b[1],
        a[2] * b[0] - a[0] * b[2],
        a[0] * b[1] - a[1] * b[0],
    ]
}

#[inline(always)]
pub fn scale<const N: usize>(a: Vec3<N>, by: Lanes<N>) -> Vec3<N> {
    [a[0] * by, a[1] * by, a[2] * by]
}

#[inline(always)]
pub fn sum<const N: usize>(a: Vec3<N>, b: Vec3<N>) -> Vec3<N> {
    [a[0] + b[0], a[1] + b[1], a[2] + b[2]]
}
