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

fn hgrp_vfx_model_matrix() -> mat4x4<f32> {
    return particle_batch.world_matrix;
}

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
        // Orientation only: the simulation has already applied the system's scaling to size.
        // Orthonormalize via Gram-Schmidt so parent shear/non-uniform scale cannot skew the frame,
        // and strip any odd reflection (det < 0) so inst_size stays the sole source of mirroring.
        let m = particle_batch.world_matrix;
        let m3 = mat3x3<f32>(m[0].xyz, m[1].xyz, m[2].xyz);
        let x_raw = select(m[0].xyz, -m[0].xyz, determinant(m3) < 0.0);
        let x = particle_safe_normalize(x_raw, vec3<f32>(1.0, 0.0, 0.0));
        let y_orth = m[1].xyz - x * dot(m[1].xyz, x);
        let y_fallback_dir = select(vec3<f32>(0.0, 1.0, 0.0), vec3<f32>(1.0, 0.0, 0.0), abs(x.y) > 0.99);
        let y_fallback = particle_safe_normalize(
            y_fallback_dir - x * dot(y_fallback_dir, x),
            vec3<f32>(0.0, 1.0, 0.0),
        );
        let y = particle_safe_normalize(y_orth, y_fallback);
        let z = cross(x, y);
        return mat3x3<f32>(x, y, z);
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

// Larger viewport span (max of width and height) in world units at the particle's depth along
// camera_forward, so a Unity minParticleSize / maxParticleSize of 1.0 covers the full screen
// across widescreen and portrait aspects without leaving side bars.
// Returns <= 0 when a perspective particle's center lies at or behind the camera plane.
fn particle_viewport_extent(pos_ws: vec3<f32>) -> f32 {
    let proj_x = abs(mvp.projection_matrix[0][0]);
    let proj_y = abs(mvp.projection_matrix[1][1]);
    let proj_min = max(min(proj_x, proj_y), 1e-5);
    let is_persp = abs(mvp.projection_matrix[3][3]) < 0.5;
    if (!is_persp) {
        return 2.0 / proj_min;
    }
    let z = dot(pos_ws - mvp.camera_pos, mvp.camera_forward);
    return select(-1.0, 2.0 * z / proj_min, z > 0.0);
}

// Clamp a signed extent magnitude into [min_extent, max_extent] without WGSL clamp() UB when
// max_extent < min_extent (e.g. authored maxParticleSize == 0.0).
fn particle_clamp_extent(val: f32, min_extent: f32, max_extent: f32) -> f32 {
    let mag = min(max(abs(val), min_extent), max_extent);
    return select(mag, -mag, val < 0.0);
}

// Uniformly clamp a billboard's xy size by its major axis into [min_extent, max_extent],
// preserving non-square 3D-start-size aspect ratios while honoring explicit max_extent == 0.
fn particle_clamp_size2(size: vec2<f32>, min_extent: f32, max_extent: f32) -> vec2<f32> {
    if (max_extent <= 0.0) {
        return vec2<f32>(0.0);
    }
    let major = max(abs(size.x), abs(size.y));
    if (major <= 1e-6) {
        return select(size, vec2<f32>(min(min_extent, max_extent)), min_extent > 0.0);
    }
    let clamped = min(max(major, min_extent), max_extent);
    return size * (clamped / major);
}

// Texture-sheet cell of a (wrapped) frame index, counted row by row from the top-left
fn particle_sheet_cell(index: f32, tiles: vec2<f32>) -> vec2<f32> {
    let frame_count = tiles.x * tiles.y;
    let wrapped = index - frame_count * floor((index + 0.5) / frame_count);
    let row = floor((wrapped + 0.5) / tiles.x);
    return vec2<f32>(wrapped - row * tiles.x, row);
}

fn particle_expand(input: ParticleVertexInput) -> ParticleVertex {
    let mode = i32(round(particle_batch.pivot_mode.w));
    let alignment = i32(round(particle_batch.flip_alignment.w));
    let pivot = particle_batch.pivot_mode.xyz;
    let flip_sign = particle_flip_sign(input.inst_random, particle_batch.flip_alignment.xyz);
    let size = input.inst_size;
    let to_viewer = particle_safe_normalize(mvp.camera_pos - input.inst_position, -mvp.camera_forward);

    let vp_extent = particle_viewport_extent(input.inst_position);
    let clamp_bounds = vp_extent > 0.0;
    let has_max_size = (u32(round(particle_batch.size_bounds_cam.w)) & 1u) != 0u;
    let min_extent = max(particle_batch.size_bounds_cam.x, 0.0) * vp_extent;
    let max_extent = select(1e30, max(particle_batch.size_bounds_cam.y, 0.0) * vp_extent, has_max_size);
    let base_tangent_w = select(-1.0, 1.0, input.tangent.w >= 0.0);

    var offset: vec3<f32>;
    var normal: vec3<f32>;
    var tangent_dir: vec3<f32> = vec3<f32>(1.0, 0.0, 0.0);
    var tangent_w: f32 = base_tangent_w;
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
            tangent_dir = chord;
        } else {
            let tangent = particle_safe_normalize(end_direction, chord);
            let view = particle_safe_normalize(mvp.camera_pos - point, -mvp.camera_forward);
            // Quad x along the trail, y across it, the face toward the camera
            let side = particle_safe_normalize(cross(view, tangent), mvp.camera_up);
            offset = point - input.inst_position + side * (input.position.y * width);
            normal = cross(tangent, side);
            tangent_dir = tangent;
        }
    } else if (mode == PARTICLE_MODE_STRETCHED) {
        // Quad x runs along the velocity (Unity stretches the texture's horizontal axis), quad
        // y across it, turned about that axis to face the camera. Rotation does not apply.
        // Unity Shuriken swaps pivot.xy & flip.xy for stretched mode: y along velocity axis,
        // x across side.
        let cam_vel = particle_batch.camera_velocity.xyz * particle_batch.size_bounds_cam.z;
        let rel_vel = input.inst_velocity - cam_vel;
        let rel_speed = length(rel_vel);
        if (rel_speed <= 1e-5) {
            // Match Unity Shuriken: zero effective velocity collapses the stretched billboard
            // instead of snapping 90 degrees upright along camera_up.
            offset = vec3<f32>(0.0);
            normal = to_viewer;
            tangent_dir = mvp.camera_right;
        } else {
            let axis = rel_vel / rel_speed;
            let side_fallback = select(mvp.camera_up, mvp.camera_right, abs(dot(axis, mvp.camera_up)) > 0.99);
            let side = particle_safe_normalize(cross(to_viewer, axis), side_fallback);
            let speed_vec = input.inst_velocity * particle_batch.stretch_sheet.y - cam_vel;
            let raw_stretch = size.y * particle_batch.stretch_sheet.x + dot(speed_vec, axis);
            let stretch = select(raw_stretch, particle_clamp_extent(raw_stretch, min_extent, max_extent), clamp_bounds);
            let width = select(size.x, particle_clamp_extent(size.x, min_extent, max_extent), clamp_bounds);
            let corner = vec2<f32>(
                input.position.x * flip_sign.y + pivot.y,
                input.position.y * flip_sign.x + pivot.x,
            );
            offset = axis * (corner.x * stretch) + side * (corner.y * width);
            normal = cross(axis, side);
            let stretch_sign = flip_sign.y * select(1.0, -1.0, stretch < 0.0);
            let width_sign = flip_sign.x * select(1.0, -1.0, width < 0.0);
            tangent_dir = axis * stretch_sign;
            tangent_w = base_tangent_w * stretch_sign * width_sign;
        }
    } else if (mode == PARTICLE_MODE_HORIZONTAL) {
        // Flat in the world XZ plane, facing +Y; quad y points to -Z
        let basis = mat3x3<f32>(vec3<f32>(1.0, 0.0, 0.0), vec3<f32>(0.0, 0.0, -1.0), vec3<f32>(0.0, 1.0, 0.0));
        let eff_size = size.xy;
        let corner = input.position.xy * flip_sign.xy + pivot.xy;
        let rot = particle_rotation(vec3<f32>(0.0, 0.0, input.inst_rotation.z));
        let frame = basis * rot;
        let local = rot * vec3<f32>(corner * eff_size, 0.0);
        offset = basis * local;
        normal = basis[2];
        let sign_x = flip_sign.x * select(1.0, -1.0, eff_size.x < 0.0);
        let sign_y = flip_sign.y * select(1.0, -1.0, eff_size.y < 0.0);
        tangent_dir = frame[0] * sign_x;
        tangent_w = base_tangent_w * sign_x * sign_y;
    } else if (mode == PARTICLE_MODE_VERTICAL) {
        // Upright, turned about world Y toward the camera
        let n = particle_safe_normalize(vec3<f32>(to_viewer.x, 0.0, to_viewer.z), vec3<f32>(0.0, 0.0, 1.0));
        let right = cross(vec3<f32>(0.0, 1.0, 0.0), n);
        let basis = mat3x3<f32>(right, vec3<f32>(0.0, 1.0, 0.0), n);
        let eff_size = size.xy;
        let corner = input.position.xy * flip_sign.xy + pivot.xy;
        let rot = particle_rotation(vec3<f32>(0.0, 0.0, input.inst_rotation.z));
        let frame = basis * rot;
        let local = rot * vec3<f32>(corner * eff_size, 0.0);
        offset = basis * local;
        normal = n;
        let sign_x = flip_sign.x * select(1.0, -1.0, eff_size.x < 0.0);
        let sign_y = flip_sign.y * select(1.0, -1.0, eff_size.y < 0.0);
        tangent_dir = frame[0] * sign_x;
        tangent_w = base_tangent_w * sign_x * sign_y;
    } else if (mode == PARTICLE_MODE_MESH) {
        let basis = particle_alignment_basis(alignment, input.inst_position, input.inst_velocity);
        let rotation = basis * particle_rotation(input.inst_rotation);
        // Preserve sign while guarding against zero scale when transforming normals by inverse-transpose.
        let safe_size = select(size, vec3<f32>(1.0), abs(size) < vec3<f32>(1e-6));
        offset = rotation * ((input.position * flip_sign + pivot) * size);
        normal = rotation * ((input.normal * flip_sign) / safe_size);
        tangent_dir = rotation * (input.tangent.xyz * flip_sign * size);
        let mesh_mirror = flip_sign.x * flip_sign.y * flip_sign.z
            * select(1.0, -1.0, size.x < 0.0)
            * select(1.0, -1.0, size.y < 0.0)
            * select(1.0, -1.0, size.z < 0.0);
        tangent_w = base_tangent_w * mesh_mirror;
    } else {
        let basis = particle_alignment_basis(alignment, input.inst_position, input.inst_velocity);
        // Only camera-facing billboards (View / Facing) clamp screen size in Unity; Local/World/Velocity keep world size.
        let clamp_camera_billboard =
            clamp_bounds && (alignment == PARTICLE_ALIGN_VIEW || alignment == PARTICLE_ALIGN_FACING);
        let eff_size = select(
            size.xy,
            particle_clamp_size2(size.xy, min_extent, max_extent),
            clamp_camera_billboard,
        );
        let corner = input.position.xy * flip_sign.xy + pivot.xy;
        let rot = particle_rotation(input.inst_rotation);
        let frame = basis * rot;
        let local = rot * vec3<f32>(corner * eff_size, pivot.z * size.z);
        offset = basis * local;
        normal = frame[2];
        let sign_x = flip_sign.x * select(1.0, -1.0, eff_size.x < 0.0);
        let sign_y = flip_sign.y * select(1.0, -1.0, eff_size.y < 0.0);
        tangent_dir = frame[0] * sign_x;
        tangent_w = base_tangent_w * sign_x * sign_y;
    }

    let tiles = max(particle_batch.stretch_sheet.zw, vec2<f32>(1.0));
    let has_sheet = tiles.x * tiles.y > 1.5;
    let frame = max(input.inst_frame, 0.0);
    let frame_index = floor(frame);

    let normal_ws = particle_safe_normalize(normal, to_viewer);
    let t_fallback_up = select(vec3<f32>(0.0, 1.0, 0.0), vec3<f32>(1.0, 0.0, 0.0), abs(normal_ws.y) > 0.99);
    let t_fallback = particle_safe_normalize(cross(t_fallback_up, normal_ws), vec3<f32>(1.0, 0.0, 0.0));

    var out: ParticleVertex;
    out.position_ws = input.inst_position + offset;
    out.normal_ws = normal_ws;
    out.tangent_ws = vec4<f32>(particle_safe_normalize(tangent_dir, t_fallback), tangent_w);
    out.uv = (input.uv + particle_sheet_cell(frame_index, tiles)) / tiles;
    // With TextureSheetAnimation enabled, UV2 carries the next sheet frame for frame blending;
    // otherwise it carries the shape's second UV channel (glTF TEXCOORD_1 on mesh particles, uv0
    // on the unit quad).
    out.uv_next = select(
        input.uv1,
        (input.uv + particle_sheet_cell(frame_index + 1.0, tiles)) / tiles,
        has_sheet,
    );
    out.frame_blend = select(0.0, frame - frame_index, has_sheet);
    out.color = input.inst_color * input.vertex_color;
    if (mode == PARTICLE_MODE_TRAIL) {
        let u = mix(input.inst_age_percent, input.inst_frame, trail_t);
        out.uv = vec2<f32>(u, 0.5 - input.position.y);
        let u2 = mix(input.inst_custom2.w, input.inst_random, trail_t);
        let has_uv2 = (u32(round(particle_batch.size_bounds_cam.w)) & 4u) != 0u;
        out.uv_next = select(out.uv, vec2<f32>(u2, 0.5 - input.position.y), has_uv2);
        out.frame_blend = 0.0;
        out.color = mix(input.inst_color, input.inst_custom1, trail_t);
    }
    return out;
}
