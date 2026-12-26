import { vec3 } from 'gl-matrix';
import type { AnimatedModel } from '../rig';
import { nodePaths, restWorldMatrices } from '../rig';
import type { BodyCapsule } from './capsules';
import type { ClothChainJson, ClothJson } from './cloth';
import type { RestSkinnedVertices } from './tips';

/** How a chain with no authored data moves. Shares are per 1/90 s, as ClothRig's. */
export interface ChainSettings {
  // Share of the way back to the animated pose
  restore: number;
  // Velocity lost
  drag: number;
  // How far a bone turns from its animated direction, in degrees: this much for each bone of the
  // chain, up to the most. A chain of two or three bones is padding or a trim that barely bends,
  // a long one a ribbon
  anglePerBone: number;
  maxAngle: number;
  radius: number; // metres
  // Share of the character's own movement and turn the chain lags behind
  worldMove: number;
  worldRotation: number;
}

/**
 * How one joint of a chain moves where the model's source says: what it gives replaces the
 * chain's own setting. A joint of a chain it says nothing of moves as the nearest joint below
 * it that it speaks of, or else above.
 */
export interface JointSettings {
  restore?: number;
  drag?: number;
  clampAngle?: number; // degrees
  radius?: number;
  worldMove?: number;
  worldRotation?: number;
  gravity?: number; // m/s², downward
}

export const DEFAULT_CHAINS: ChainSettings = {
  restore: 0.07,
  drag: 0.05,
  anglePerBone: 8,
  maxAngle: 40,
  radius: 0.01,
  worldMove: 0.2,
  worldRotation: 0.2,
};

// A joint that carries no vertex by more than this has nothing to show for moving
const MIN_WEIGHT = 0.01;
// A chain is kept out of the limbs no farther from its root than its own length and this: a limb
// that far swings into it
const REACH_MARGIN = 0.1;

function distanceToSegment(p: vec3, a: vec3, b: vec3): number {
  const ab = vec3.sub(vec3.create(), b, a);
  const ap = vec3.sub(vec3.create(), p, a);
  const length2 = vec3.dot(ab, ab);
  const t = length2 > 1e-12 ? Math.min(1, Math.max(0, vec3.dot(ap, ab) / length2)) : 0;
  return vec3.distance(ap, vec3.scale(ab, ab, t));
}

/**
 * Cloth for a model that brings no cloth data, from its skeleton: the chains of joints that hang
 * off the body's own (`body`, by joint name) and carry vertices, kept out of the `limbs` in their
 * reach. The chains off one joint of the body are one cloth, as a skirt's are: they go round it.
 * A chain is held at its first joint. A lone joint is no chain: it stays with its parent.
 */
export function skeletonCloth(
  model: AnimatedModel,
  body: (joint: string) => boolean,
  vertices: RestSkinnedVertices,
  limbs: readonly BodyCapsule[],
  settings: ChainSettings = DEFAULT_CHAINS,
  authored: (joint: string) => JointSettings | undefined = () => undefined,
): ClothJson {
  const nodes = model.nodes ?? [];
  const roots = model.roots ?? [];
  const rest = restWorldMatrices(model);
  const matrixOf = (node: number) => rest.subarray(node * 16, node * 16 + 16);
  const jointAt = (node: number) =>
    vec3.fromValues(rest[node * 16 + 12], rest[node * 16 + 13], rest[node * 16 + 14]);
  const pathOf = new Map<number, string>();
  const nodeNamed = new Map<string, number>();
  for (const [path, node] of nodePaths(nodes, roots)) {
    pathOf.set(node, path);
    nodeNamed.set(nodes[node].name, node);
  }

  // The limbs on this model's own joints of the same names
  const posed = limbs.flatMap((limb) => {
    const node = nodeNamed.get(limb.joint);
    if (node === undefined) return [];
    const end = (p: readonly [number, number, number]) =>
      vec3.transformMat4(vec3.create(), p, matrixOf(node));
    return [{ limb, path: pathOf.get(node)!, a: end(limb.a), b: end(limb.b) }];
  });

  // The joints that carry vertices, themselves or below them
  const carrying = new Set<number>();
  vertices((vNodes, vWeights) => {
    for (let k = 0; k < 4; k++) if (vWeights[k] > MIN_WEIGHT) carrying.add(vNodes[k]);
  });
  const markAbove = (node: number): boolean => {
    for (const child of nodes[node].children) if (markAbove(child)) carrying.add(node);
    return carrying.has(node);
  };
  roots.forEach(markAbove);

  interface Garment {
    nodes: string[];
    parents: number[];
    joints: JointSettings[];
    colliders: Set<number>;
  }
  const addChain = (garment: Garment, root: number) => {
    const start = garment.nodes.length;
    let bones = 0;
    let reach = 0;
    const said: (JointSettings | undefined)[] = [];
    // What the nearest joint below `node` that is spoken of moves by
    const walk = (
      node: number,
      parent: number,
      depth: number,
      length: number,
    ): JointSettings | undefined => {
      const index = garment.nodes.length;
      garment.nodes.push(pathOf.get(node)!);
      garment.parents.push(parent);
      bones = Math.max(bones, depth);
      reach = Math.max(reach, length);
      let below: JointSettings | undefined;
      for (const child of chained(node)) {
        below ??= walk(
          child,
          index,
          depth + 1,
          length + vec3.distance(jointAt(node), jointAt(child)),
        );
      }
      return (said[index - start] = authored(nodes[node].name) ?? below);
    };
    walk(root, -1, 1, 0);
    const angle = Math.min(settings.maxAngle, settings.anglePerBone * bones);
    for (let i = start; i < garment.nodes.length; i++) {
      const parent = garment.parents[i];
      const joint = said[i - start] ?? (parent < 0 ? undefined : garment.joints[parent]);
      garment.joints.push({ clampAngle: angle, ...settings, ...joint });
    }
    const origin = jointAt(root);
    posed.forEach(({ limb, a, b }, i) => {
      const gap = distanceToSegment(origin, a, b) - limb.radius;
      if (gap < reach + REACH_MARGIN) garment.colliders.add(i);
    });
  };
  // The joints below `node` that are not the body's and have something to move
  const chained = (node: number) =>
    nodes[node].children.filter((child) => carrying.has(child) && !body(nodes[child].name));

  const cloths: ClothChainJson[] = [];
  const visit = (node: number) => {
    const { name, children } = nodes[node];
    if (body(name)) {
      const garment: Garment = { nodes: [], parents: [], joints: [], colliders: new Set() };
      for (const root of chained(node)) if (chained(root).length) addChain(garment, root);
      if (garment.nodes.length) cloths.push(clothOf(name, garment));
      for (const child of children) if (body(nodes[child].name)) visit(child);
    } else {
      // A scene node above the body's joints
      children.forEach(visit);
    }
  };
  const clothOf = (name: string, garment: Garment): ClothChainJson => {
    const each = (value: (joint: Required<JointSettings>) => number) =>
      garment.joints.map((joint) => value({ gravity: 0, ...settings, clampAngle: 0, ...joint }));
    return {
      name,
      nodes: garment.nodes,
      parents: garment.parents,
      radius: each((joint) => joint.radius),
      gravity: each((joint) => joint.gravity),
      gravityDirection: [0, -1, 0],
      drag: each((joint) => joint.drag),
      worldMove: each((joint) => joint.worldMove),
      worldRotation: each((joint) => joint.worldRotation),
      maxMoveSpeed: 3,
      maxRotationSpeed: 720,
      stiffness: each(() => 1),
      clampDistance: [0.95, 1.05],
      restore: each((joint) => joint.restore),
      clampAngle: each((joint) => joint.clampAngle),
      averageRotation: true,
      collision: garment.colliders.size > 0,
      friction: 0,
      colliders: [...garment.colliders],
      resetTeleport: { distance: 1, rotation: 90 },
      blendWeight: 1,
    };
  };
  roots.forEach(visit);

  return {
    schemaVersion: 1,
    colliders: posed.map(({ limb, path }) => ({
      node: path,
      shape: 'capsule',
      a: limb.a,
      b: limb.b,
      ra: limb.radius,
      rb: limb.radius,
    })),
    cloths,
  };
}
