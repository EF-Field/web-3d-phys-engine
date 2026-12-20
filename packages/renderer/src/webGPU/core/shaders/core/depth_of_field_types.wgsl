// Packed by packDepthOfField (renderer/passes/depthOfField.ts). Distances are in world units along
// the view, radii in pixels of the half-resolution targets. A lens leaves the ranges' radii 0, a
// range the lens'.
struct DepthOfFieldParams {
    // The projection's z row, which takes a depth back to its distance along the view
    projection: vec2<f32>,
    // The distance in focus, and the radius of the circle of confusion of a point infinitely far away
    lens: vec2<f32>,
    // Where the blur towards the camera begins, how much nearer it is full, and its radius there
    near: vec3<f32>,
    // The widest radius drawn, which is the gather's reach
    reach: f32,
    // Where the blur away from the camera begins, how much further it is full, and its radius there
    far: vec3<f32>,
    // The scene color's pre-exposure
    exposure: f32,
}
