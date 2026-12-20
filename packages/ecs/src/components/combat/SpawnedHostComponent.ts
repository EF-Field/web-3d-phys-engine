import type { mat4 } from 'gl-matrix';
import { Component } from '../../core/ecs/Component';
import type { ProjectileFlight } from '../../systems/combat/projectileFlight';
import type { SkillSpawnFollow } from './SkillSpawnsComponent';

/** A spawned entity keeping to its source's mount: where it was born in that mount's frame. */
export interface SpawnedHostFollow extends SkillSpawnFollow {
  // The born frame relative to the mount (with `rotation`) or to the mount's point (without)
  offset: mat4;
}

export interface SpawnedHostProps {
  // The character at the root of the chain of spawns
  source: string;
  // The host whose action spawned it
  owner: string;
  // The gameplay tags it is born with, by id
  tags: readonly number[];
  // Seconds it lives unless finished first (Infinity: until finished)
  lifetime: number;
  // World units per metre
  unit: number;
  // How it flies, for a projectile
  flight?: ProjectileFlight;
  follows?: SpawnedHostFollow;
}

/**
 * An entity a skill spawned (an ability entity or a projectile): it casts its own skill, lives
 * until its lifetime runs out, its flight finishes or a timeline finishes it, and is removed once
 * the effects it spawned are gone (SkillSpawnSystem).
 */
export class SpawnedHostComponent extends Component {
  static componentName = 'SpawnedHost';

  source = '';
  owner = '';
  tags: readonly number[] = [];
  lifetime = Infinity;
  unit = 1;
  flight: ProjectileFlight | undefined = undefined;
  follows: SpawnedHostFollow | undefined = undefined;
  // Seconds since it was spawned
  age = 0;
  finished = false;
  // The bodies it has met in its flight
  readonly met = new Set<string>();

  constructor(props: SpawnedHostProps) {
    super(SpawnedHostComponent.componentName);
    this.assign(props);
  }

  recreate(props: SpawnedHostProps): void {
    this.reset();
    this.assign(props);
  }

  reset(): void {
    super.reset();
    this.source = '';
    this.owner = '';
    this.tags = [];
    this.lifetime = Infinity;
    this.unit = 1;
    this.flight = undefined;
    this.follows = undefined;
    this.age = 0;
    this.finished = false;
    this.met.clear();
  }

  private assign(props: SpawnedHostProps): void {
    this.source = props.source;
    this.owner = props.owner;
    this.tags = props.tags;
    this.lifetime = props.lifetime;
    this.unit = props.unit;
    this.flight = props.flight;
    this.follows = props.follows;
  }
}
