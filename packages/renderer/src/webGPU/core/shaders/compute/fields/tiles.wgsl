// A field simulation's state moved in and out by tiles (compute/fields/FieldStage): boxes of
// `tile` cells named by their corner cell, any cell of the grid, the packed values field-major,
// then tile by tile, then cell by cell (x fastest). A tile's cells beyond the grid read as 0 and
// are not written. `reduce` sums whole fields, one partial sum per workgroup.

struct TileParams {
    grid: vec3<i32>,
    cells: u32,
    tile: vec3<i32>,
    tiles: u32,
    fields: u32,
    groups: u32,
    pad0: u32,
    pad1: u32,
}

@group(0) @binding(0) var<uniform> t: TileParams;
@group(0) @binding(1) var<storage, read_write> state: array<f32>;
@group(0) @binding(2) var<storage, read> corners: array<i32>;
@group(0) @binding(3) var<storage, read> fields: array<u32>;
@group(0) @binding(4) var<storage, read_write> packed: array<f32>;

const TILE_WORKGROUP: u32 = 64u;
const REDUCE_WORKGROUP: u32 = 256u;

// The state index of packed element `e`, or -1 where its cell lies beyond the grid
fn tile_cell(e: u32) -> i32 {
    let size = t.tile.x * t.tile.y * t.tile.z;
    let local = i32(e % u32(size));
    let rest = e / u32(size);
    let tile = rest % t.tiles;
    let f = rest / t.tiles;
    let cell = vec3<i32>(
        corners[3u * tile] + local % t.tile.x,
        corners[3u * tile + 1u] + (local / t.tile.x) % t.tile.y,
        corners[3u * tile + 2u] + local / (t.tile.x * t.tile.y),
    );
    if (any(cell < vec3<i32>(0)) || any(cell >= t.grid)) {
        return -1;
    }
    return i32(fields[f] * t.cells) + cell.x + t.grid.x * (cell.y + t.grid.y * cell.z);
}

fn packed_count() -> u32 {
    return u32(t.tile.x * t.tile.y * t.tile.z) * t.tiles * t.fields;
}

@compute @workgroup_size(TILE_WORKGROUP)
fn gather(@builtin(global_invocation_id) id: vec3<u32>) {
    let e = id.x;
    if (e >= packed_count()) {
        return;
    }
    let i = tile_cell(e);
    packed[e] = select(0.0, state[i], i >= 0);
}

@compute @workgroup_size(TILE_WORKGROUP)
fn scatter(@builtin(global_invocation_id) id: vec3<u32>) {
    let e = id.x;
    if (e >= packed_count()) {
        return;
    }
    let i = tile_cell(e);
    if (i >= 0) {
        state[i] = packed[e];
    }
}

var<workgroup> partial: array<f32, REDUCE_WORKGROUP>;

// Workgroup (x, f) sums its cells of field `fields[f]` into `packed[f · groups + x]`
@compute @workgroup_size(REDUCE_WORKGROUP)
fn reduce(
    @builtin(workgroup_id) group: vec3<u32>,
    @builtin(local_invocation_index) lane: u32,
) {
    let cell = group.x * REDUCE_WORKGROUP + lane;
    var value = 0.0;
    if (cell < t.cells) {
        value = state[fields[group.y] * t.cells + cell];
    }
    partial[lane] = value;
    workgroupBarrier();
    for (var width = REDUCE_WORKGROUP / 2u; width > 0u; width /= 2u) {
        if (lane < width) {
            partial[lane] += partial[lane + width];
        }
        workgroupBarrier();
    }
    if (lane == 0u) {
        packed[group.y * t.groups + group.x] = partial[0];
    }
}
