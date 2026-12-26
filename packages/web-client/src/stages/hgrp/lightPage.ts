import { LightFamilyDataComponent } from '@ecs/components/rendering/LightFamilyDataComponent';
import { LightGroupsComponent } from '@ecs/components/rendering/LightGroupsComponent';
import { LightSource3DComponent } from '@ecs/components/rendering/LightSource3DComponent';
import { SocketComponent } from '@ecs/components/rendering/SocketComponent';
import type { Entity } from '@ecs/core/ecs/Entity';
import type { World } from '@ecs/core/ecs/World';
import { AuthoredLightComponent } from '@hgrp/prefabs/AuthoredLightComponent';
import type { HGRPCharacter } from '@hgrp/prefabs/character';
import { hgrpStage } from './characters';

// The Character Info pages that have a light group, in the data's tab order (lighting.json `states`
// keys)
export const HGRP_LIGHT_PAGES = [
  'overview',
  'weapon',
  'equip',
  'skill',
  'document',
  'upgrade',
] as const;
export type HGRPLightPage = (typeof HGRP_LIGHT_PAGES)[number];

export const hgrpLightRig = {
  // The page every character's rig is lit for; Character Info opens on the overview, which
  // the formation screens share
  page: 'overview' as HGRPLightPage,
};

/** How many lights the loaded characters' rigs hold in total. */
export function hgrpLoadedLightCount(): number {
  return hgrpStage.characters.reduce((sum, character) => sum + character.lights, 0);
}

/**
 * Light every rig for `page`. With `fade` the groups cross-fade over the tween, as a page change
 * does; without, the page's group is lit at once, as when Character Info opens on it.
 */
export function setHGRPLightPage(
  page: HGRPLightPage,
  { fade = true }: { fade?: boolean } = {},
): void {
  hgrpLightRig.page = page;
  for (const character of hgrpStage.characters) {
    character.entity?.tryGetComponent(LightGroupsComponent)?.lightScreen(page, { fade });
  }
}

// The rig light's formula by npr type (hgrp render/lights.ts)
const NPR_TYPE_NAMES = ['diffuse', 'ramp', 'specular', 'rim', 'fog'] as const;
const NPR_TYPE_FOG = 4;

/** A light of the group a character's rig has lit, as the light panel lists it. */
export interface HGRPRigLightRow {
  // The light entity
  id: string;
  name: string;
  type: (typeof NPR_TYPE_NAMES)[number] | 'other';
  enabled: boolean;
  intensity: number;
  authoredIntensity: number;
  // A fog light's fog alpha; absent for the other types
  fogAlpha?: number;
  // Whether it rides a node of the model rather than standing in its space
  follows: boolean;
  // Its group's fade, 0..1
  weight: number;
}

/** The group a character's rig has lit and its lights; absent for a character without a rig. */
export interface HGRPRigLightGroup {
  group: string | undefined;
  lights: HGRPRigLightRow[];
}

function rigLight(world: World, id: string): Entity | undefined {
  return world.getEntityById(id);
}

/** The members of the group the character's rig has lit, in the data's order. */
export function hgrpRigLights(
  world: World,
  character: HGRPCharacter,
): HGRPRigLightGroup | undefined {
  const rig = character.entity?.tryGetComponent(LightGroupsComponent);
  if (!rig) return undefined;
  const members = rig.target === undefined ? [] : (rig.groups.get(rig.target) ?? []);
  const lights: HGRPRigLightRow[] = [];
  for (const member of members) {
    const entity = rigLight(world, member.light);
    const source = entity?.tryGetComponent(LightSource3DComponent);
    const npr = entity?.tryGetComponent(LightFamilyDataComponent)?.data.shading;
    const authored = entity?.tryGetComponent(AuthoredLightComponent);
    if (!entity || !source || !npr || !authored) continue;
    const label = entity.getLabel();
    lights.push({
      id: member.light,
      name: label.slice(label.lastIndexOf('/') + 1),
      type: NPR_TYPE_NAMES[npr.type] ?? 'other',
      enabled: source.enabled,
      intensity: source.intensity,
      authoredIntensity: authored.intensity,
      fogAlpha: npr.type === NPR_TYPE_FOG ? npr.params[0] : undefined,
      follows: entity.tryGetComponent(SocketComponent)?.node !== undefined,
      weight: source.weight,
    });
  }
  return { group: rig.target, lights };
}

/** Switches a rig light on or off, or sets its intensity, for calibration against the game. */
export function setHGRPRigLight(
  world: World,
  id: string,
  change: { enabled?: boolean; intensity?: number },
): void {
  const source = rigLight(world, id)?.tryGetComponent(LightSource3DComponent);
  if (!source) return;
  if (change.enabled !== undefined) source.enabled = change.enabled;
  if (change.intensity !== undefined) source.intensity = change.intensity;
}

/** Puts every light of the character's rig back to its data: on, at its authored intensity. */
export function resetHGRPRigLights(world: World, character: HGRPCharacter): void {
  const rig = character.entity?.tryGetComponent(LightGroupsComponent);
  if (!rig) return;
  for (const members of rig.groups.values()) {
    for (const member of members) {
      const entity = rigLight(world, member.light);
      const source = entity?.tryGetComponent(LightSource3DComponent);
      const authored = entity?.tryGetComponent(AuthoredLightComponent);
      if (!source || !authored) continue;
      source.enabled = true;
      source.intensity = authored.intensity;
    }
  }
}
