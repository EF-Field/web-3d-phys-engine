import type { GLTFMaterial } from '@renderer/assets/GltfModel';
import type { ProceduralMaterial } from '@renderer/material/procedural';
import { Component } from '../../core/ecs/Component';
import type { Vec3 } from '../../types/types';
import type { RegisteredField } from '../../systems/physics/props/registeredField';

/**
 * How moving air acts on a prop: on a flat `plate` (a leaf) the air presses on its face, so a
 * gust lifts, tips and turns it; on a compact `body` it drags along the air's flow.
 */
export type RigidPropAir = 'plate' | 'body';

/**
 * A kind of loose prop: a box of its own size, weight and look. A glTF material draws the box; a
 * procedural one (a leaf) draws its shape on a square as long as the box, each prop its own seed.
 */
export interface RigidPropKind {
  id: string;
  // Metres; a plate is thinnest along y
  halfExtents: Vec3;
  // Kilograms: what a prop placed from now on weighs at the kind's size, unless it is given its own
  mass: number;
  air: RigidPropAir;
  material: GLTFMaterial | ProceduralMaterial;
}

/** One prop's starting pose, world units. */
export interface RigidProp {
  kind: number;
  position: Vec3;
  // Quaternion x, y, z, w
  rotation: [number, number, number, number];
  // What a procedural material draws this prop as (an integer; 0 when absent)
  seed?: number;
  // Times the kind's size, collider and look (1 when absent)
  scale?: number;
  // Kilograms at its kind's size, as it was last placed (the kind's when absent)
  mass?: number;
  // Not in the world yet: its body is off and it is not drawn until placed
  // (PropWorldSystem.placeProp). A kind's dormant props come after its live ones
  dormant?: boolean;
}

/**
 * How a field heaps its plates (the simulation's PropPile): cells `cellSize` world units across,
 * a plate adding its thickness times `bulk` to its heap; `highlight` tints each prop by where it
 * is (in a heap, a cluster, flying, moving, asleep).
 */
export interface PropPileSettings {
  cellSize: number;
  bulk: number;
  highlight: boolean;
}

/** Where a field's props were at the simulation's last result. */
export interface RigidPropsStats {
  piled: number;
  flying: number;
  clustered: number;
  clusters: number;
  moving: number;
  sleeping: number;
  queued: number;
  carried: number;
  packed: number;
  slow: number;
  speed: number;
}

export interface RigidPropsProps {
  // World units per metre
  unit: number;
  kinds: RigidPropKind[];
  props: RigidProp[];
}

/**
 * A field of loose props, each a dynamic rigid body in the prop simulation (PropWorldSystem) and
 * drawn as one instance batch a kind (the entity's InstanceRenderComponent, batch i drawing kind i). One entity holds them all:
 * a prop has no transform, components or identity of its own beyond its index.
 */
export class RigidPropsComponent extends Component {
  static componentName = 'RigidProps';

  unit = 1;
  kinds: RigidPropKind[] = [];
  props: RigidProp[] = [];
  // Each prop's place in its kind's batch
  slots = new Int32Array(0);
  // Whether and how the field's plates come to rest in heaps, out of the world
  pile?: PropPileSettings;
  stats: RigidPropsStats | undefined;
  // The field in the prop simulation, while it is registered there
  field: RegisteredField | undefined = undefined;

  constructor(props: RigidPropsProps) {
    super(RigidPropsComponent.componentName);
    this.assign(props);
  }

  /**
   * What a prop's pose is scaled by when drawn: its own scale, times a procedural shape's unit
   * square up to its kind's box length (a box mesh is built at its kind's size).
   */
  drawScale(index: number): number {
    const prop = this.props[index];
    const { material, halfExtents } = this.kinds[prop.kind];
    const scale = prop.scale ?? 1;
    return material.materialType === 'procedural' ? 2 * halfExtents[0] * this.unit * scale : scale;
  }

  /** How many props there are of each kind. */
  counts(): number[] {
    const counts = this.kinds.map(() => 0);
    for (const prop of this.props) counts[prop.kind]++;
    return counts;
  }

  /** How many props of each kind are in the world (not dormant). */
  liveCounts(): number[] {
    const counts = this.kinds.map(() => 0);
    for (const prop of this.props) if (!prop.dormant) counts[prop.kind]++;
    return counts;
  }

  onDetach(): void {
    this.field?.release();
    this.field = undefined;
    super.onDetach();
  }

  recreate(props: RigidPropsProps): void {
    this.reset();
    this.assign(props);
  }

  reset(): void {
    super.reset();
    this.unit = 1;
    this.kinds = [];
    this.props = [];
    this.slots = new Int32Array(0);
    this.pile = undefined;
    this.stats = undefined;
    this.field = undefined;
  }

  private assign({ unit, kinds, props }: RigidPropsProps): void {
    this.unit = unit;
    this.kinds = kinds;
    this.props = props;
    const next = kinds.map(() => 0);
    this.slots = Int32Array.from(props, (prop) => next[prop.kind]++);
  }
}
