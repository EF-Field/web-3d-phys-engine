import type { GLTFModel } from '@renderer/assets/GltfModel';
import type { GeometryData } from '@renderer/geometry/GeometryFactory';
import { createGltfVertexBufferLayout } from '@renderer/webGPU/core/pipeline/vertexLayouts';

/**
 * A figure: how far a character's surface stands off the body its skeleton's characters share, by
 * part of the body ('thigh'): a grid of offsets about the bone in metres, outward, station by
 * station along it and sector by sector about it, the first facing forward, the next toward the
 * limb's own side. Left and right are one.
 */
export type FigureShape = Readonly<Record<string, { offsets: readonly number[] }>>;

/** Where one part lies on the skeleton in the bind pose. */
export interface FigurePart {
  part: string;
  start: readonly number[];
  along: readonly number[];
  length: number;
  forward: readonly number[];
  side: readonly number[];
  // On the body's middle line: either side of it is sector for sector the other
  even: boolean;
}

/**
 * The parts of a skeleton by name ('thigh.L'), and by joint the part it carries; '' is a joint
 * that keeps its shape (a hand, a foot, the head).
 */
export interface FigureGrid {
  stations: number;
  sectors: number;
  parts: Readonly<Record<string, FigurePart>>;
  joints: Readonly<Record<string, string>>;
}

/**
 * How far out a body goes on one part to have another model's outline there (a chest): a grid as a
 * figure's, finer than it, over the part of that name on the body's middle line.
 */
export interface FigureContour {
  part: string;
  stations: number;
  sectors: number;
  offsets: readonly number[];
  // How far along the part it goes at each place besides (metres, toward the part's end)
  slide?: readonly number[];
}

/** A contour a body is given: its own, and that of what is worn on it. */
export interface BodyContour {
  body: FigureContour;
  worn: FigureContour;
}

const LAYOUT = createGltfVertexBufferLayout();
const STRIDE = Number(LAYOUT.arrayStride) / 4;
const offsetOf = (location: number) =>
  Array.from(LAYOUT.attributes).find((a) => a.shaderLocation === location)!.offset / 4;
const POSITION = offsetOf(0);
const NORMAL = offsetOf(1);
const ALPHA = offsetOf(4) + 3;
const JOINTS = offsetOf(5);
const WEIGHTS = offsetOf(6);

// Less than this moves nothing one could see (metres)
const STILL = 1e-4;

/** A part to be moved, by the offset of each cell of its grid. */
interface MovedPart {
  frame: FigurePart;
  stations: number;
  sectors: number;
  offsets: readonly number[];
  slide?: readonly number[];
}

// What carries `from`'s surface to `to`'s, and on to `contour`; parts that stay are left out
function partsMoved(
  grid: FigureGrid,
  from: FigureShape | undefined,
  to: FigureShape | undefined,
  contour: FigureContour | undefined,
): Map<string, MovedPart[]> {
  const moved = new Map<string, MovedPart[]>();
  const { stations, sectors } = grid;
  for (const [name, frame] of Object.entries(grid.parts)) {
    const [a, b] = [from?.[frame.part]?.offsets, to?.[frame.part]?.offsets];
    const offsets = Array.from(
      { length: stations * sectors },
      (_, i) => (b?.[i] ?? 0) - (a?.[i] ?? 0),
    );
    if (offsets.some((offset) => Math.abs(offset) > STILL))
      moved.set(name, [{ frame, stations, sectors, offsets }]);
  }
  if (contour) {
    const frame = grid.parts[contour.part];
    if (!frame) throw new Error(`[wardrobe] no part ${contour.part} for a contour`);
    moved.set(contour.part, [...(moved.get(contour.part) ?? []), { ...contour, frame }]);
  }
  return moved;
}

// Adds to `out` how far a part moves the point (x, y, z), times `weight`
function addMove(
  { frame, stations, sectors, offsets, slide }: MovedPart,
  [x, y, z]: readonly [number, number, number],
  weight: number,
  out: [number, number, number],
): void {
  const { start, along, length, forward, side, even } = frame;
  const from = [x - start[0], y - start[1], z - start[2]];
  const distance = from[0] * along[0] + from[1] * along[1] + from[2] * along[2];
  const away = from.map((c, a) => c - along[a] * distance);
  const reach = Math.hypot(away[0], away[1], away[2]);
  if (reach < 1e-6) return;
  let angle =
    Math.atan2(
      away[0] * side[0] + away[1] * side[1] + away[2] * side[2],
      away[0] * forward[0] + away[1] * forward[1] + away[2] * forward[2],
    ) /
    (2 * Math.PI);
  if (even) angle = Math.abs(angle);
  const s = Math.min(1, Math.max(0, distance / length)) * (stations - 1);
  const r = ((angle + 1) % 1) * sectors;
  const [s0, r0] = [Math.min(stations - 2, Math.floor(s)), Math.floor(r)];
  const valueOf = (grid: readonly number[]) => {
    const at = (station: number, sector: number) => grid[station * sectors + (sector % sectors)];
    const about = (station: number) =>
      at(station, r0) + (at(station, r0 + 1) - at(station, r0)) * (r - r0);
    return about(s0) + (about(s0 + 1) - about(s0)) * (s - s0);
  };
  const offset = valueOf(offsets);
  const up = slide ? valueOf(slide) : 0;
  for (let a = 0; a < 3; a++) out[a] += ((away[a] / reach) * offset + along[a] * up) * weight;
}

// The part that moves each joint of a skin: its own, or for a joint of a garment's own the one it
// hangs on. A bone woven between two chains is outside the hierarchy: it hangs as the nearer does
function partsOfSkin(grid: FigureGrid, model: GLTFModel, skinIndex: number): string[] {
  const nodes = model.nodes ?? [];
  const parentOf = new Map<number, number>();
  nodes.forEach(({ children }, parent) => children.forEach((child) => parentOf.set(child, parent)));
  for (const { node, a, b, t } of model.derivedNodes ?? []) parentOf.set(node, t < 0.5 ? a : b);
  return model.skins![skinIndex].joints.map((joint) => {
    let at: number | undefined = joint;
    while (at !== undefined) {
      const part: string | undefined = grid.joints[nodes[at].name];
      if (part !== undefined) return part;
      at = parentOf.get(at);
    }
    return '';
  });
}

/**
 * Vertices of one mesh node of a body that lie elsewhere on one wearer: `places` a position and a
 * normal for each of `vertices`. `toned`: the vertices whose colour goes over into the wearer's
 * there, each by its `shares` (a byte): their vertex alpha is what stays of their own.
 */
export interface BodySeam {
  node: string;
  vertices: Uint32Array;
  places: Float32Array;
  toned?: Uint32Array;
  shares?: Uint8Array;
}

/** How a body ends at a head: what lies elsewhere there and its triangles under the head, a bit each. */
export type BodyEnd = BodySeam & { hides: Uint8Array };

/** A geometry with the vertices of `seam` where it has them. */
export function seamed(
  geometry: GeometryData,
  { vertices: moved, places, toned, shares }: BodySeam,
): GeometryData {
  const vertices = geometry.vertices.slice();
  moved.forEach((v, i) => {
    for (let c = 0; c < 3; c++) {
      vertices[v * STRIDE + POSITION + c] = places[i * 6 + c];
      vertices[v * STRIDE + NORMAL + c] = places[i * 6 + 3 + c];
    }
  });
  toned?.forEach((v, i) => {
    vertices[v * STRIDE + ALPHA] = 1 - (shares?.[i] ?? 0) / 255;
  });
  return { ...geometry, vertices };
}

// The way the surface faces at each vertex: the mean over the triangles that meet at its place,
// by their areas
function facings(
  vertices: Float32Array,
  indices: ArrayLike<number>,
  places: Uint32Array,
): Float32Array {
  const sums = new Float32Array(places.length * 3);
  const at = (v: number, c: number) => vertices[v * STRIDE + POSITION + c];
  for (let t = 0; t < indices.length; t += 3) {
    const [a, b, c] = [indices[t], indices[t + 1], indices[t + 2]];
    const u = [0, 1, 2].map((k) => at(b, k) - at(a, k));
    const w = [0, 1, 2].map((k) => at(c, k) - at(a, k));
    for (let k = 0; k < 3; k++) {
      const [i, j] = [(k + 1) % 3, (k + 2) % 3];
      const n = u[i] * w[j] - u[j] * w[i];
      for (const v of [a, b, c]) sums[places[v] * 3 + k] += n;
    }
  }
  for (let p = 0; p < sums.length; p += 3) {
    const length = Math.hypot(sums[p], sums[p + 1], sums[p + 2]) || 1;
    for (let k = 0; k < 3; k++) sums[p + k] /= length;
  }
  return sums;
}

// Turns the normals of `moved`, the vertices of `geometry` elsewhere, by how its surface has
// turned: what an artist set them apart from the surface by stays
function turnNormals(geometry: GeometryData, moved: Float32Array): void {
  const { vertices: own, indices, vertexCount } = geometry;
  const first = new Map<string, number>();
  const places = Uint32Array.from({ length: vertexCount }, (_, v) => {
    const base = v * STRIDE;
    // A place and the side of it: the two faces of a sheet of cloth lie in one place
    const key = [
      ...[0, 1, 2].map((c) => Math.round(own[base + POSITION + c] * 1e5)),
      ...[0, 1, 2].map((c) => Math.sign(Math.round(own[base + NORMAL + c]))),
    ].join();
    if (!first.has(key)) first.set(key, v);
    return first.get(key)!;
  });
  const [before, after] = [own, moved].map((vertices) => facings(vertices, indices, places));
  for (let v = 0; v < vertexCount; v++) {
    const base = v * STRIDE;
    if ([0, 1, 2].every((c) => own[base + POSITION + c] === moved[base + POSITION + c])) continue;
    const n = [0, 1, 2].map(
      (c) => own[base + NORMAL + c] + after[places[v] * 3 + c] - before[places[v] * 3 + c],
    );
    const length = Math.hypot(n[0], n[1], n[2]) || 1;
    for (let c = 0; c < 3; c++) moved[base + NORMAL + c] = n[c] / length;
  }
}

/**
 * The geometry of a model's instance, made on a body of figure `from`, as it is on one of `to`:
 * every vertex moved by the parts its joints are of. undefined where nothing of it moves. With a
 * `contour` it is as on that body given the contour, which turns the surface enough to be seen:
 * its normals go with it.
 */
export function refigured(
  grid: FigureGrid,
  model: GLTFModel,
  instance: number,
  from: FigureShape | undefined,
  to: FigureShape | undefined,
  contour?: FigureContour,
  geometry: GeometryData = model.meshes[model.instances[instance].meshIndex].primitives[0].geometry,
): GeometryData | undefined {
  const { skinIndex } = model.instances[instance];
  if (skinIndex === undefined || geometry.vertexFormat !== 'gltf') return undefined;
  const moved = partsMoved(grid, from, to, contour);
  if (moved.size === 0) return undefined;
  const parts = partsOfSkin(grid, model, skinIndex).map((name) => moved.get(name));
  const vertices = geometry.vertices.slice();
  const ints = new Uint32Array(vertices.buffer);
  let any = false;
  for (let v = 0; v < geometry.vertexCount; v++) {
    const base = v * STRIDE;
    const point = [0, 1, 2].map((c) => vertices[base + POSITION + c]) as [number, number, number];
    const move: [number, number, number] = [0, 0, 0];
    for (let k = 0; k < 4; k++) {
      const weight = vertices[base + WEIGHTS + k];
      const part = weight > 0 ? parts[ints[base + JOINTS + k]] : undefined;
      for (const one of part ?? []) addMove(one, point, weight, move);
    }
    if (move[0] === 0 && move[1] === 0 && move[2] === 0) continue;
    any = true;
    for (let c = 0; c < 3; c++) vertices[base + POSITION + c] += move[c];
  }
  if (!any) return undefined;
  if (contour) turnNormals(geometry, vertices);
  return { ...geometry, vertices };
}
