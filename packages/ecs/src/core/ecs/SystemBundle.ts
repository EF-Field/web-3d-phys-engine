import type { ComponentConstructor, IComponent, ISystem, IWorld } from './types';

/**
 * Systems registered together under one name: a feature's or a domain's whole set, added with
 * one `World.addSystems` and taken away with one `World.removeSystems`. A bundle may hold other
 * bundles. It is a unit of registration: every member still runs at its own priority, so the
 * order of the members does not matter. What the bundle's systems need in the world to run on
 * (an entity of its own, a setting) it lays as it is added (`attach`) and takes away as it is
 * removed (`detach`), so a bundle loaded and unloaded at run time leaves the world as it was.
 */
export interface SystemBundle {
  readonly name: string;
  readonly members: readonly SystemBundleMember[];
  // The component classes of the bundle's package, given pools as the bundle is added
  readonly components?: readonly ComponentConstructor<IComponent>[];
  attach?(world: IWorld): void;
  detach?(world: IWorld): void;
}

export type SystemBundleMember = ISystem | SystemBundle;

export function systemBundle(
  name: string,
  members: readonly SystemBundleMember[],
  rest: Pick<SystemBundle, 'attach' | 'detach' | 'components'> = {},
): SystemBundle {
  return { name, members, ...rest };
}

export function isSystemBundle(member: SystemBundleMember): member is SystemBundle {
  return 'members' in member;
}
