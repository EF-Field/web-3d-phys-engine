//! Boxes meeting what does not move (`packages/physics` `contact/box.ts`).

use crate::column::{In, Out};
use crate::lanes::{cross, dot, scale, sum, Lanes, Vec3};
use crate::QUAD;

/// Quads worked on together: the corners of a box follow one another, each waiting for the last.
const TOGETHER: usize = 4;
const CORNERS: usize = 8;

/// `contact_box_plane`: `boxOnPlane` for each row — a box of half extents `half` and `rotation`
/// (x, y, z, w), its middle `distance` over the plane of unit `normal`, its `velocity` and `spin`
/// changed by what the corners in the solid below hold it with; `out` is how far along the
/// normal it is to be put back out, 0 where they do not touch. `held` and `passes` are the
/// reference's `BOX_HELD` and `BOX_PASSES`.
#[repr(C)]
pub struct BoxPlaneParams {
    restitution: f32,
    soft: f32,
    friction: f32,
    held: f32,
    passes: i32,
    normal: [In; 3],
    distance: In,
    half: [In; 3],
    rotation: [In; 4],
    velocity: [Out; 3],
    spin: [Out; 3],
    out: Out,
}

#[no_mangle]
pub extern "C" fn contact_box_plane_words() -> u32 {
    (core::mem::size_of::<BoxPlaneParams>() / 4) as u32
}

/// # Safety
/// `params` must point at a filled block whose planes hold the rows `from .. to`.
#[no_mangle]
pub unsafe extern "C" fn contact_box_plane(params: *const BoxPlaneParams, from: u32, to: u32) {
    let p = &*params;
    let (mut row, to) = (from as usize, to as usize);
    while row + TOGETHER * QUAD <= to {
        solve::<TOGETHER>(p, row);
        row += TOGETHER * QUAD;
    }
    while row < to {
        solve::<1>(p, row);
        row += QUAD;
    }
}

/// One corner pushed along one direction: the arm's moment, the spin a unit impulse gives, and
/// what it yields to that impulse (0 for a corner not held).
#[derive(Clone, Copy)]
struct Row<const N: usize> {
    moment: Vec3<N>,
    turn: Vec3<N>,
    give: Lanes<N>,
}

#[inline(always)]
unsafe fn solve<const N: usize>(p: &BoxPlaneParams, at: usize) {
    let zero = Lanes::<N>::splat(0.0);
    let one = Lanes::<N>::splat(1.0);
    let two = Lanes::<N>::splat(2.0);
    let three = Lanes::<N>::splat(3.0);

    let n: Vec3<N> = p.normal.map(|plane| Lanes::read(plane, at));
    let h: Vec3<N> = p.half.map(|plane| Lanes::read(plane, at));
    let distance = Lanes::<N>::read(p.distance, at);
    let [x, y, z, w] = p.rotation.map(|plane| Lanes::<N>::read(plane, at));
    let axes = [
        [
            one - two * (y * y + z * z),
            two * (x * y + w * z),
            two * (x * z - w * y),
        ],
        [
            two * (x * y - w * z),
            one - two * (x * x + z * z),
            two * (y * z + w * x),
        ],
        [
            two * (x * z + w * y),
            two * (y * z - w * x),
            one - two * (x * x + y * y),
        ],
    ];
    let arms: [Vec3<N>; 3] = core::array::from_fn(|k| scale(axes[k], h[k]));
    let along = arms.map(|arm| dot(arm, n));
    let reach = along[0].abs() + along[1].abs() + along[2].abs();
    let touching = distance.below(reach);
    (touching & (reach - distance)).write(p.out, at);
    if !touching.any() {
        return;
    }

    let mut v: Vec3<N> = p.velocity.map(|plane| Lanes::read_out(plane, at));
    let mut s: Vec3<N> = p.spin.map(|plane| Lanes::read_out(plane, at));

    let squares = [h[0] * h[0], h[1] * h[1], h[2] * h[2]];
    let inverse = [
        three / (squares[1] + squares[2]),
        three / (squares[0] + squares[2]),
        three / (squares[0] + squares[1]),
    ];
    let inertia: [Vec3<N>; 3] = core::array::from_fn(|r| {
        core::array::from_fn(|c| {
            inverse[0] * axes[0][r] * axes[0][c]
                + inverse[1] * axes[1][r] * axes[1][c]
                + inverse[2] * axes[2][r] * axes[2][c]
        })
    });

    // Two directions across the plane, off whichever of the world's x and y lies farther from
    // the normal
    let flat = n[1].abs().above(Lanes::splat(0.7));
    let off = flat.pick(n[0], n[1]);
    let t = [
        flat.pick(one, zero) - off * n[0],
        flat.pick(zero, one) - off * n[1],
        zero - off * n[2],
    ];
    let t = scale(t, one / dot(t, t).sqrt());
    let directions = [n, t, cross(n, t)];

    let held = Lanes::splat(p.held) * reach;
    let empty = Row {
        moment: [zero; 3],
        turn: [zero; 3],
        give: zero,
    };
    let mut rows = [[empty; 3]; CORNERS];
    let mut leaving = [zero; CORNERS];
    for corner in 0..CORNERS {
        let side = |bit: usize| Lanes::<N>::splat(if corner & bit != 0 { 1.0 } else { -1.0 });
        let c = [side(1), side(2), side(4)];
        let holds = touching & (distance + dot(c, along)).below(held);
        let arm = sum(
            sum(scale(arms[0], c[0]), scale(arms[1], c[1])),
            scale(arms[2], c[2]),
        );
        for k in 0..3 {
            let moment = cross(arm, directions[k]);
            let turn = inertia.map(|line| dot(line, moment));
            rows[corner][k] = Row {
                moment,
                turn,
                give: holds & (one / (one + dot(moment, turn))),
            };
        }
        let closing = zero - dot(v, n) - dot(s, rows[corner][0].moment);
        leaving[corner] =
            closing.above(Lanes::splat(p.soft)) & (Lanes::splat(p.restitution) * closing);
    }

    let friction = Lanes::<N>::splat(p.friction);
    let mut impulses = [[zero; 3]; CORNERS];
    for _ in 0..p.passes {
        for corner in 0..CORNERS {
            let moving = |v: Vec3<N>, s: Vec3<N>, k: usize| {
                dot(v, directions[k]) + dot(s, rows[corner][k].moment)
            };
            let was = impulses[corner];
            let normal =
                zero.max(was[0] + (leaving[corner] - moving(v, s, 0)) * rows[corner][0].give);
            let by = normal - was[0];
            v = sum(v, scale(n, by));
            s = sum(s, scale(rows[corner][0].turn, by));

            let jt = was[1] - moving(v, s, 1) * rows[corner][1].give;
            let jb = was[2] - moving(v, s, 2) * rows[corner][2].give;
            let most = friction * normal;
            let size = (jt * jt + jb * jb).sqrt();
            let kept = size.above(most).pick(most / size, one);
            let (jt, jb) = (jt * kept, jb * kept);
            let (bt, bb) = (jt - was[1], jb - was[2]);
            v = sum(v, sum(scale(directions[1], bt), scale(directions[2], bb)));
            s = sum(
                s,
                sum(
                    scale(rows[corner][1].turn, bt),
                    scale(rows[corner][2].turn, bb),
                ),
            );
            impulses[corner] = [normal, jt, jb];
        }
    }
    for k in 0..3 {
        v[k].write(p.velocity[k], at);
        s[k].write(p.spin[k], at);
    }
}
