// The ground surface's step (surface/step.ts is the reference, law for law) as kernels over its
// cells. Enthalpy is counted from the layer's liquid at its melting point, and the ground's
// heat from the ground at that temperature: against totals counted from 0 K an f32 would lose
// a sub-step's flows.

const STEFAN_BOLTZMANN: f32 = 5.670374419e-8;
const STANDARD_PRESSURE: f32 = 101325.0;
// A cell gives up this share of what it holds at most, so that the rounded volumes of its four
// faces cannot sum past what is there
const DRAIN: f32 = 0.999999;

fn cell_area() -> f32 {
    return p.cell_size * p.cell_size;
}

fn liquid_volume(i: u32) -> f32 {
    return field(F_LIQUID, i) / p.density_liquid;
}

fn solid_volume(i: u32) -> f32 {
    return field(F_SOLID, i) / p.density_solid;
}

// The bed the liquid flows over: the ground and the solid frozen onto it
fn bed(i: u32) -> f32 {
    return field(F_TERRAIN, i) + solid_volume(i) / cell_area();
}

// The depth of liquid free to flow: what stands above the film the surface holds
fn free_depth(i: u32) -> f32 {
    return max(0.0, liquid_volume(i) / cell_area() - p.film);
}

// J/kg of the vapour at a temperature
fn gas_heat(temperature: f32) -> f32 {
    return p.cp_liquid * (p.boil - p.melt) + p.vaporization + p.cp_gas * (temperature - p.boil);
}

// J/kg of the substance in the phase stable at a temperature
fn stable_heat(temperature: f32) -> f32 {
    if (temperature <= p.melt) {
        return p.cp_solid * (temperature - p.melt) - p.fusion;
    }
    if (temperature <= p.boil) {
        return p.cp_liquid * (temperature - p.melt);
    }
    return gas_heat(temperature);
}

// kg/(m²·s) of vapour leaving a surface at a temperature; negative when the air's condenses
fn vapor_flux(temperature: f32) -> f32 {
    let saturated = min(
        STANDARD_PRESSURE * exp(-p.vapor_slope * (1.0 / temperature - 1.0 / p.boil)),
        p.pressure,
    );
    return p.transfer * (saturated * p.molar_over_r / temperature - p.vapor_density);
}

// W/K across a face of the layer on a cell: its conductivity times its thickness
fn layer_conductance(i: u32) -> f32 {
    return (liquid_volume(i) * p.conductivity_liquid + solid_volume(i) * p.conductivity_solid) /
        cell_area();
}

fn face_conductance(a: f32, b: f32) -> f32 {
    let sum = a + b;
    if (sum > 0.0) {
        return 2.0 * a * b / sum;
    }
    return 0.0;
}

// What the owner did to the cell since the last frame: `add_mass` kg and `add_heat` J, on a
// copy some frames old in which the layer went from `from` to `toward` J/kg. The layer here may
// have moved on since, so the change is taken as far as the layer here can follow it and the
// ground makes up the rest: what leaves takes this layer's own heat with it, a cell gives no
// more than it holds (`short`), and the heat beyond what came and went with the mass moves the
// layer toward where the copy's ended, never past it. On a layer that is the copy's, this is
// the change itself.
@compute @workgroup_size(64)
fn deposit(@builtin(global_invocation_id) id: vec3<u32>) {
    let i = id.x;
    if (i >= u32(p.cells)) {
        return;
    }
    let change = field(F_ADD_MASS, i);
    let toward = field(F_TOWARD, i);
    var mass = field(F_MASS, i);
    var heat = field(F_HEAT, i);
    var ground = field(F_GROUND, i) + field(F_ADD_GROUND, i);
    var rest = field(F_ADD_HEAT, i);
    if (change < 0.0) {
        let taken = min(-change, mass);
        var given = 0.0;
        if (mass > 0.0) {
            given = heat * taken / mass;
        }
        // The taker was handed the copy's heat for all of it
        let handed = -change * field(F_FROM, i);
        mass -= taken;
        heat -= given;
        ground += given - handed;
        rest += handed;
        add_field(F_SHORT, i, -change - taken);
    } else if (change > 0.0) {
        mass += change;
        heat += change * toward;
        rest -= change * toward;
    }
    var followed = 0.0;
    if (mass > 0.0) {
        let room = toward * mass - heat;
        if (rest < 0.0) {
            followed = max(rest, min(room, 0.0));
        } else {
            followed = min(rest, max(room, 0.0));
        }
    }
    set_field(F_MASS, i, mass);
    set_field(F_HEAT, i, heat + followed);
    set_field(F_GROUND, i, ground + rest - followed);
    set_field(F_ADD_MASS, i, 0.0);
    set_field(F_ADD_HEAT, i, 0.0);
    set_field(F_ADD_GROUND, i, 0.0);
}

// Temperature, phase split and cover of the cell from its mass and heat (settleSurface)
@compute @workgroup_size(64)
fn settle(@builtin(global_invocation_id) id: vec3<u32>) {
    let i = id.x;
    if (i >= u32(p.cells)) {
        return;
    }
    var mass = field(F_MASS, i);
    var heat = field(F_HEAT, i);
    var temperature = 0.0;
    var liquid = 0.0;
    var solid = 0.0;
    // Less than a layer (leastLayer) leaves as vapour; the ground keeps its heat
    if (mass > 0.0 && mass < p.least) {
        add_field(F_VAPOR, i, mass);
        mass = 0.0;
    }
    if (mass > 0.0) {
        let h = heat / mass;
        let boiling = p.cp_liquid * (p.boil - p.melt);
        var gas = 0.0;
        if (h <= -p.fusion) {
            temperature = p.melt + (h + p.fusion) / p.cp_solid;
            solid = mass;
        } else if (h < 0.0) {
            temperature = p.melt;
            liquid = mass * (h + p.fusion) / p.fusion;
            solid = mass - liquid;
        } else if (h <= boiling) {
            temperature = p.melt + h / p.cp_liquid;
            liquid = mass;
        } else if (h < boiling + p.vaporization) {
            temperature = p.boil;
            gas = mass * (h - boiling) / p.vaporization;
            liquid = mass - gas;
        } else {
            temperature = p.boil + (h - boiling - p.vaporization) / p.cp_gas;
            gas = mass;
        }
        // What has turned to gas is no longer on the ground
        if (gas > 0.0) {
            let carried = gas * gas_heat(temperature);
            mass = liquid;
            heat -= carried;
            add_field(F_VAPOR, i, gas);
            add_field(F_VAPOR_HEAT, i, carried);
        }
    }
    var ground = field(F_GROUND, i);
    if (!(mass > 0.0)) {
        // A cell that holds nothing has no heat: the ground it lay on takes what is left
        ground += heat;
        add_field(F_GROUND_TAKEN, i, -heat);
        mass = 0.0;
        heat = 0.0;
        temperature = 0.0;
        liquid = 0.0;
        solid = 0.0;
    }
    set_field(F_MASS, i, mass);
    set_field(F_HEAT, i, heat);
    set_field(F_GROUND, i, ground);
    set_field(F_TEMPERATURE, i, temperature);
    set_field(F_LIQUID, i, liquid);
    set_field(F_SOLID, i, solid);
    let volume = liquid / p.density_liquid + solid / p.density_solid;
    set_field(F_COVERAGE, i, min(1.0, volume / (cell_area() * p.film)));
    set_field(F_GROUND_TEMPERATURE, i, p.melt + ground / p.ground_capacity);
}

// The velocity through a face after the step: pushed by the difference of the two surfaces,
// held back by the bed, the drag taken implicitly (solver/pipes.ts faceVelocity)
fn face_velocity(velocity: f32, a: u32, b: u32) -> f32 {
    let bed_a = bed(a);
    let bed_b = bed(b);
    let surface_a = bed_a + free_depth(a);
    let surface_b = bed_b + free_depth(b);
    let depth = max(surface_a, surface_b) - max(bed_a, bed_b);
    if (!(depth > 0.0)) {
        return 0.0;
    }
    let pushed = velocity + p.dt * p.gravity * (surface_a - surface_b) / p.cell_size;
    let drag = 3.0 * p.viscosity / (depth * depth) + p.roughness * abs(velocity) / depth;
    return pushed / (1.0 + p.dt * drag);
}

// m³ the face carries: the velocity times the cross-section the giving cell has over the sill
fn face_volume(velocity: f32, a: u32, b: u32) -> f32 {
    let bed_a = bed(a);
    let bed_b = bed(b);
    var giving = bed_b + free_depth(b);
    if (velocity > 0.0) {
        giving = bed_a + free_depth(a);
    }
    return velocity * p.dt * p.cell_size * max(0.0, giving - max(bed_a, bed_b));
}

// Flow, first pass: each cell's east and north faces
@compute @workgroup_size(64)
fn faces(@builtin(global_invocation_id) id: vec3<u32>) {
    let i = id.x;
    if (i >= u32(p.cells)) {
        return;
    }
    let width = u32(p.width);
    let x = i % width;
    let y = i / width;
    var east = 0.0;
    var volume_east = 0.0;
    if (x + 1u < width) {
        east = face_velocity(field(F_EAST, i), i, i + 1u);
        volume_east = face_volume(east, i, i + 1u);
    }
    var north = 0.0;
    var volume_north = 0.0;
    if (y + 1u < u32(p.height)) {
        north = face_velocity(field(F_NORTH, i), i, i + width);
        volume_north = face_volume(north, i, i + width);
    }
    set_field(F_EAST, i, east);
    set_field(F_NORTH, i, north);
    set_field(F_VOLUME_EAST, i, volume_east);
    set_field(F_VOLUME_NORTH, i, volume_north);
}

// Flow, second pass: the share of its outflow each cell holds enough liquid for
@compute @workgroup_size(64)
fn supply(@builtin(global_invocation_id) id: vec3<u32>) {
    let i = id.x;
    if (i >= u32(p.cells)) {
        return;
    }
    let width = u32(p.width);
    var out = max(0.0, field(F_VOLUME_EAST, i)) + max(0.0, field(F_VOLUME_NORTH, i));
    if (i % width > 0u) {
        out += max(0.0, -field(F_VOLUME_EAST, i - 1u));
    }
    if (i >= width) {
        out += max(0.0, -field(F_VOLUME_NORTH, i - width));
    }
    let held = free_depth(i) * cell_area() * DRAIN;
    var share = 1.0;
    if (out > held) {
        share = held / out;
    }
    set_field(F_SUPPLY, i, share);
}

// Flow, third pass: each face scaled by the giving cell's supply
@compute @workgroup_size(64)
fn scale(@builtin(global_invocation_id) id: vec3<u32>) {
    let i = id.x;
    if (i >= u32(p.cells)) {
        return;
    }
    let width = u32(p.width);
    if (i % width + 1u < width) {
        var giver = i + 1u;
        if (field(F_VOLUME_EAST, i) > 0.0) {
            giver = i;
        }
        let share = field(F_SUPPLY, giver);
        set_field(F_VOLUME_EAST, i, field(F_VOLUME_EAST, i) * share);
        set_field(F_EAST, i, field(F_EAST, i) * share);
    }
    if (i / width + 1u < u32(p.height)) {
        var giver = i + width;
        if (field(F_VOLUME_NORTH, i) > 0.0) {
            giver = i;
        }
        let share = field(F_SUPPLY, giver);
        set_field(F_VOLUME_NORTH, i, field(F_VOLUME_NORTH, i) * share);
        set_field(F_NORTH, i, field(F_NORTH, i) * share);
    }
}

// J a face carries, signed as its volume (positive from `a` to `b`): the liquid's heat is that
// of the cell it leaves
fn carried(volume: f32, a: u32, b: u32) -> f32 {
    var giver = b;
    if (volume > 0.0) {
        giver = a;
    }
    return p.density_liquid * volume * p.cp_liquid * (field(F_TEMPERATURE, giver) - p.melt);
}

// Flow, last pass: the liquid crosses the faces and takes its heat with it
@compute @workgroup_size(64)
fn move_liquid(@builtin(global_invocation_id) id: vec3<u32>) {
    let i = id.x;
    if (i >= u32(p.cells)) {
        return;
    }
    let width = u32(p.width);
    var volume = 0.0;
    var heat = 0.0;
    let east = field(F_VOLUME_EAST, i);
    if (east != 0.0) {
        volume -= east;
        heat -= carried(east, i, i + 1u);
    }
    let north = field(F_VOLUME_NORTH, i);
    if (north != 0.0) {
        volume -= north;
        heat -= carried(north, i, i + width);
    }
    if (i % width > 0u) {
        let west = field(F_VOLUME_EAST, i - 1u);
        if (west != 0.0) {
            volume += west;
            heat += carried(west, i - 1u, i);
        }
    }
    if (i >= width) {
        let south = field(F_VOLUME_NORTH, i - width);
        if (south != 0.0) {
            volume += south;
            heat += carried(south, i - width, i);
        }
    }
    add_field(F_MASS, i, p.density_liquid * volume);
    add_field(F_HEAT, i, heat);
}

// Heat and vapour: conduction between neighbouring cells of the layer and of the ground,
// between the layer and the ground under it, convection and radiation to the air, evaporation
// and condensation (exchangePass)
@compute @workgroup_size(64)
fn exchange(@builtin(global_invocation_id) id: vec3<u32>) {
    let i = id.x;
    if (i >= u32(p.cells)) {
        return;
    }
    let width = u32(p.width);
    let x = i % width;
    let y = i / width;
    let area = cell_area();
    let wet = field(F_MASS, i) > 0.0;
    let temperature = field(F_TEMPERATURE, i);
    let ground_temperature = field(F_GROUND_TEMPERATURE, i);
    let covered = field(F_COVERAGE, i) * area;
    let conductance = layer_conductance(i);

    var lateral = 0.0;
    var ground_sum = 0.0;
    if (x > 0u) {
        let n = i - 1u;
        lateral += face_conductance(conductance, layer_conductance(n)) *
            (field(F_TEMPERATURE, n) - temperature);
        ground_sum += field(F_GROUND_TEMPERATURE, n) - ground_temperature;
    }
    if (x + 1u < width) {
        let n = i + 1u;
        lateral += face_conductance(conductance, layer_conductance(n)) *
            (field(F_TEMPERATURE, n) - temperature);
        ground_sum += field(F_GROUND_TEMPERATURE, n) - ground_temperature;
    }
    if (y > 0u) {
        let n = i - width;
        lateral += face_conductance(conductance, layer_conductance(n)) *
            (field(F_TEMPERATURE, n) - temperature);
        ground_sum += field(F_GROUND_TEMPERATURE, n) - ground_temperature;
    }
    if (y + 1u < u32(p.height)) {
        let n = i + width;
        lateral += face_conductance(conductance, layer_conductance(n)) *
            (field(F_TEMPERATURE, n) - temperature);
        ground_sum += field(F_GROUND_TEMPERATURE, n) - ground_temperature;
    }

    var d_mass = 0.0;
    var d_heat = 0.0;
    var d_ground = p.ground_conductivity * p.ground_depth * p.dt * ground_sum;
    var condensed = 0.0;
    if (wet) {
        // Half the layer's thickness and half the slab's depth in series, over what is covered
        var link = 0.0;
        let volume = liquid_volume(i) + solid_volume(i);
        if (covered > 0.0 && volume > 0.0) {
            let conductivity = conductance * area / volume;
            link = covered / (volume / covered / (2.0 * conductivity) +
                p.ground_depth / (2.0 * p.ground_conductivity));
        }
        let from_ground = link * (ground_temperature - temperature) * p.dt;
        let convected = p.convection * covered * (p.air_temperature - temperature) * p.dt;
        let radiated = p.emissivity * STEFAN_BOLTZMANN * covered *
            (pow(p.surroundings, 4.0) - pow(temperature, 4.0)) * p.dt;
        d_heat += lateral * p.dt + from_ground + convected + radiated;
        d_ground -= from_ground;
        add_field(F_GROUND_TAKEN, i, from_ground);
        add_field(F_CONVECTED, i, convected);
        add_field(F_RADIATED, i, radiated);

        let flux = vapor_flux(temperature);
        if (flux > 0.0) {
            let liquid = field(F_LIQUID, i);
            // A film thinner than a surface holds lies in patches
            let open = min(area, liquid_volume(i) / p.film);
            var left = min(flux * open * p.dt, liquid);
            // The last trace of a drying film goes at once
            if (liquid - left < p.trace) {
                left = liquid;
            }
            let taken = left * gas_heat(temperature);
            d_mass -= left;
            d_heat -= taken;
            add_field(F_VAPOR, i, left);
            add_field(F_VAPOR_HEAT, i, taken);
        } else {
            condensed = -flux * covered * p.dt;
        }
    }
    // Vapour condensing: on the layer where there is one, as dew on the bare ground elsewhere
    let on_ground = vapor_flux(ground_temperature);
    var dew = 0.0;
    if (on_ground < 0.0) {
        dew = -on_ground * (area - covered) * p.dt;
    }
    let arrived = condensed + dew;
    if (arrived > 0.0) {
        let vapor_heat = gas_heat(p.air_temperature);
        // Dew arrives on the ground as the ground finds it: the heat it gave up condensing went
        // into the ground
        let to_ground = dew * (vapor_heat - stable_heat(ground_temperature));
        d_mass += arrived;
        d_heat += arrived * vapor_heat - to_ground;
        d_ground += to_ground;
        add_field(F_GROUND_TAKEN, i, -to_ground);
        add_field(F_INTAKE, i, arrived);
        add_field(F_INTAKE_HEAT, i, arrived * vapor_heat);
    }
    add_field(F_MASS, i, d_mass);
    add_field(F_HEAT, i, d_heat);
    add_field(F_GROUND, i, d_ground);
}
