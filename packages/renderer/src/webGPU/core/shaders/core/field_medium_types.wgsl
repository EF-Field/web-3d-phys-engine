// One medium drawn from a field simulation's cells (renderer/passes/FieldMediumStage.ts): the
// grid's matter, and beyond the grid the same matter as the air around holds it, in the layer
// from the grid's floor to its top.

struct FieldMedium {
    // Clip space to world: the frame camera's inverse view-projection
    inv_view_proj: mat4x4<f32>,
    // xyz: the camera, world units; w: the frame's index
    camera: vec4<f32>,
    // xyz: the grid's low corner, world units; w: a cell's edge, world units
    origin: vec4<f32>,
    // xyz: cells by axis; w: cells in all
    dims: vec4<u32>,
    // Where in the state each field begins (in floats): x the suspended matter (kg a cell), yzw
    // the flow's x, y, z (m/s) at the cell's +x, +y, +z faces; 0xffffffff for none
    offsets: vec4<u32>,
    // x: 1/m of extinction per kg/m³ (the mass extinction), y: the share of the extinction that
    // scatters, z: world units a metre, w: the simulation's time, s
    optics: vec4<f32>,
    // x: 1/m of extinction beyond the grid; y: m³ a cell holds; zw: the march target's size
    around: vec4<f32>,
    // xyz: toward the key light, a unit vector
    light: vec4<f32>,
}
