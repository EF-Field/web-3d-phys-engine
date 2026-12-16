//! Batch kernels over tables of rows held in this module's memory.
//!
//! A table's column is one or more planes of `f32`, one value a row each, so a kernel reads four
//! rows of a plane as one vector. Every kernel has the same shape,
//! `kernel(params, from, to)`: `params` points at its block of 4-byte words (numbers and the
//! addresses of the planes and lookup tables it works on, declared on the TypeScript side in
//! `src/library.ts`), and it works on the rows from `from` up to `to`, both multiples of
//! `QUAD`. No row's result depends on another row's, so a table may be cut into runs of rows
//! and each run handed to a kernel call of its own.
//!
//! The formulas are those of `packages/physics` and are checked against them
//! (`src/__tests__`); the constants they need come in through the params.

mod column;
mod contact;
mod field;
mod fluid;
mod grid;
mod lanes;
mod memory;
mod noise;
mod spin;

/// Rows a kernel takes at once: runs of rows begin and end on a multiple of it.
pub const QUAD: usize = 4;

#[no_mangle]
pub extern "C" fn kernels_quad() -> u32 {
    QUAD as u32
}
