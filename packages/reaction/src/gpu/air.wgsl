// The air grid's step (air/step.ts and settleAir in air/air.ts are the reference, law for law)
// as kernels over its cells. Every enthalpy is counted from each gas at the reference
// temperature `p.reference` (the condensing gas's droplets too, from its gas): against totals
// counted from 0 K an f32 would lose a step's flows. The constants of the content's gases come
// from the generated `gases.wgsl`, the physical constants from `physics.wgsl`.
//
// A cell owns the faces on its east, top and north side; the cells on the west and south
// boundary also hold the boundary face there (`west`, `south`). The floor carries nothing and
// is not stored. Neighbours are read from the `old_*` copies the `keep` kernels take, so a
// kernel writes only its own cell and reads at other cells only what no kernel of its
// dispatch writes.

// Halvings of the bracket around a cell's droplet mass: an f32 holds no more
const SETTLE_BISECTIONS: u32 = 32u;
const NONE: i32 = -1;
const OUTSIDE: i32 = -2;

fn size() -> vec3<u32> {
    return vec3<u32>(u32(p.nx), u32(p.ny), u32(p.nz));
}

fn coords(i: u32) -> vec3<u32> {
    let n = size();
    return vec3<u32>(i % n.x, (i / n.x) % n.y, i / (n.x * n.y));
}

fn cell_at(x: u32, y: u32, z: u32) -> u32 {
    let n = size();
    return x + n.x * (y + n.y * z);
}

fn volume() -> f32 {
    return p.cell_size * p.cell_size * p.cell_size;
}

fn sides_open() -> bool {
    return p.open_sides != 0;
}

fn top_open() -> bool {
    return p.open_top != 0;
}

fn closed() -> bool {
    return !sides_open() && !top_open();
}

// The wind on an open side face, nothing on a closed one
fn side(wind: f32) -> f32 {
    return select(0.0, wind, sides_open());
}

// kg of the condensing gas a cell's volume holds saturated at a temperature
fn saturated(temperature: f32) -> f32 {
    let pressure = STANDARD_PRESSURE * exp(-SAT_SLOPE * (1.0 / temperature - 1.0 / BOIL));
    return pressure * VAPOUR_MOLAR * volume() / (GAS_CONSTANT * temperature);
}

// ---- The six faces of a cell -------------------------------------------------------------

struct Face {
    // m/s along the axis
    velocity: f32,
    // The cell across, OUTSIDE past an open boundary, NONE where nothing crosses
    across: i32,
    // +1 where the face is on the cell's positive side
    sign: f32,
}

fn face(i: u32, which: u32) -> Face {
    let c = coords(i);
    let n = size();
    let row = i32(n.x);
    let layer = i32(n.x * n.y);
    let at = i32(i);
    let open_side = select(NONE, OUTSIDE, sides_open());
    switch which {
        case 0u: {
            return Face(field(F_EAST, i), select(open_side, at + 1, c.x + 1u < n.x), 1.0);
        }
        case 1u: {
            if (c.x == 0u) {
                return Face(field(F_WEST, i), open_side, -1.0);
            }
            return Face(field(F_EAST, i - 1u), at - 1, -1.0);
        }
        case 2u: {
            let open_up = select(NONE, OUTSIDE, top_open());
            return Face(field(F_TOP, i), select(open_up, at + row, c.y + 1u < n.y), 1.0);
        }
        case 3u: {
            if (c.y == 0u) {
                return Face(0.0, NONE, -1.0);
            }
            return Face(field(F_TOP, i - n.x), at - row, -1.0);
        }
        case 4u: {
            return Face(field(F_NORTH, i), select(open_side, at + layer, c.z + 1u < n.z), 1.0);
        }
        default: {
            if (c.z == 0u) {
                return Face(field(F_SOUTH, i), open_side, -1.0);
            }
            return Face(field(F_NORTH, i - n.x * n.y), at - layer, -1.0);
        }
    }
}

// ---- The gas laws -------------------------------------------------------------------------

// A change of gas s's mass in a cell: a taking one finds the droplets of the condensing gas
// after its vapour, and what the cell does not hold is summed into `short`
fn give(i: u32, s: u32, change: f32) {
    var mass = field(F_MASS0 + s, i) + change;
    if (HAS_VAPOUR && s == VAPOUR && mass < 0.0) {
        let drops = field(F_DROPS, i);
        let taken = min(drops, -mass);
        set_field(F_DROPS, i, drops - taken);
        mass += taken;
    }
    if (mass < 0.0) {
        add_field(F_SHORT0 + s, i, -mass);
        mass = 0.0;
    }
    set_field(F_MASS0 + s, i, mass);
}

// A body's draw of gas `s` out of cell `i`: a share of what the cell holds, at the cell's own
// temperature, never more than it holds (air/draws.ts). What was taken is summed for read-back.
// The part of the oxidant taken for use is used up in the cell: what it held stays, and the
// cell gets `part` of what the frame's uses make as far as it served the draw
fn draw_gas(i: u32, s: u32, demand: f32, part: f32) {
    let mass = field(F_MASS0 + s, i);
    let taken = min(demand, max(mass, 0.0));
    if (!(taken > 0.0)) {
        return;
    }
    var carried = 1.0;
    if (s == OXIDANT) {
        carried = 1.0 - field(F_USE_SHARE, i);
    }
    let temperature = field(F_TEMPERATURE, i);
    var heat = 0.0;
    if (temperature > 0.0) {
        heat = taken * carried * GAS_CP[s] * (temperature - p.reference);
    }
    set_field(F_MASS0 + s, i, mass - taken);
    add_field(F_HEAT, i, -heat);
    add_field(F_DRAWN0 + s, i, taken);
    add_field(F_DRAWN_HEAT0 + s, i, heat);
    if (s == OXIDANT && carried < 1.0) {
        let served = part * taken / demand;
        add_field(F_HEAT, i, field(F_USE_HEAT, i) * served);
        for (var k = 0u; k < GASES; k++) {
            let made = field(F_USE0 + k, i) * served;
            if (made > 0.0) {
                add_field(F_MASS0 + k, i, made);
            }
        }
    }
}

// The frame's deposits (`add`) and draws (`draw`), spread over its steps as rates; a frame with
// no steps takes them at once. The energy is the cell's as a whole, which `settle` splits again
@compute @workgroup_size(64)
fn take_deposits(@builtin(global_invocation_id) id: vec3<u32>) {
    let i = id.x;
    if (i >= u32(p.cells)) {
        return;
    }
    let steps = f32(p.steps);
    for (var s = 0u; s < GASES; s++) {
        let change = field(F_ADD0 + s, i);
        if (p.steps == 0) {
            give(i, s, change);
            set_field(F_RATE0 + s, i, 0.0);
        } else {
            set_field(F_RATE0 + s, i, change / steps);
        }
        set_field(F_ADD0 + s, i, 0.0);
        let demand = field(F_DRAW0 + s, i);
        if (p.steps == 0) {
            draw_gas(i, s, demand, 1.0);
            set_field(F_DRAW_RATE0 + s, i, 0.0);
        } else {
            set_field(F_DRAW_RATE0 + s, i, demand / steps);
        }
        set_field(F_DRAW0 + s, i, 0.0);
    }
    let heat = field(F_ADD_HEAT, i);
    if (p.steps == 0) {
        add_field(F_HEAT, i, heat);
        set_field(F_RATE_HEAT, i, 0.0);
    } else {
        set_field(F_RATE_HEAT, i, heat / steps);
    }
    set_field(F_ADD_HEAT, i, 0.0);
}

// A step's share of the frame's deposits
@compute @workgroup_size(64)
fn deposit(@builtin(global_invocation_id) id: vec3<u32>) {
    let i = id.x;
    if (i >= u32(p.cells)) {
        return;
    }
    for (var s = 0u; s < GASES; s++) {
        let change = field(F_RATE0 + s, i);
        if (change != 0.0) {
            give(i, s, change);
        }
    }
    // Nor more heat than it holds: the deposit was worked out against a copy that may hold more
    // than the cell does by now, and a cell below 0 K would hold a negative pressure. What it did
    // not hold is summed into `shortHeat`
    let heat = field(F_HEAT, i) + field(F_RATE_HEAT, i);
    let least = -heat_capacity(i) * p.reference - field(F_DROP_HEAT, i);
    if (heat < least) {
        add_field(F_SHORT_HEAT, i, least - heat);
        set_field(F_HEAT, i, least);
    } else {
        set_field(F_HEAT, i, heat);
    }
}

// J/K: what the cell holds of every gas, the droplets with their vapour, on the gas line
fn heat_capacity(i: u32) -> f32 {
    var capacity = 0.0;
    for (var s = 0u; s < GASES; s++) {
        var mass = field(F_MASS0 + s, i);
        if (HAS_VAPOUR && s == VAPOUR) {
            mass += field(F_DROPS, i);
        }
        capacity += mass * GAS_CP[s];
    }
    return capacity;
}

// The step's share of the frame's draws
@compute @workgroup_size(64)
fn draw(@builtin(global_invocation_id) id: vec3<u32>) {
    let i = id.x;
    if (i >= u32(p.cells)) {
        return;
    }
    for (var s = 0u; s < GASES; s++) {
        let demand = field(F_DRAW_RATE0 + s, i);
        if (demand > 0.0) {
            draw_gas(i, s, demand, 1.0 / f32(p.steps));
        }
    }
}

// The bodies tied to the cell: it relaxes exactly toward their conductance-weighted temperature
// (relative to the reference, `tie_weighted` / `tie_conductance`) at the rate its heat capacity
// allows, never past it (air/ties.ts). The heat and ∫(T − T_ref) dt are summed for read-back
@compute @workgroup_size(64)
fn tie(@builtin(global_invocation_id) id: vec3<u32>) {
    let i = id.x;
    if (i >= u32(p.cells)) {
        return;
    }
    let temperature = field(F_TEMPERATURE, i);
    if (!(temperature > 0.0)) {
        return;
    }
    let rise = temperature - p.reference;
    let conductance = field(F_TIE_CONDUCTANCE, i);
    let capacity = field(F_CAPACITY, i);
    if (!(conductance > 0.0) || !(capacity > 0.0)) {
        add_field(F_TIE_TIME, i, rise * p.dt);
        return;
    }
    let toward = field(F_TIE_WEIGHTED, i) / conductance;
    let x = conductance * p.dt / capacity;
    // 1 − e^(−x) and its mean over the step, kept accurate where x is small (an f32 e^(−x)
    // rounds to 1 there)
    var settled = x * (1.0 - 0.5 * x);
    var mean = 1.0 - 0.5 * x;
    if (x >= 1e-3) {
        settled = 1.0 - exp(-x);
        mean = settled / x;
    }
    let heat = capacity * (toward - rise) * settled;
    add_field(F_HEAT, i, heat);
    add_field(F_TIE_HEAT, i, heat);
    add_field(F_TIE_TIME, i, (toward + (rise - toward) * mean) * p.dt);
}

// The cell's vapour and droplets in equilibrium, and its temperature, pressure, density and
// heat capacity (settleAir): the droplet mass d is the root of (w − d) = m_sat(T(d)), bracketed
// and halved to, with T(d) − T_ref = (E + d·L_ref) / (C − d·Δcp)
@compute @workgroup_size(64)
fn settle(@builtin(global_invocation_id) id: vec3<u32>) {
    let i = id.x;
    if (i >= u32(p.cells)) {
        return;
    }
    var capacity = 0.0;
    var total = 0.0;
    var moles = 0.0;
    for (var s = 0u; s < GASES; s++) {
        var mass = field(F_MASS0 + s, i);
        if (HAS_VAPOUR && s == VAPOUR) {
            mass += field(F_DROPS, i);
        }
        capacity += mass * GAS_CP[s];
        total += mass;
        moles += mass / GAS_MOLAR[s];
    }
    let energy = field(F_HEAT, i) + field(F_DROP_HEAT, i);
    let latent = LATENT_BASE + CP_STEP * p.reference;
    var drops = 0.0;
    if (HAS_VAPOUR && capacity > 0.0) {
        let v = VAPOUR;
        let water = field(F_MASS0 + v, i) + field(F_DROPS, i);
        if (water - saturated(p.reference + energy / capacity) > 0.0) {
            var low = 0.0;
            var high = water;
            for (var k = 0u; k < SETTLE_BISECTIONS; k++) {
                let mid = 0.5 * (low + high);
                let rise = (energy + mid * latent) / (capacity - mid * CP_STEP);
                if (water - mid - saturated(p.reference + rise) > 0.0) {
                    low = mid;
                } else {
                    high = mid;
                }
            }
            drops = 0.5 * (low + high);
        }
        set_field(F_MASS0 + v, i, water - drops);
        set_field(F_DROPS, i, drops);
    }
    if (!(capacity > 0.0)) {
        // An empty cell: no temperature, which the mixing skips
        set_field(F_DROP_HEAT, i, 0.0);
        set_field(F_HEAT, i, energy);
        set_field(F_TEMPERATURE, i, 0.0);
        set_field(F_PRESSURE, i, 0.0);
        set_field(F_DENSITY, i, 0.0);
        set_field(F_CAPACITY, i, 0.0);
        return;
    }
    let rise = (energy + drops * latent) / (capacity - drops * CP_STEP);
    let temperature = p.reference + rise;
    let wet = drops * (CP_LIQUID * rise - latent);
    set_field(F_DROP_HEAT, i, wet);
    set_field(F_HEAT, i, energy - wet);
    set_field(F_TEMPERATURE, i, temperature);
    var gas_moles = moles;
    var gas_capacity = capacity;
    if (HAS_VAPOUR) {
        gas_moles -= drops / VAPOUR_MOLAR;
        gas_capacity -= drops * GAS_CP[VAPOUR];
    }
    set_field(F_PRESSURE, i, gas_moles * GAS_CONSTANT * temperature / volume());
    // The droplets weigh on the gases that bear them
    set_field(F_DENSITY, i, total / volume());
    set_field(F_CAPACITY, i, gas_capacity);
}

// ---- The flow -----------------------------------------------------------------------------

// The frame's pushes onto the faces the cell holds (air/momentum.ts): a face between two cells
// loses the mean of the shares of its velocity the two's pushes take and gains the mean of what
// they give; the boundary's faces are the walls' and the atmosphere's
fn pushed(i: u32, j: u32, velocity: f32, axis: u32) -> f32 {
    return velocity + 0.5 * (field(F_PUSH_X + axis, i) + field(F_PUSH_X + axis, j))
        - 0.5 * (field(F_PUSH_TAKEN, i) + field(F_PUSH_TAKEN, j)) * velocity;
}

@compute @workgroup_size(64)
fn push(@builtin(global_invocation_id) id: vec3<u32>) {
    let i = id.x;
    if (i >= u32(p.cells)) {
        return;
    }
    let c = coords(i);
    let n = size();
    if (c.x + 1u < n.x) {
        set_field(F_EAST, i, pushed(i, i + 1u, field(F_EAST, i), 0u));
    }
    if (c.y + 1u < n.y) {
        set_field(F_TOP, i, pushed(i, i + n.x, field(F_TOP, i), 1u));
    }
    if (c.z + 1u < n.z) {
        set_field(F_NORTH, i, pushed(i, i + n.x * n.y, field(F_NORTH, i), 2u));
    }
}

// The attractors' step (air/forces.ts): a cell sends away 1 - e^(-sink·dt) of all it holds,
// booked as gone out through the boundary to the atmosphere far off
@compute @workgroup_size(64)
fn sink(@builtin(global_invocation_id) id: vec3<u32>) {
    let i = id.x;
    if (i >= u32(p.cells)) {
        return;
    }
    let rate = field(F_SINK, i);
    if (rate <= 0.0) {
        return;
    }
    let gone = 1.0 - exp(-rate * p.dt);
    for (var s = 0u; s < GASES; s++) {
        let mass = field(F_MASS0 + s, i) * gone;
        add_field(F_MASS0 + s, i, -mass);
        add_field(F_EDGE0 + s, i, -mass);
    }
    let heat = field(F_HEAT, i) * gone;
    let drops = field(F_DROPS, i) * gone;
    let wet = field(F_DROP_HEAT, i) * gone;
    add_field(F_HEAT, i, -heat);
    add_field(F_DROPS, i, -drops);
    add_field(F_DROP_HEAT, i, -wet);
    add_field(F_EDGE_HEAT, i, -heat - wet);
    if (HAS_VAPOUR) {
        add_field(F_EDGE0 + VAPOUR, i, -drops);
    }
}

// The forces on the faces the cell holds between it and the next cell: a face takes the mean
// of the two cells, gains a·dt and then relaxes toward the drive's velocity by e^(-rate·dt)
fn forced(i: u32, j: u32, velocity: f32, axis: u32) -> f32 {
    let moved = velocity + 0.5 * (field(F_FORCE_X + axis, i) + field(F_FORCE_X + axis, j)) * p.dt;
    let rate = 0.5 * (field(F_RELAX, i) + field(F_RELAX, j));
    if (rate <= 0.0) {
        return moved;
    }
    let toward = 0.5 * (field(F_DRIVE_X + axis, i) + field(F_DRIVE_X + axis, j)) / rate;
    return toward + (moved - toward) * exp(-rate * p.dt);
}

@compute @workgroup_size(64)
fn force(@builtin(global_invocation_id) id: vec3<u32>) {
    let i = id.x;
    if (i >= u32(p.cells)) {
        return;
    }
    let c = coords(i);
    let n = size();
    if (c.x + 1u < n.x) {
        set_field(F_EAST, i, forced(i, i + 1u, field(F_EAST, i), 0u));
    }
    if (c.y + 1u < n.y) {
        set_field(F_TOP, i, forced(i, i + n.x, field(F_TOP, i), 1u));
    }
    if (c.z + 1u < n.z) {
        set_field(F_NORTH, i, forced(i, i + n.x * n.y, field(F_NORTH, i), 2u));
    }
}

@compute @workgroup_size(64)
fn clear_push(@builtin(global_invocation_id) id: vec3<u32>) {
    let i = id.x;
    if (i >= u32(p.cells)) {
        return;
    }
    set_field(F_PUSH_X, i, 0.0);
    set_field(F_PUSH_Y, i, 0.0);
    set_field(F_PUSH_Z, i, 0.0);
    set_field(F_PUSH_TAKEN, i, 0.0);
}

// 1/s: the expansion a cell's pressure above the atmosphere's asks of it over the step
fn expansion(i: u32) -> f32 {
    let pressure = field(F_PRESSURE, i);
    if (pressure <= 0.0) {
        return 0.0;
    }
    let over = pressure / p.reservoir_pressure;
    if (over <= 1.0) {
        return (over - 1.0) / p.dt;
    }
    let steps = f32(TRANSPORT_STEPS);
    return steps * (1.0 - pow(over, -1.0 / steps)) / p.dt;
}

var<workgroup> sums: array<vec2<f32>, 64>;

// A closed grid's mean density and mean expansion, into `reduce` at cells 0 and 1: what lifts
// in a closed box is the departure from its mean, and only the departure from the mean
// expansion can move its air
@compute @workgroup_size(64)
fn means(
    @builtin(local_invocation_index) local: u32,
    @builtin(workgroup_id) group: vec3<u32>,
) {
    if (group.x != 0u) {
        return;
    }
    let cells = u32(p.cells);
    var sum = vec2<f32>(0.0);
    if (closed()) {
        for (var i = local; i < cells; i += 64u) {
            sum += vec2<f32>(field(F_DENSITY, i), expansion(i));
        }
    }
    sums[local] = sum;
    workgroupBarrier();
    for (var width = 32u; width > 0u; width >>= 1u) {
        if (local < width) {
            sums[local] += sums[local + width];
        }
        workgroupBarrier();
    }
    if (local == 0u) {
        set_field(F_REDUCE, 0u, sums[0].x / f32(cells));
        set_field(F_REDUCE, 1u, sums[0].y / f32(cells));
    }
}

@compute @workgroup_size(64)
fn buoy(@builtin(global_invocation_id) id: vec3<u32>) {
    let i = id.x;
    if (i >= u32(p.cells)) {
        return;
    }
    let c = coords(i);
    let n = size();
    let top = c.y + 1u == n.y;
    if (top && !top_open()) {
        return;
    }
    let around = select(p.around, field(F_REDUCE, 0u), closed());
    let below = field(F_DENSITY, i);
    let density = select(0.5 * (below + field(F_DENSITY, i + n.x)), below, top);
    if (density > 0.0) {
        // What a round parcel moving half the mass it displaces along with it is given ahead of
        // the projection (air/step.ts buoyancy)
        add_field(F_TOP, i, p.dt * 3.0 * GRAVITY * (around - density) / (2.0 * density + around));
    }
}

@compute @workgroup_size(64)
fn keep_velocity(@builtin(global_invocation_id) id: vec3<u32>) {
    let i = id.x;
    if (i >= u32(p.cells)) {
        return;
    }
    set_field(F_OLD_EAST, i, field(F_EAST, i));
    set_field(F_OLD_TOP, i, field(F_TOP, i));
    set_field(F_OLD_NORTH, i, field(F_NORTH, i));
    set_field(F_OLD_WEST, i, field(F_WEST, i));
    set_field(F_OLD_SOUTH, i, field(F_SOUTH, i));
}

// A face velocity of the kept copy, by axis and by its index in that axis's staggered grid
fn kept(axis: u32, x: u32, y: u32, z: u32) -> f32 {
    switch axis {
        case 0u: {
            if (x == 0u) {
                return field(F_OLD_WEST, cell_at(0u, y, z));
            }
            return field(F_OLD_EAST, cell_at(x - 1u, y, z));
        }
        case 1u: {
            if (y == 0u) {
                return 0.0;
            }
            return field(F_OLD_TOP, cell_at(x, y - 1u, z));
        }
        default: {
            if (z == 0u) {
                return field(F_OLD_SOUTH, cell_at(x, y, 0u));
            }
            return field(F_OLD_NORTH, cell_at(x, y, z - 1u));
        }
    }
}

// The staggered grid of an axis's faces
fn extent(axis: u32) -> vec3<u32> {
    var n = size();
    n[axis] += 1u;
    return n;
}

// Trilinear sample of an axis's kept faces at a point of its own index space, clamped to it
fn sample(axis: u32, at: vec3<f32>) -> f32 {
    let n = extent(axis);
    let last = vec3<f32>(n) - 1.0;
    let q = clamp(at, vec3<f32>(0.0), last);
    let low = vec3<u32>(min(floor(q), max(last - 1.0, vec3<f32>(0.0))));
    let high = min(low + 1u, n - 1u);
    let f = select(vec3<f32>(0.0), q - vec3<f32>(low), n > vec3<u32>(1u));
    let a = mix(kept(axis, low.x, low.y, low.z), kept(axis, high.x, low.y, low.z), f.x);
    let b = mix(kept(axis, low.x, high.y, low.z), kept(axis, high.x, high.y, low.z), f.x);
    let c = mix(kept(axis, low.x, low.y, high.z), kept(axis, high.x, low.y, high.z), f.x);
    let d = mix(kept(axis, low.x, high.y, high.z), kept(axis, high.x, high.y, high.z), f.x);
    return mix(mix(a, b, f.y), mix(c, d, f.y), f.z);
}

// m/s at a point in cell units (cell (x, y, z) spans [x, x + 1) …)
fn velocity_at(at: vec3<f32>) -> vec3<f32> {
    return vec3<f32>(
        sample(0u, at - vec3<f32>(0.0, 0.5, 0.5)),
        sample(1u, at - vec3<f32>(0.5, 0.0, 0.5)),
        sample(2u, at - vec3<f32>(0.5, 0.5, 0.0)),
    );
}

// The face of an axis at an index of its staggered grid, carried along: the velocity found
// where the flow through it came from
// The air along the floor is slowed by it: the shear ½·C_f·ρ·|u|·u spread over the cell's
// height, taken implicitly
fn trace(axis: u32, index: vec3<u32>) -> f32 {
    var position = vec3<f32>(index) + 0.5;
    position[axis] -= 0.5;
    let velocity = velocity_at(position);
    let carried = sample(axis, vec3<f32>(index) - velocity * (p.dt / p.cell_size));
    if (axis == 1u || index.y != 0u) {
        return carried;
    }
    let rub = 0.5 * p.ground_drag * length(velocity.xz) / p.cell_size;
    return carried / (1.0 + p.dt * rub);
}

// The velocity carried along by itself, and the faces nothing crosses set: the floor, closed
// boundaries; an open side face carries the wind outside, which the projection corrects
@compute @workgroup_size(64)
fn advect(@builtin(global_invocation_id) id: vec3<u32>) {
    let i = id.x;
    if (i >= u32(p.cells)) {
        return;
    }
    let c = coords(i);
    let n = size();
    if (c.x + 1u == n.x) {
        set_field(F_EAST, i, side(p.wind_x));
    } else {
        set_field(F_EAST, i, trace(0u, c + vec3<u32>(1u, 0u, 0u)));
    }
    if (c.y + 1u == n.y && !top_open()) {
        set_field(F_TOP, i, 0.0);
    } else {
        set_field(F_TOP, i, trace(1u, c + vec3<u32>(0u, 1u, 0u)));
    }
    if (c.z + 1u == n.z) {
        set_field(F_NORTH, i, side(p.wind_z));
    } else {
        set_field(F_NORTH, i, trace(2u, c + vec3<u32>(0u, 0u, 1u)));
    }
    if (c.x == 0u) {
        set_field(F_WEST, i, side(p.wind_x));
    }
    if (c.z == 0u) {
        set_field(F_SOUTH, i, side(p.wind_z));
    }
}

// 1/s the flow at a point (cell units) is brought to the atmosphere's (air/step.ts absorbRate)
fn absorb_rate(at: vec3<f32>) -> f32 {
    let n = vec3<f32>(size());
    var near = 0.0;
    if (sides_open() && p.absorb_depth > 0.0) {
        var depth = min(min(at.x, n.x - at.x), min(at.z, n.z - at.z));
        if (p.absorb_round != 0) {
            depth = 0.5 * min(n.x, n.z) - length(vec2<f32>(at.x - 0.5 * n.x, at.z - 0.5 * n.z));
        }
        near = max(near, 1.0 - max(depth, 0.0) / p.absorb_depth);
    }
    if (top_open() && p.absorb_top > 0.0) {
        near = max(near, 1.0 - (n.y - at.y) / p.absorb_top);
    }
    return p.absorb_rate * near * near;
}

fn absorbed(value: f32, toward: f32, at: vec3<f32>) -> f32 {
    return toward + (value - toward) * exp(-absorb_rate(at) * p.dt);
}

// The flow near the open boundary brought toward the atmosphere's (the wind along the ground,
// at rest upward), ahead of the projection
@compute @workgroup_size(64)
fn absorb(@builtin(global_invocation_id) id: vec3<u32>) {
    let i = id.x;
    if (i >= u32(p.cells) || closed() || p.absorb_rate <= 0.0) {
        return;
    }
    let c = vec3<f32>(coords(i));
    set_field(F_EAST, i, absorbed(field(F_EAST, i), p.wind_x, c + vec3<f32>(1.0, 0.5, 0.5)));
    set_field(F_TOP, i, absorbed(field(F_TOP, i), 0.0, c + vec3<f32>(0.5, 1.0, 0.5)));
    set_field(F_NORTH, i, absorbed(field(F_NORTH, i), p.wind_z, c + vec3<f32>(0.5, 0.5, 1.0)));
    if (c.x == 0.0) {
        set_field(F_WEST, i, absorbed(field(F_WEST, i), p.wind_x, c + vec3<f32>(0.0, 0.5, 0.5)));
    }
    if (c.z == 0.0) {
        set_field(F_SOUTH, i, absorbed(field(F_SOUTH, i), p.wind_z, c + vec3<f32>(0.5, 0.5, 0.0)));
    }
}

// The right side of the pressure equation: ∇·u* less the expansion the cell asks for
@compute @workgroup_size(64)
fn divergence(@builtin(global_invocation_id) id: vec3<u32>) {
    let i = id.x;
    if (i >= u32(p.cells)) {
        return;
    }
    var div = 0.0;
    for (var k = 0u; k < 6u; k++) {
        let f = face(i, k);
        div += f.sign * f.velocity;
    }
    var rhs = div / p.cell_size - expansion(i);
    if (closed()) {
        rhs += field(F_REDUCE, 1u);
    }
    set_field(F_RHS, i, rhs);
}

// A red or black half-sweep of successive over-relaxation: the cells of one colour read only
// the other colour's φ, so the half-sweep's threads never read what another writes
fn relax(i: u32, colour: u32) {
    let c = coords(i);
    if (((c.x + c.y + c.z) & 1u) != colour) {
        return;
    }
    var sum = 0.0;
    var diagonal = 0.0;
    for (var k = 0u; k < 6u; k++) {
        let f = face(i, k);
        if (f.across == NONE) {
            continue;
        }
        diagonal += 1.0;
        if (f.across >= 0) {
            sum += field(F_PHI, u32(f.across));
        }
    }
    if (diagonal == 0.0) {
        return;
    }
    let phi = field(F_PHI, i);
    let solved = (sum - p.cell_size * p.cell_size * field(F_RHS, i)) / diagonal;
    set_field(F_PHI, i, phi + SOR * (solved - phi));
}

@compute @workgroup_size(64)
fn relax_red(@builtin(global_invocation_id) id: vec3<u32>) {
    if (id.x < u32(p.cells)) {
        relax(id.x, 0u);
    }
}

@compute @workgroup_size(64)
fn relax_black(@builtin(global_invocation_id) id: vec3<u32>) {
    if (id.x < u32(p.cells)) {
        relax(id.x, 1u);
    }
}

fn phi_across(across: i32) -> f32 {
    return select(0.0, field(F_PHI, u32(max(across, 0))), across >= 0);
}

// u = u* − ∇φ on the faces the cell holds; the atmosphere beyond an open face is at φ = 0
@compute @workgroup_size(64)
fn gradient(@builtin(global_invocation_id) id: vec3<u32>) {
    let i = id.x;
    if (i >= u32(p.cells)) {
        return;
    }
    let c = coords(i);
    let phi = field(F_PHI, i);
    let h = p.cell_size;
    let east = face(i, 0u);
    if (east.across != NONE) {
        add_field(F_EAST, i, -(phi_across(east.across) - phi) / h);
    }
    let top = face(i, 2u);
    if (top.across != NONE) {
        add_field(F_TOP, i, -(phi_across(top.across) - phi) / h);
    }
    let north = face(i, 4u);
    if (north.across != NONE) {
        add_field(F_NORTH, i, -(phi_across(north.across) - phi) / h);
    }
    if (c.x == 0u && sides_open()) {
        add_field(F_WEST, i, -phi / h);
    }
    if (c.z == 0u && sides_open()) {
        add_field(F_SOUTH, i, -phi / h);
    }
}

// ---- What keeps a cell from emptying (air/step.ts `fillVoids`) ----------------------------

fn held_before(i: u32) -> f32 {
    var mass = 0.0;
    for (var s = 0u; s < GASES; s++) {
        mass += field(F_OLD0 + s, i);
    }
    return mass;
}

// What a cell lacks below the floor pressure, kg, as air of the atmosphere's
fn lacking(i: u32, atmosphere: f32) -> f32 {
    let floor_pressure = THIN * p.reservoir_pressure;
    // A cell lacks at most all the air of the floor
    let pressure = max(field(F_PRESSURE, i), 0.0);
    if (!(pressure < floor_pressure)) {
        return 0.0;
    }
    return (floor_pressure - pressure) / p.reservoir_pressure * atmosphere * volume();
}

// What cell `i` gives one at a lower pressure, kg at its own temperature, before the two are
// halfway to each other
fn spare(i: u32, to: u32) -> f32 {
    let pressure = field(F_PRESSURE, i);
    let other = max(field(F_PRESSURE, to), 0.0);
    if (!(pressure > other)) {
        return 0.0;
    }
    return held_before(i) * (pressure - other) / (2.0 * pressure);
}

// The droplets `share` m³ of the atmosphere bring into cell i through an open face, booked as
// crossing the boundary
fn atmosphere_drops(i: u32, share: f32) {
    if (!HAS_VAPOUR) {
        return;
    }
    let drops = p.reservoir_drops * share;
    let wet = p.reservoir_drop_heat * share;
    add_field(F_DROPS, i, drops);
    add_field(F_DROP_HEAT, i, wet);
    add_field(F_EDGE0 + VAPOUR, i, drops);
    add_field(F_EDGE_HEAT, i, wet);
}

// A cell whose pressure has fallen below THIN of the atmosphere's draws air in from the cells
// around it at once, each at a higher pressure giving at its own content at most a sixth of what
// would bring the two halfway to each other (the atmosphere through an open face, without
// bound). Each cell books its own side of every face,
// from the copy `keep` took and the pressures `settle` left, so the two sides agree.
@compute @workgroup_size(64)
fn fill(@builtin(global_invocation_id) id: vec3<u32>) {
    let i = id.x;
    if (i >= u32(p.cells)) {
        return;
    }
    var atmosphere = 0.0;
    for (var s = 0u; s < GASES; s++) {
        atmosphere += reservoir(s);
    }
    let own_lack = lacking(i, atmosphere);
    for (var k = 0u; k < 6u; k++) {
        let f = face(i, k);
        if (f.across == NONE) {
            continue;
        }
        if (f.across == OUTSIDE) {
            if (own_lack > 0.0 && atmosphere > 0.0) {
                let moved = own_lack / 6.0;
                for (var s = 0u; s < GASES; s++) {
                    let mass = reservoir(s) / atmosphere * moved;
                    add_field(F_MASS0 + s, i, mass);
                    add_field(F_EDGE0 + s, i, mass);
                }
                let heat = p.reservoir_heat / atmosphere * moved;
                add_field(F_HEAT, i, heat);
                add_field(F_EDGE_HEAT, i, heat);
                atmosphere_drops(i, moved / atmosphere);
            }
            continue;
        }
        let other = u32(f.across);
        // Into this cell at the other's content, or out of it at its own
        var donor = other;
        var share = 0.0;
        var sign = 1.0;
        let given = spare(other, i);
        if (own_lack > 0.0 && given > 0.0) {
            share = min(own_lack, given) / 6.0 / held_before(other);
        } else {
            let asked = lacking(other, atmosphere);
            let own_spare = spare(i, other);
            if (asked > 0.0 && own_spare > 0.0) {
                donor = i;
                share = min(asked, own_spare) / 6.0 / held_before(i);
                sign = -1.0;
            }
        }
        if (!(share > 0.0)) {
            continue;
        }
        for (var s = 0u; s < GASES; s++) {
            add_field(F_MASS0 + s, i, sign * field(F_OLD0 + s, donor) * share);
        }
        add_field(F_HEAT, i, sign * field(F_OLD_HEAT, donor) * share);
        add_field(F_DROPS, i, sign * field(F_OLD_DROPS, donor) * share);
        add_field(F_DROP_HEAT, i, sign * field(F_OLD_DROP_HEAT, donor) * share);
    }
}

// ---- What the flow carries ----------------------------------------------------------------

// The share of what each face of a cell would sweep out that it may take: no cell gives more
// than `DRAIN` of what it holds in a transport sub-step, all its takers cut by one factor
@compute @workgroup_size(64)
fn limit(@builtin(global_invocation_id) id: vec3<u32>) {
    let i = id.x;
    if (i >= u32(p.cells)) {
        return;
    }
    let step = p.dt / f32(TRANSPORT_STEPS);
    var swept = 0.0;
    for (var k = 0u; k < 6u; k++) {
        let f = face(i, k);
        if (f.across != NONE && f.velocity * f.sign > 0.0) {
            swept += abs(f.velocity) * p.cell_size * p.cell_size * step;
        }
    }
    let most = DRAIN * volume();
    set_field(F_LIMIT, i, select(1.0, most / swept, swept > most));
}

@compute @workgroup_size(64)
fn keep(@builtin(global_invocation_id) id: vec3<u32>) {
    let i = id.x;
    if (i >= u32(p.cells)) {
        return;
    }
    for (var s = 0u; s < GASES; s++) {
        set_field(F_OLD0 + s, i, field(F_MASS0 + s, i));
    }
    set_field(F_OLD_HEAT, i, field(F_HEAT, i));
    set_field(F_OLD_DROPS, i, field(F_DROPS, i));
    set_field(F_OLD_DROP_HEAT, i, field(F_DROP_HEAT, i));
}

// A transport sub-step: each face carries the volume its velocity sweeps, at the content of
// the cell it comes from (the atmosphere's through an open face, which brings no droplets);
// what crosses the boundary is summed into the `edge` fields
@compute @workgroup_size(64)
fn transport(@builtin(global_invocation_id) id: vec3<u32>) {
    let i = id.x;
    if (i >= u32(p.cells)) {
        return;
    }
    let area = p.cell_size * p.cell_size;
    let step = p.dt / f32(TRANSPORT_STEPS);
    let v = volume();
    for (var k = 0u; k < 6u; k++) {
        let f = face(i, k);
        if (f.across == NONE || f.velocity == 0.0) {
            continue;
        }
        let swept = abs(f.velocity) * area * step;
        let outgoing = f.velocity * f.sign > 0.0;
        // What the face sweeps, as far as the cell it comes from may give
        var share = swept;
        if (outgoing) {
            share *= field(F_LIMIT, i);
        } else if (f.across >= 0) {
            share *= field(F_LIMIT, u32(f.across));
        }
        if (outgoing) {
            let part = share / v;
            for (var s = 0u; s < GASES; s++) {
                let mass = field(F_OLD0 + s, i) * part;
                add_field(F_MASS0 + s, i, -mass);
                if (f.across == OUTSIDE) {
                    add_field(F_EDGE0 + s, i, -mass);
                }
            }
            let heat = field(F_OLD_HEAT, i) * part;
            let drops = field(F_OLD_DROPS, i) * part;
            let wet = field(F_OLD_DROP_HEAT, i) * part;
            add_field(F_HEAT, i, -heat);
            add_field(F_DROPS, i, -drops);
            add_field(F_DROP_HEAT, i, -wet);
            if (f.across == OUTSIDE) {
                add_field(F_EDGE_HEAT, i, -heat - wet);
                if (HAS_VAPOUR) {
                    add_field(F_EDGE0 + VAPOUR, i, -drops);
                }
            }
        } else if (f.across == OUTSIDE) {
            for (var s = 0u; s < GASES; s++) {
                let mass = reservoir(s) * share;
                add_field(F_MASS0 + s, i, mass);
                add_field(F_EDGE0 + s, i, mass);
            }
            add_field(F_HEAT, i, p.reservoir_heat * share);
            add_field(F_EDGE_HEAT, i, p.reservoir_heat * share);
            atmosphere_drops(i, share);
        } else {
            let donor = u32(f.across);
            let part = share / v;
            for (var s = 0u; s < GASES; s++) {
                add_field(F_MASS0 + s, i, field(F_OLD0 + s, donor) * part);
            }
            add_field(F_HEAT, i, field(F_OLD_HEAT, donor) * part);
            add_field(F_DROPS, i, field(F_OLD_DROPS, donor) * part);
            add_field(F_DROP_HEAT, i, field(F_OLD_DROP_HEAT, donor) * part);
        }
    }
}

// Droplets fall at the settling speed: each cell gives the one below the share that falls out
// of it over the step; the lowest give theirs to the ground, summed into `fallen`
@compute @workgroup_size(64)
fn rain(@builtin(global_invocation_id) id: vec3<u32>) {
    let i = id.x;
    if (i >= u32(p.cells)) {
        return;
    }
    let share = min(1.0, p.settling * p.dt / p.cell_size);
    if (!(share > 0.0)) {
        return;
    }
    let c = coords(i);
    let n = size();
    var drops = field(F_OLD_DROPS, i) * share;
    var wet = field(F_OLD_DROP_HEAT, i) * share;
    add_field(F_DROPS, i, -drops);
    add_field(F_DROP_HEAT, i, -wet);
    if (c.y == 0u) {
        add_field(F_FALLEN, i, drops);
        add_field(F_FALLEN_HEAT, i, wet);
    }
    if (c.y + 1u < n.y) {
        add_field(F_DROPS, i, field(F_OLD_DROPS, i + n.x) * share);
        add_field(F_DROP_HEAT, i, field(F_OLD_DROP_HEAT, i + n.x) * share);
    }
}

// The mixing below the grid's scale: each gas down its own concentration, carrying its
// enthalpy at the temperature of the side it leaves, and heat down the temperature, with one
// diffusivity; an open face mixes with the atmosphere
@compute @workgroup_size(64)
fn diffuse(@builtin(global_invocation_id) id: vec3<u32>) {
    let i = id.x;
    if (i >= u32(p.cells)) {
        return;
    }
    if (!(p.diffusivity > 0.0)) {
        return;
    }
    let temperature = field(F_TEMPERATURE, i);
    if (!(temperature > 0.0)) {
        return;
    }
    let v = volume();
    let reach = p.diffusivity * p.dt * p.cell_size;
    let capacity = field(F_CAPACITY, i) / v;
    for (var k = 0u; k < 6u; k++) {
        let f = face(i, k);
        if (f.across == NONE) {
            continue;
        }
        let outside = f.across == OUTSIDE;
        let other = u32(max(f.across, 0));
        let across = select(field(F_TEMPERATURE, other), p.reservoir_temperature, outside);
        if (!(across > 0.0)) {
            continue;
        }
        // Out of this cell into the other side
        var moved = 0.0;
        for (var s = 0u; s < GASES; s++) {
            let here = field(F_OLD0 + s, i) / v;
            let there = select(field(F_OLD0 + s, other) / v, reservoir(s), outside);
            let mass = reach * (here - there);
            if (mass == 0.0) {
                continue;
            }
            let source = select(across, temperature, mass > 0.0);
            moved += mass * GAS_CP[s] * (source - p.reference);
            add_field(F_MASS0 + s, i, -mass);
            if (outside) {
                add_field(F_EDGE0 + s, i, -mass);
            }
        }
        let capacity_across = select(field(F_CAPACITY, other) / v, p.reservoir_capacity, outside);
        // Two half cells in series: the harmonic mean of their heat capacities
        if (capacity > 0.0 && capacity_across > 0.0) {
            moved += reach * 2.0 * capacity * capacity_across / (capacity + capacity_across)
                * (temperature - across);
        }
        add_field(F_HEAT, i, -moved);
        if (outside) {
            add_field(F_EDGE_HEAT, i, -moved);
        }
    }
}

// ---- The window moves ---------------------------------------------------------------------

fn wrapped(value: i32, n: u32) -> u32 {
    let m = i32(n);
    return u32(((value % m) + m) % m);
}

// The window moves by (shift_x, shift_z) cells along the ground (the twin of `air/window.ts`):
// a cell takes every field of the cell that lay where it now lies, so the air stays where it is
// in the world. A cell the window came to cover starts as the atmosphere at the wind's velocity.
// It also closes the books of one cell the window left behind (the cell it would be were the
// grid a ring, which pairs each with one): what that cell held went out through the boundary,
// and the sums it was owed since the last read are settled there with it.
@compute @workgroup_size(64)
fn shift(@builtin(global_invocation_id) id: vec3<u32>) {
    let i = id.x;
    if (i >= u32(p.cells)) {
        return;
    }
    let c = coords(i);
    let n = size();
    let sx = i32(c.x) + p.shift_x;
    let sz = i32(c.z) + p.shift_z;
    let x_inside = sx >= 0 && sx < i32(n.x);
    let z_inside = sz >= 0 && sz < i32(n.z);
    if (x_inside && z_inside) {
        let j = cell_at(u32(sx), c.y, u32(sz));
        for (var f = 0u; f < FIELD_COUNT; f++) {
            set_field(f, i, kept_field(f, j));
        }
        if (c.x == 0u && sx > 0) {
            set_field(F_WEST, i, kept_field(F_EAST, j - 1u));
        }
        if (c.z == 0u && sz > 0) {
            set_field(F_SOUTH, i, kept_field(F_NORTH, j - n.x * n.y));
        }
        return;
    }
    let j = cell_at(wrapped(sx, n.x), c.y, wrapped(sz, n.z));
    for (var f = 0u; f < FIELD_COUNT; f++) {
        set_field(f, i, 0.0);
    }
    let v = volume();
    var heat = kept_field(F_EDGE_HEAT, j) + (p.reservoir_heat + p.reservoir_drop_heat) * v
        - kept_field(F_HEAT, j) - kept_field(F_DROP_HEAT, j) - kept_field(F_FALLEN_HEAT, j)
        + kept_field(F_TIE_HEAT, j);
    for (var s = 0u; s < GASES; s++) {
        let fresh = reservoir(s) * v;
        set_field(F_MASS0 + s, i, fresh);
        var edge = kept_field(F_EDGE0 + s, j) + fresh - kept_field(F_MASS0 + s, j)
            - kept_field(F_DRAWN0 + s, j);
        if (HAS_VAPOUR && s == VAPOUR) {
            edge += p.reservoir_drops * v - kept_field(F_DROPS, j) - kept_field(F_FALLEN, j);
        }
        set_field(F_EDGE0 + s, i, edge);
        set_field(F_SHORT0 + s, i, kept_field(F_SHORT0 + s, j));
        heat -= kept_field(F_DRAWN_HEAT0 + s, j);
    }
    set_field(F_EDGE_HEAT, i, heat);
    set_field(F_HEAT, i, p.reservoir_heat * v);
    if (HAS_VAPOUR) {
        set_field(F_DROPS, i, p.reservoir_drops * v);
        set_field(F_DROP_HEAT, i, p.reservoir_drop_heat * v);
    }
    // The face it shares with a cell that stayed is that cell's
    var east = p.wind_x;
    if (sx == -1 && z_inside) {
        east = kept_field(F_WEST, cell_at(0u, c.y, u32(sz)));
    }
    var north = p.wind_z;
    if (sz == -1 && x_inside) {
        north = kept_field(F_SOUTH, cell_at(u32(sx), c.y, 0u));
    }
    set_field(F_EAST, i, east);
    set_field(F_NORTH, i, north);
    if (c.x == 0u) {
        set_field(F_WEST, i, p.wind_x);
    }
    if (c.z == 0u) {
        set_field(F_SOUTH, i, p.wind_z);
    }
}
