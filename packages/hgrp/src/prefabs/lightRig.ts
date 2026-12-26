import { readJson } from '@renderer/assets/download';
import { Transform3DComponent } from '@ecs/components/physics/Transform3DComponent';
import { LightFamilyDataComponent } from '@ecs/components/rendering/LightFamilyDataComponent';
import {
  type LightGroupMember,
  LightGroupsComponent,
} from '@ecs/components/rendering/LightGroupsComponent';
import { LightSource3DComponent } from '@ecs/components/rendering/LightSource3DComponent';
import {
  SocketComponent,
  type SocketComponentProps,
} from '@ecs/components/rendering/SocketComponent';
import { VisibilityParentComponent } from '@ecs/components/rendering/VisibilityParentComponent';
import type { Entity } from '@ecs/core/ecs/Entity';
import type { World } from '@ecs/core/ecs/World';
import type { GLTFModel } from '@renderer/assets/GltfModel';
import { nodePaths } from '@animation/rig';
import { LightType } from '@renderer/frame/types';
import { mat4, quat, vec3 } from 'gl-matrix';
import { srgbToLinear, unityRotation } from '../frames';
import type { HGRPLightRigBinding, HGRPLightRigFile, HGRPRigLight } from '../formats/lighting';
import { AuthoredLightComponent } from './AuthoredLightComponent';

import type { HGRPCharacter } from './character';

// The per-character light rig: `lighting.json` next to the model is the character's Character Info
// light prefab as the asset set has it, copied through by the converter. Loading a character turns
// it into light entities (LightSource3DComponent + LightFamilyDataComponent's `shading`), placed in the character's
// model space by a SocketComponent, drawn with the character, and lit by a LightGroupsComponent on
// the character's entity: the engine's systems place, fade and extract them every frame, and this
// module only translates the file and the page selection.
//
// How the prefab is driven (export README "Lighting"): its six groups are six complete setups, one
// per Character Info page, and only the page's group is lit. A page change fades the previous
// group's alpha 1 -> 0 and the new one's 0 -> 1 over a second; the controller scales each member's
// intensity and fog alpha by that alpha, while a light under the group that the controller does not
// list switches with the group unfaded. Followers ride a node of the model (a socket).
// `m_lightNPRData` is the light's parameter row for its type, verified against the named HGRP
// fields over all 1634 lights of the roster (workbook 2026-09-11).

const ANCHOR_KEYS = ['BIP001', 'HEAD_LOCAL'] as const;

interface RigAnchor {
  node: number;
  // glb frame -> FBX frame, applied on the right of the posed node's world rotation
  inverseFrame: quat;
}

// A light of one character's rig, in the character's MODEL space: Unity's x mirrored (the
// export's handedness convention — the FBX world is Unity's mirrored in x, so the glb's is too)
// and the rig's ground origin moved onto the model's feet, carried by the socket that places it
interface RigLight {
  light: HGRPRigLight;
  // The entity's own position under its socket
  position: vec3;
  // The axis it shines along in the socket's frame
  direction: vec3;
  socket: Omit<SocketComponentProps, 'host'>;
}

// The character shading skips this type outright, so it never reaches the buffer. It is the scene's
// floor light, not a character light.
const NPR_TYPE_SCENE = 16;
const NPR_TYPE_FOG = 4;

// The page change's group tween
const FADE_SECONDS = 1;

const FORWARD: vec3 = [0, 0, 1];
const IDENTITY = mat4.create();

function parseAnchors(
  file: HGRPLightRigFile,
  binding: HGRPLightRigBinding | undefined,
  model: GLTFModel,
  label: string,
): Map<number, RigAnchor> {
  const anchors = new Map<number, RigAnchor>();
  if (!file.followAnchors) return anchors;
  if (!binding) {
    throw new Error(`${label}: lighting.json has follower anchors but no lighting.binding.json`);
  }
  const paths = nodePaths(model.nodes ?? [], model.roots ?? []);
  ANCHOR_KEYS.forEach((key, followableNodeType) => {
    const entry = binding.anchors[key];
    const path = file.followAnchors?.nodes[key];
    if (!entry || entry.path !== path) {
      throw new Error(`${label}: light follower anchor ${key} is not bound to ${path}`);
    }
    const node = paths.get(path);
    if (node === undefined) throw new Error(`${label}: the model has no node ${path}`);
    const inverseFrame = quat.invert(quat.create(), entry.frame.rotation);
    anchors.set(followableNodeType, { node, inverseFrame });
  });
  return anchors;
}

function parseLight(
  light: HGRPRigLight,
  groundOrigin: readonly [number, number, number],
  anchors: Map<number, RigAnchor>,
  label: string,
): RigLight {
  const [px, py, pz] = light.transform.position;
  const [qx, qy, qz, qw] = light.transform.rotation;
  // Unity's forward (0, 0, 1) turned by the light's rotation, then mirrored in x with the
  // position — a mirror negates the x of a direction as well.
  const forward: vec3 = vec3.normalize(vec3.create(), [
    -(2 * (qx * qz + qw * qy)),
    2 * (qy * qz - qw * qx),
    1 - 2 * (qx * qx + qy * qy),
  ]);
  if (!light.follower) {
    return {
      light,
      position: [groundOrigin[0] - px, groundOrigin[1] + py, groundOrigin[2] + pz],
      direction: forward,
      socket: { local: IDENTITY },
    };
  }
  const { followType, followableNodeType, positionOffset, localPosition, localRotationEuler } =
    light.follower;
  const anchor = anchors.get(followableNodeType);
  if (!anchor) throw new Error(`${label}: ${light.name} follows an unbound node`);
  if (followType !== 1) {
    // FollowWithFixedOffset: the node's position moved along the model's axes, the prefab's
    // own direction
    return {
      light,
      position: [0, 0, 0],
      direction: forward,
      socket: {
        node: anchor.node,
        local: IDENTITY,
        follow: {
          rotation: false,
          scale: false,
          offset: [-positionOffset.x, positionOffset.y, positionOffset.z],
          offsetSpace: 'host',
        },
      },
    };
  }
  // FollowWithParent: the node's rotation taken back to its FBX frame, the frame the offset and
  // the local rotation are expressed in
  const { x, y, z } = localRotationEuler;
  const localRotation = unityRotation({ x, y, z });
  return {
    light,
    position: [0, 0, 0],
    direction: vec3.transformQuat(vec3.create(), FORWARD, localRotation),
    socket: {
      node: anchor.node,
      local: mat4.fromQuat(mat4.create(), anchor.inverseFrame),
      follow: {
        rotation: true,
        scale: false,
        offset: [-localPosition.x, localPosition.y, localPosition.z],
      },
    },
  };
}

function addLight(
  world: World,
  host: Entity,
  rigLight: RigLight,
  intensity: number,
  fogAlpha: number,
  label: string,
): string {
  const { light } = rigLight;
  const entity = world.createEntity('object');
  entity.setLabel(`${label}/light/${light.name}`);
  entity.addComponent(
    world.createComponent(Transform3DComponent, {
      position: [rigLight.position[0], rigLight.position[1], rigLight.position[2]],
      rotation: [0, 0, 0],
      scale: [1, 1, 1],
    }),
  );
  entity.addComponent(
    world.createComponent(SocketComponent, { host: host.id, ...rigLight.socket }),
  );
  entity.addComponent(world.createComponent(VisibilityParentComponent, { parent: host.id }));
  entity.addComponent(
    world.createComponent(LightSource3DComponent, {
      type: light.type === 0 ? LightType.SPOT : LightType.POINT,
      color: [
        srgbToLinear(light.color[0]),
        srgbToLinear(light.color[1]),
        srgbToLinear(light.color[2]),
      ],
      intensity,
      range: light.range,
      direction: [rigLight.direction[0], rigLight.direction[1], rigLight.direction[2]],
      innerConeAngle: light.innerSpotAngle,
      outerConeAngle: light.spotAngle,
    }),
  );
  const { x, y, z, w } = light.hgrp.m_lightNPRData;
  entity.addComponent(
    world.createComponent(LightFamilyDataComponent, {
      data: {
        shading: {
          type: light.hgrp.m_lightNPRType,
          // A fog light's first parameter is its fog alpha, which the group controller sets per
          // member (m_lightNPRFogAlpha)
          params: [light.hgrp.m_lightNPRType === NPR_TYPE_FOG ? fogAlpha : x, y, z, w],
          falloffExponent: light.hgrp.m_falloffExponent,
          specularIntensity: light.specularIntensity,
        },
      },
    }),
  );
  entity.addComponent(world.createComponent(AuthoredLightComponent, { intensity }));
  world.addEntity(entity);
  return entity.id;
}

// One light entity per group member: a light the controller lists in two groups is two members
// with their own intensities, each faded with its own group.
function addRig(
  world: World,
  host: Entity,
  file: HGRPLightRigFile,
  lights: readonly (RigLight | undefined)[],
  label: string,
): Map<string, LightGroupMember[]> {
  const groups = new Map<string, LightGroupMember[]>();
  for (const group of file.groups) {
    const members: LightGroupMember[] = [];
    for (const member of group.members) {
      const light = member.light === null ? undefined : lights[member.light];
      if (light) {
        members.push({
          light: addLight(world, host, light, member.intensity, member.fogAlpha, label),
          faded: true,
        });
      }
    }
    for (const index of group.uncontrolled) {
      const light = lights[index];
      if (light) {
        const own = file.lights[index];
        members.push({
          light: addLight(world, host, light, own.intensity, own.hgrp.m_lightNPRData.x, label),
          faded: false,
        });
      }
    }
    groups.set(group.name, members);
  }
  return groups;
}

/**
 * Fetches the character's rig next to its model and adds its lights to the world, carried by the
 * character's entity and lit for `screen` (a Character Info page) at once, the rig's ground origin
 * on `groundOrigin` in model space. Returns how many lights it added: none for a character without
 * a rig (no Character Info prefab in the asset set).
 */
export async function loadHGRPLightRig(
  world: World,
  character: HGRPCharacter,
  model: GLTFModel,
  { groundOrigin, screen }: { groundOrigin: readonly [number, number, number]; screen: string },
): Promise<number> {
  const { lighting, lightingBinding } = character.source;
  const host = character.entity;
  if (!lighting || !host || host.tryGetComponent(LightGroupsComponent)) {
    return 0;
  }
  const [file, binding] = await Promise.all([
    readJson<HGRPLightRigFile>(lighting),
    lightingBinding ? readJson<HGRPLightRigBinding>(lightingBinding) : Promise.resolve(undefined),
  ]);
  const label = character.label;
  if (file.schemaVersion !== 2) {
    throw new Error(`${label}: lighting.json schemaVersion ${file.schemaVersion}, expected 2`);
  }
  const anchors = parseAnchors(file, binding, model, label);
  const lights = file.lights.map((light) =>
    light.enabled && light.hgrp.m_lightNPRType !== NPR_TYPE_SCENE
      ? parseLight(light, groundOrigin, anchors, label)
      : undefined,
  );
  const groups = addRig(world, host, file, lights, label);
  // The Character Info pages are the rig's screens (lighting.json `states`)
  const target = file.states[screen];
  host.addComponent(
    world.createComponent(LightGroupsComponent, {
      groups,
      target,
      fadeSeconds: FADE_SECONDS,
      screens: file.states,
    }),
  );
  const members = [...groups.values()].reduce((n, each) => n + each.length, 0);
  const lit = groups.get(target ?? '')?.length ?? 0;
  console.log(`[hgrp] ${label}: light rig ${groups.size} groups, ${lit} lit for ${screen}`);
  return members;
}
