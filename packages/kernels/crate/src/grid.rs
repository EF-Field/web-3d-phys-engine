//! Trilinear sampling of grids at many points (`packages/physics` `grid/staggered.ts`).

use crate::column::{In, Out};
use wide::{f32x4, CmpGe, CmpLe};

/// `sample` of `grid/staggered.ts` for four points given in the field's own index space: the
/// field of `sx`·`sy`·`sz` values (x fastest), clamped to it. Each size is at least 2.
#[inline(always)]
pub fn sample(field: &[f32], sx: i32, sy: i32, sz: i32, px: f32x4, py: f32x4, pz: f32x4) -> f32x4 {
    let zero = f32x4::ZERO;
    let px = px.max(zero).min(f32x4::splat((sx - 1) as f32));
    let py = py.max(zero).min(f32x4::splat((sy - 1) as f32));
    let pz = pz.max(zero).min(f32x4::splat((sz - 1) as f32));
    let x0 = px.floor().min(f32x4::splat((sx - 2) as f32));
    let y0 = py.floor().min(f32x4::splat((sy - 2) as f32));
    let z0 = pz.floor().min(f32x4::splat((sz - 2) as f32));
    let (fx, fy, fz) = (px - x0, py - y0, pz - z0);
    let (xi, yi, zi) = (
        x0.trunc_int().to_array(),
        y0.trunc_int().to_array(),
        z0.trunc_int().to_array(),
    );
    let (up, far) = (sx as usize, (sx * sy) as usize);
    let mut corner = [[0.0f32; 4]; 8];
    for lane in 0..4 {
        let near = (xi[lane] + sx * (yi[lane] + sy * zi[lane])) as usize;
        corner[0][lane] = field[near];
        corner[1][lane] = field[near + 1];
        corner[2][lane] = field[near + up];
        corner[3][lane] = field[near + up + 1];
        corner[4][lane] = field[near + far];
        corner[5][lane] = field[near + far + 1];
        corner[6][lane] = field[near + far + up];
        corner[7][lane] = field[near + far + up + 1];
    }
    let at = |k: usize| f32x4::new(corner[k]);
    let lerp = |a: f32x4, b: f32x4, t: f32x4| a + (b - a) * t;
    lerp(
        lerp(lerp(at(0), at(1), fx), lerp(at(2), at(3), fx), fy),
        lerp(lerp(at(4), at(5), fx), lerp(at(6), at(7), fx), fy),
        fz,
    )
}

/// Where a grid lies: a point `p` is at `(p - origin) * per_cell` in cell units.
#[repr(C)]
pub struct Placement {
    origin: [f32; 3],
    per_cell: f32,
    nx: i32,
    ny: i32,
    nz: i32,
}

impl Placement {
    #[inline(always)]
    fn cell(&self, x: f32x4, y: f32x4, z: f32x4) -> (f32x4, f32x4, f32x4) {
        (
            (x - self.origin[0]) * self.per_cell,
            (y - self.origin[1]) * self.per_cell,
            (z - self.origin[2]) * self.per_cell,
        )
    }

    // Lanes whose point lies within the grid, its far faces included
    #[inline(always)]
    fn holds(&self, x: f32x4, y: f32x4, z: f32x4) -> f32x4 {
        let zero = f32x4::ZERO;
        x.cmp_ge(zero)
            & y.cmp_ge(zero)
            & z.cmp_ge(zero)
            & x.cmp_le(f32x4::splat(self.nx as f32))
            & y.cmp_le(f32x4::splat(self.ny as f32))
            & z.cmp_le(f32x4::splat(self.nz as f32))
    }
}

/// `grid_velocity`: the velocity of a staggered grid at each row's point
/// (`velocityWithin`), times `scale`; `beyond` (already scaled) outside the grid.
#[repr(C)]
pub struct VelocityParams {
    grid: Placement,
    scale: f32,
    beyond: [f32; 3],
    u: *const f32,
    v: *const f32,
    w: *const f32,
    point: [In; 3],
    out: [Out; 3],
}

#[no_mangle]
pub extern "C" fn grid_velocity_words() -> u32 {
    (core::mem::size_of::<VelocityParams>() / 4) as u32
}

/// # Safety
/// `params` must point at a filled block whose planes hold the rows `from .. to` and whose
/// grids hold the faces of `nx`·`ny`·`nz` cells.
#[no_mangle]
pub unsafe extern "C" fn grid_velocity(params: *const VelocityParams, from: u32, to: u32) {
    let p = &*params;
    let (nx, ny, nz) = (p.grid.nx, p.grid.ny, p.grid.nz);
    let cells = |x: i32, y: i32, z: i32| (x * y * z) as usize;
    let u = core::slice::from_raw_parts(p.u, cells(nx + 1, ny, nz));
    let v = core::slice::from_raw_parts(p.v, cells(nx, ny + 1, nz));
    let w = core::slice::from_raw_parts(p.w, cells(nx, ny, nz + 1));
    let half = f32x4::splat(0.5);
    let mut row = from as usize;
    while row < to as usize {
        let (x, y, z) = p.grid.cell(
            p.point[0].quad(row),
            p.point[1].quad(row),
            p.point[2].quad(row),
        );
        let inside = p.grid.holds(x, y, z);
        let scaled =
            |value: f32x4, k: usize| inside.blend(value * p.scale, f32x4::splat(p.beyond[k]));
        p.out[0].set_quad(
            row,
            scaled(sample(u, nx + 1, ny, nz, x, y - half, z - half), 0),
        );
        p.out[1].set_quad(
            row,
            scaled(sample(v, nx, ny + 1, nz, x - half, y, z - half), 1),
        );
        p.out[2].set_quad(
            row,
            scaled(sample(w, nx, ny, nz + 1, x - half, y - half, z), 2),
        );
        row += crate::QUAD;
    }
}

/// `grid_scalar`: a field of one value a cell, held at the cells' centers, interpolated at each
/// row's point; `beyond` outside the grid.
#[repr(C)]
pub struct ScalarParams {
    grid: Placement,
    beyond: f32,
    field: *const f32,
    point: [In; 3],
    out: Out,
}

#[no_mangle]
pub extern "C" fn grid_scalar_words() -> u32 {
    (core::mem::size_of::<ScalarParams>() / 4) as u32
}

/// # Safety
/// As `grid_velocity`, the field holding `nx`·`ny`·`nz` values.
#[no_mangle]
pub unsafe extern "C" fn grid_scalar(params: *const ScalarParams, from: u32, to: u32) {
    let p = &*params;
    let (nx, ny, nz) = (p.grid.nx, p.grid.ny, p.grid.nz);
    let field = core::slice::from_raw_parts(p.field, (nx * ny * nz) as usize);
    let half = f32x4::splat(0.5);
    let mut row = from as usize;
    while row < to as usize {
        let (x, y, z) = p.grid.cell(
            p.point[0].quad(row),
            p.point[1].quad(row),
            p.point[2].quad(row),
        );
        let inside = p.grid.holds(x, y, z);
        let value = sample(field, nx, ny, nz, x - half, y - half, z - half);
        p.out
            .set_quad(row, inside.blend(value, f32x4::splat(p.beyond)));
        row += crate::QUAD;
    }
}
