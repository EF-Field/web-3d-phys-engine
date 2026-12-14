// The glTF vertex layout (webGPU/core/pipeline/vertexLayouts createGltfVertexBufferLayout), in
// floats: position, normal, uv0, uv1, color, joints (zero bits), weights, tangent
export const GLTF_VERTEX_FLOATS = 26;

// GeometryData.vertexAttributes of a vertex in that layout: every attribute present
export const GLTF_VERTEX_ATTRIBUTES = 0x01 | 0x02 | 0x04 | 0x40 | 0x08 | 0x10 | 0x80;
