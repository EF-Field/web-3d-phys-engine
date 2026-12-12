import type { ISystem } from './types';

/**
 * Systems registered together under one name: a feature's or a domain's whole set, added with
 * one `World.addSystems`. A bundle may hold other bundles. It is only a unit of registration:
 * every member still runs at its own priority, so the order of the members does not matter.
 */
export interface SystemBundle {
  readonly name: string;
  readonly members: readonly SystemBundleMember[];
}

export type SystemBundleMember = ISystem | SystemBundle;

export function systemBundle(name: string, members: readonly SystemBundleMember[]): SystemBundle {
  return { name, members };
}

export function isSystemBundle(member: SystemBundleMember): member is SystemBundle {
  return 'members' in member;
}
