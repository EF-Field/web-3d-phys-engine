import type { ReadonlyMat4 } from 'gl-matrix';
import { Component } from '../../core/ecs/Component';
import type { EntityOwnerLink } from '../../core/ecs/types';

/**
 * How a carried root follows its socket, the way an effect instance follows its mount transform:
 * the root sits on the socket's point moved by `offset` (in the socket's own frame), and takes the
 * socket's rotation and scale only where asked — otherwise the host model's axes and unit scale.
 */
export interface SocketFollow {
  rotation: boolean;
  scale: boolean;
  offset: readonly [number, number, number];
  // The frame `offset` is in: the socket's own (default), or the host model's axes, the point
  // then being the socket's position moved along them
  offsetSpace?: 'socket' | 'host';
}

/** A place on the host: a node of its pose (its model origin when undefined) and a transform below it. */
export interface SocketPlace {
  node: number | undefined;
  local: ReadonlyMat4;
}

/** A socket the carried entity takes while its host plays a clip of `tags` (AnimationClip.tags). */
export interface ClipSocket extends SocketPlace {
  tags: readonly string[];
}

export interface SocketComponentProps {
  // Id of the entity whose skeleton carries this one
  host: string;
  // The carrying node, as an index into the host model's nodes (its posed world matrix is
  // SkeletonComponent.worldMatrices[node]); absent, the host's model origin, which needs no pose
  node?: number;
  // From the node's frame to the socket, column-major 4x4
  local: ReadonlyMat4;
  // Absent: the entity is carried rigidly, its model origin at the socket
  follow?: SocketFollow;
  // Sockets by the host's clip, first match first; a clip none matches keeps node / local
  byClip?: readonly ClipSocket[];
  // Where it rests while put away (`stowed`): a weapon on its holder's back
  stow?: SocketPlace;
}

/**
 * Carries an entity on a node of another entity's posed skeleton — a weapon in a hand — while
 * the carried entity keeps its own model, materials and skeleton. SocketSystem places it every
 * frame through Transform3DComponent.parentMatrix, so the entity's own position / rotation /
 * scale remain an offset in the socket's frame. The carried entity belongs to its host: removing
 * the host removes it.
 */
export class SocketComponent extends Component implements EntityOwnerLink {
  static componentName = 'Socket';

  host: string;
  node: number | undefined;
  local: Float32Array;
  follow: SocketFollow | undefined;
  byClip: readonly ClipSocket[];
  stow: SocketPlace | undefined;
  // Set by whatever puts the entity away (ParameterToggleSystem): it then sits on `stow`, over
  // every other socket
  stowed = false;

  constructor(props: SocketComponentProps) {
    super(SocketComponent.componentName);
    this.host = props.host;
    this.node = props.node;
    this.local = Float32Array.from(props.local);
    this.follow = props.follow;
    this.byClip = props.byClip ?? [];
    this.stow = props.stow;
  }

  get ownerEntityId(): string {
    return this.host;
  }

  recreate(props: SocketComponentProps): void {
    this.reset();
    this.host = props.host;
    this.node = props.node;
    this.local = Float32Array.from(props.local);
    this.follow = props.follow;
    this.byClip = props.byClip ?? [];
    this.stow = props.stow;
  }

  reset(): void {
    super.reset();
    this.host = '';
    this.node = undefined;
    this.local = new Float32Array(16);
    this.follow = undefined;
    this.byClip = [];
    this.stow = undefined;
    this.stowed = false;
  }
}
