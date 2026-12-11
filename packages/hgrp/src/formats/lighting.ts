import type { VfxCharacterVolumeData } from '@renderer/assets/vfx/types';
import type { SceneDofSettings } from '@renderer/frame/types';

// lighting.json, the character's Character Info light prefab as the asset set has it, copied
// through by the converter (hgrp-cook convert writeLighting)
export type HGRPRigVolume = VfxCharacterVolumeData & { tweenDuration?: number };

export interface HGRPRigLight {
  // Unity Light.type: 0 spot, 2 point (the rig has no others)
  type: number;
  enabled: boolean;
  color: [number, number, number, number];
  intensity: number;
  range: number;
  spotAngle: number;
  innerSpotAngle: number;
  specularIntensity: number;
  name: string;
  transform: {
    position: [number, number, number];
    rotation: [number, number, number, number];
    scale: [number, number, number];
  };
  hgrp: {
    m_lightNPRType: number;
    m_lightNPRData: { x: number; y: number; z: number; w: number };
    m_falloffExponent: number;
    m_LightCharacterOnly: number;
  };
  // CharInfoLightFollower, verbatim
  follower?: {
    // 0 FollowWithFixedOffset: node position + world offset; 1 FollowWithParent: node position
    // + node rotation x localPosition, light rotation = node rotation x localRotationEuler
    followType: number;
    // 0 BIP001, 1 HEAD_LOCAL (followAnchors.nodes)
    followableNodeType: number;
    positionOffset: { x: number; y: number; z: number };
    localPosition: { x: number; y: number; z: number };
    localRotationEuler: { x: number; y: number; z: number };
  };
}

export interface HGRPRigGroup {
  name: string;
  members: { light: number | null; intensity: number; fogAlpha: number }[];
  uncontrolled: number[];
}

export interface HGRPLightRigFile {
  schemaVersion: number;
  character: string;
  // Character Info page postfix -> group name
  states: Record<string, string>;
  groups: HGRPRigGroup[];
  lights: HGRPRigLight[];
  followAnchors?: { nodes: Record<string, string> };
  // Per-page HGCharacterVolume overrides (CharInfoVolumeCameraBiasModifier)
  volumes?: Record<string, HGRPRigVolume>;
  // Global CharInfo override volume (charoverridevolume.prefab)
  overrideVolume?: VfxCharacterVolumeData;
  // Optional camera Depth-of-Field settings for showcase/cutscene rigs
  dof?: SceneDofSettings;
}

// The converter's lighting.binding.json: per follower anchor, the fixed rotation from the node's
// FBX frame to its glb frame (hgrp-cook convert writeLighting)
export interface HGRPLightRigBinding {
  anchors: Record<string, { path: string; frame: { rotation: [number, number, number, number] } }>;
}
