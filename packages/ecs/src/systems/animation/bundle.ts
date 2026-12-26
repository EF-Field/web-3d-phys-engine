import { systemBundle, type SystemBundle } from '../../core/ecs/SystemBundle';
import { ClipEffectSystem } from './ClipEffectSystem';
import { ClipFollowSystem } from './ClipFollowSystem';
import { ClipVisibilitySystem } from './ClipVisibilitySystem';
import { ClothSystem } from './ClothSystem';
import { FacialSystem } from './FacialSystem';
import { FootIKSystem } from './FootIKSystem';
import { ParameterToggleSystem } from './ParameterToggleSystem';
import { ParameterVisibilitySystem } from './ParameterVisibilitySystem';
import { SkeletalAnimationSystem } from './SkeletalAnimationSystem';
import { SkeletonPoseSystem } from './SkeletonPoseSystem';
import { SkillEffectSystem } from './SkillEffectSystem';
import { SkillPartsSystem } from './SkillPartsSystem';
import { SocketSystem } from './SocketSystem';
import { StanceSystem } from './StanceSystem';

// The skeleton posed from its graph and layers, what rides on the pose, and what clip
// parameters switch on the model
export function animationSystems(): SystemBundle {
  return systemBundle('animation', [
    new ClipFollowSystem(),
    new SkeletalAnimationSystem(),
    new FacialSystem(),
    new StanceSystem(),
    new FootIKSystem(),
    new SkeletonPoseSystem(),
    new ClothSystem(),
    new SocketSystem(),
    new ClipEffectSystem(),
    new SkillEffectSystem(),
    new ParameterVisibilitySystem(),
    new SkillPartsSystem(),
    new ParameterToggleSystem(),
    new ClipVisibilitySystem(),
  ]);
}
