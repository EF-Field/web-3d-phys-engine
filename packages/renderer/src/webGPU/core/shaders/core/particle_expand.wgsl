// Particle vertex expansion: one vertex of the per-vertex shape (unit quad or particle mesh)
// placed around one particle instance, in world space — Shuriken's ParticleSystemRenderer
// geometry, which Unity builds on the CPU, done here per vertex. Needs core/uniforms.wgsl
// (MVPUniforms), core/particle_instance.wgsl, a group-1 `mvp` binding (camera with an identity
// model) and bindings/particle_bindings.wgsl.
//
// Conventions (right-handed, Y up — the cook converts Unity's left-handed data):
// - The unit quad spans [-0.5, 0.5]² in xy with +z toward the viewer; its uv has v = 0 at the
//   top edge (corner y = +0.5), the texture convention of glTF and WebGPU.
// - Rotation is in radians, applied as Unity applies Euler angles: about Z, then X, then Y
//   (R = Ry · Rx · Rz). A billboard's roll is its z.
// - Pivot is in units of the particle size and moves the shape away from the particle
//   position, which stays the center of rotation (Unity: pivot (0, 0.5) stands a quad on it).
// - Flip is the fraction of particles mirrored per axis (Unity's renderer flip); which ones is
//   decided by the particle's stable random value. A mirrored mesh changes winding, so a batch
//   that flips meshes needs a double-sided material.

const PARTICLE_MODE_BILLBOARD: i32 = 0;
const PARTICLE_MODE_STRETCHED: i32 = 1;
const PARTICLE_MODE_HORIZONTAL: i32 = 2;
const PARTICLE_MODE_VERTICAL: i32 = 3;
const PARTICLE_MODE_MESH: i32 = 4;
// A trail segment: the record is frame/types.ts TRAIL_SEGMENT, the quad's x picks the end
// (-0.5 at A, +0.5 at B) and its y the side, the quad turned about the trail to face the camera
// (view alignment) or spanning the record's width direction (local alignment)
const PARTICLE_MODE_TRAIL: i32 = 5;

const PARTICLE_ALIGN_VIEW: i32 = 0;
const PARTICLE_ALIGN_WORLD: i32 = 1;
const PARTICLE_ALIGN_LOCAL: i32 = 2;
const PARTICLE_ALIGN_FACING: i32 = 3;
const PARTICLE_ALIGN_VELOCITY: i32 = 4;

fn particle_safe_normalize(v: vec3<f32>, fallback: vec3<f32>) -> vec3<f32> {
    let len = length(v);
    return select(fallback, v / len, len > 1e-6);
}

// R = Ry · Rx · Rz (columns)
fn particle_rotation(r: vec3<f32>) -> mat3x3<f32> {
    let cx = cos(r.x);
    let sx = sin(r.x);
    let cy = cos(r.y);
    let sy = sin(r.y);
    let cz = cos(r.z);
    let sz = sin(r.z);
    let rx = mat3x3<f32>(vec3<f32>(1.0, 0.0, 0.0), vec3<f32>(0.0, cx, sx), vec3<f32>(0.0, -sx, cx));
    let ry = mat3x3<f32>(vec3<f32>(cy, 0.0, -sy), vec3<f32>(0.0, 1.0, 0.0), vec3<f32>(sy, 0.0, cy));
    let rz = mat3x3<f32>(vec3<f32>(cz, sz, 0.0), vec3<f32>(-sz, cz, 0.0), vec3<f32>(0.0, 0.0, 1.0));
    return ry * rx * rz;
}

// -1 on the axes this particle is mirrored on. Three decorrelated draws from one stable value.
fn particle_flip_sign(random: f32, flip: vec3<f32>) -> vec3<f32> {
    let draws = fract(vec3<f32>(random) * vec3<f32>(17.0, 31.0, 59.0));
    return select(vec3<f32>(1.0), vec3<f32>(-1.0), draws < flip);
}

// The frame a shape is laid out in: columns = the shape's x, y and z (z faces the viewer for
// a quad) in world space.
fn particle_alignment_basis(alignment: i32, position: vec3<f32>, velocity: vec3<f32>) -> mat3x3<f32> {
    let toward_viewer = -mvp.camera_forward;
    if (alignment == PARTICLE_ALIGN_WORLD) {
        return mat3x3<f32>(vec3<f32>(1.0, 0.0, 0.0), vec3<f32>(0.0, 1.0, 0.0), vec3<f32>(0.0, 0.0, 1.0));
    }
    if (alignment == PARTICLE_ALIGN_LOCAL) {
        // Orientation only: the simulation has already applied the system's scaling to size
        let m = particle_batch.world_matrix;
        return mat3x3<f32>(
            particle_safe_normalize(m[0].xyz, vec3<f32>(1.0, 0.0, 0.0)),
            particle_safe_normalize(m[1].xyz, vec3<f32>(0.0, 1.0, 0.0)),
            particle_safe_normalize(m[2].xyz, vec3<f32>(0.0, 0.0, 1.0)),
        );
    }
    if (alignment == PARTICLE_ALIGN_FACING) {
        // Toward the camera position rather than parallel to the image plane
        let n = particle_safe_normalize(mvp.camera_pos - position, toward_viewer);
        let right = particle_safe_normalize(cross(mvp.camera_up, n), mvp.camera_right);
        return mat3x3<f32>(right, cross(n, right), n);
    }
    if (alignment == PARTICLE_ALIGN_VELOCITY) {
        // The shape's z along the direction of travel, kept upright about world Y
        let n = particle_safe_normalize(velocity, toward_viewer);
        let right = particle_safe_normalize(cross(vec3<f32>(0.0, 1.0, 0.0), n), vec3<f32>(1.0, 0.0, 0.0));
        return mat3x3<f32>(right, cross(n, right), n);
    }
    return mat3x3<f32>(mvp.camera_right, mvp.camera_up, toward_viewer);
}

// Texture-sheet cell of a (wrapped) frame index, counted row by row from the top-left
fn particle_sheet_cell(index: f32, tiles: vec2<f32>) -> vec2<f32> {
    let frame_count = tiles.x * tiles.y;
    let wrapped = index - frame_count * floor((index + 0.5) / frame_count);
    let row = floor((wrapped + 0.5) / tiles.x);
    return vec2<f32>(wrapped - row * tiles.x, row);
}

// A billboard's size held within the batch's screen-size bounds: its larger side scaled into
// [min, max] fractions of the viewport's larger extent at the particle's depth, the aspect kept.
// The larger extent, not the height: effects author full-screen backdrops as a billboard with
// min size 1, which must cover a landscape viewport edge to edge.
fn particle_screen_clamp(size: vec2<f32>, position: vec3<f32>) -> vec2<f32> {
    let bounds = particle_batch.screen_size;
    let major = max(abs(size.x), abs(size.y));
    if (bounds.z == 0.0 || major <= 0.0) {
        return size;
    }
    let p = mvp.projection_matrix;
    // Perspective: the view extent grows with depth; orthographic: it is fixed
    let depth = max(dot(position - mvp.camera_pos, mvp.camera_forward), 0.0);
    let view_height = select(2.0 / p[1][1], 2.0 * depth / p[1][1], p[2][3] != 0.0);
    let view_extent = view_height * max(1.0, p[1][1] / p[0][0]);
    let clamped = clamp(major, bounds.x * view_extent, max(bounds.x, bounds.y) * view_extent);
    return size * (clamped / major);
}

fn particle_expand(input: ParticleVertexInput) -> ParticleVertex {
    let mode = i32(round(particle_batch.pivot_mode.w));
    let alignment = i32(round(particle_batch.flip_alignment.w));
    let pivot = particle_batch.pivot_mode.xyz;
    let flip_sign = particle_flip_sign(input.inst_random, particle_batch.flip_alignment.xyz);
    let size = input.inst_size;
    let to_viewer = particle_safe_normalize(mvp.camera_pos - input.inst_position, -mvp.camera_forward);

    var offset: vec3<f32>;
    var normal: vec3<f32>;
    // Along a trail segment: 0 at its start, 1 at its end
    let trail_t = input.position.x + 0.5;

    if (mode == PARTICLE_MODE_TRAIL) {
        let point = mix(input.inst_position, input.inst_velocity, trail_t);
        let chord = particle_safe_normalize(input.inst_velocity - input.inst_position, mvp.camera_up);
        let end_direction = select(input.inst_rotation, input.inst_custom2.xyz, trail_t > 0.5);
        let width = mix(size.x, size.y, trail_t);
        if (alignment == PARTICLE_ALIGN_LOCAL) {
            // Quad y across the given width direction, the trail point `anchor` of the way over
            let side = particle_safe_normalize(end_direction, mvp.camera_up);
            offset = point - input.inst_position + side * ((input.position.y + 0.5 - size.z) * width);
            normal = particle_safe_normalize(cross(chord, side), -mvp.camera_forward);
        } else {
            let tangent = particle_safe_normalize(end_direction, chord);
            let view = particle_safe_normalize(mvp.camera_pos - point, -mvp.camera_forward);
            // Quad x along the trail, y across it, the face toward the camera
            let side = particle_safe_normalize(cross(view, tangent), mvp.camera_up);
            offset = point - input.inst_position + side * (input.position.y * width);
            normal = cross(tangent, side);
        }
    } else if (mode == PARTICLE_MODE_STRETCHED) {
        // Quad x runs along the velocity (Unity stretches the texture's horizontal axis), quad
        // y across it, turned about that axis to face the camera. Rotation does not apply.
        let speed = length(input.inst_velocity);
        let axis = particle_safe_normalize(input.inst_velocity, mvp.camera_up);
        let side = particle_safe_normalize(cross(to_viewer, axis), mvp.camera_right);
        let stretch = size.y * particle_batch.stretch_sheet.x + speed * particle_batch.stretch_sheet.y;
        let corner = input.position.xy * flip_sign.xy + pivot.xy;
        offset = axis * (corner.x * stretch) + side * (corner.y * size.x);
        normal = cross(axis, side);
    } else if (mode == PARTICLE_MODE_HORIZONTAL) {
        // Flat in the world XZ plane, facing +Y; quad y points to -Z
        let basis = mat3x3<f32>(vec3<f32>(1.0, 0.0, 0.0), vec3<f32>(0.0, 0.0, -1.0), vec3<f32>(0.0, 1.0, 0.0));
        let corner = input.position.xy * flip_sign.xy + pivot.xy;
        let local = particle_rotation(vec3<f32>(0.0, 0.0, input.inst_rotation.z)) * vec3<f32>(corner * size.xy, 0.0);
        offset = basis * local;
        normal = basis[2];
    } else if (mode == PARTICLE_MODE_VERTICAL) {
        // Upright, turned about world Y toward the camera
        let n = particle_safe_normalize(vec3<f32>(to_viewer.x, 0.0, to_viewer.z), vec3<f32>(0.0, 0.0, 1.0));
        let right = cross(vec3<f32>(0.0, 1.0, 0.0), n);
        let basis = mat3x3<f32>(right, vec3<f32>(0.0, 1.0, 0.0), n);
        let corner = input.position.xy * flip_sign.xy + pivot.xy;
        let local = particle_rotation(vec3<f32>(0.0, 0.0, input.inst_rotation.z)) * vec3<f32>(corner * size.xy, 0.0);
        offset = basis * local;
        normal = n;
    } else if (mode == PARTICLE_MODE_MESH) {
        let basis = particle_alignment_basis(alignment, input.inst_position, input.inst_velocity);
        let rotation = basis * particle_rotation(input.inst_rotation);
        offset = rotation * ((input.position * flip_sign + pivot) * size);
        normal = rotation * (input.normal * flip_sign);
    } else {
        let basis = particle_alignment_basis(alignment, input.inst_position, input.inst_velocity);
        let corner = input.position.xy * flip_sign.xy + pivot.xy;
        let quad = particle_screen_clamp(size.xy, input.inst_position);
        let local = particle_rotation(input.inst_rotation) * vec3<f32>(corner * quad, pivot.z * size.z);
        offset = basis * local;
        normal = basis * particle_rotation(input.inst_rotation)[2];
    }

    let tiles = max(particle_batch.stretch_sheet.zw, vec2<f32>(1.0));
    let frame = max(input.inst_frame, 0.0);
    let frame_index = floor(frame);

    var out: ParticleVertex;
    out.position_ws = input.inst_position + offset;
    out.normal_ws = particle_safe_normalize(normal, to_viewer);
    out.uv = (input.uv + particle_sheet_cell(frame_index, tiles)) / tiles;
    out.uv_next = (input.uv + particle_sheet_cell(frame_index + 1.0, tiles)) / tiles;
    out.frame_blend = frame - frame_index;
    out.color = input.inst_color;
    if (mode == PARTICLE_MODE_TRAIL) {
        let u = mix(input.inst_age_percent, input.inst_frame, trail_t);
        out.uv = vec2<f32>(u, 0.5 - input.position.y);
        out.uv_next = out.uv;
        out.frame_blend = 0.0;
        out.color = mix(input.inst_color, input.inst_custom1, trail_t);
    }
    return out;
}
