import type { SceneCharacterVolumeOverride } from '@renderer/frame/types';
import type { Vec3 } from '@renderer/types/base';
import { LightGroupsComponent } from '../../components/rendering/LightGroupsComponent';
import { LightSource3DComponent } from '../../components/rendering/LightSource3DComponent';
import { SystemPriorities } from '../../constants/systemPriorities';
import { System } from '../../core/ecs/System';

/**
 * Steps every LightGroupsComponent's cross-fade toward its target group and writes each member
 * light's `weight`: a faded member takes its group's alpha, an unfaded one is on while its group
 * is lit at all, and a member of a dark group is off. Also tweens any per-page HGCharacterVolume
 * overrides smoothly over `tweenDuration`.
 */
export class LightGroupSystem extends System {
  constructor() {
    super('LightGroupSystem', SystemPriorities.LIGHT_GROUPS, 'render', { clock: 'presentation' });
  }

  update(deltaTime: number): void {
    for (const entity of this.world.getEntitiesWithComponents([LightGroupsComponent])) {
      const groups = entity.getComponent<LightGroupsComponent>(LightGroupsComponent.componentName);
      stepLightGroups(groups, deltaTime);
      for (const [name, members] of groups.groups) {
        const alpha = groups.alpha.get(name);
        for (const member of members) {
          const light = this.world
            .getEntityById(member.light)
            ?.tryGetComponent(LightSource3DComponent);
          if (!light) continue;
          light.weight = alpha === undefined ? 0 : member.faded ? alpha : 1;
        }
      }
    }
  }
}

/** Raises the target group's alpha toward 1 and lowers every other lit group's toward 0. */
export function stepLightGroups(groups: LightGroupsComponent, deltaTime: number): void {
  const { target, alpha } = groups;
  const step = groups.fadeSeconds > 0 ? deltaTime / groups.fadeSeconds : 1;
  if (target !== undefined && !alpha.has(target)) alpha.set(target, 0);
  for (const [group, value] of alpha) {
    const next = group === target ? Math.min(value + step, 1) : value - step;
    if (next <= 0) alpha.delete(group);
    else alpha.set(group, next);
  }
  stepVolumeTween(groups, deltaTime);
}

function stepVolumeTween(groups: LightGroupsComponent, deltaTime: number): void {
  const tween = groups.volumeTween;
  if (!tween) return;
  tween.elapsed += deltaTime;
  const t = tween.duration > 0 ? Math.min(Math.max(tween.elapsed / tween.duration, 0), 1) : 1;
  if (t >= 1) {
    groups.activeVolume = tween.to;
    groups.volumeTween = undefined;
    return;
  }
  groups.activeVolume = lerpCharacterVolume(tween.from, tween.to, t);
}

function lerpScalar(
  a: number | undefined,
  b: number | undefined,
  t: number,
  fallback: number,
): number | undefined {
  if (a === undefined && b === undefined) return undefined;
  const va = a ?? fallback;
  const vb = b ?? fallback;
  return va + (vb - va) * t;
}

function lerpVec2(
  a: [number, number] | undefined,
  b: [number, number] | undefined,
  t: number,
  fallback: readonly [number, number],
): [number, number] | undefined {
  if (a === undefined && b === undefined) return undefined;
  const va = a ?? fallback;
  const vb = b ?? fallback;
  return [va[0] + (vb[0] - va[0]) * t, va[1] + (vb[1] - va[1]) * t];
}

function lerpVec3(
  a: Vec3 | undefined,
  b: Vec3 | undefined,
  t: number,
  fallback: readonly [number, number, number],
): Vec3 | undefined {
  if (a === undefined && b === undefined) return undefined;
  const va = a ?? fallback;
  const vb = b ?? fallback;
  return [
    va[0] + (vb[0] - va[0]) * t,
    va[1] + (vb[1] - va[1]) * t,
    va[2] + (vb[2] - va[2]) * t,
  ];
}

function lerpCharacterVolume(
  from: SceneCharacterVolumeOverride | undefined,
  to: SceneCharacterVolumeOverride | undefined,
  t: number,
): SceneCharacterVolumeOverride | undefined {
  if (!from && !to) return undefined;
  const a = from ?? { active: false };
  const b = to ?? { active: false };
  const primary = to ?? from!;
  return {
    active: true,
    priority: primary.priority,
    charMainLightControl: b.charMainLightControl ?? a.charMainLightControl,
    charMainLightMode: b.charMainLightMode ?? a.charMainLightMode,
    cameraFollowBias: lerpVec2(a.cameraFollowBias, b.cameraFollowBias, t, [0, 0]),
    envLightMultiplier: lerpScalar(a.envLightMultiplier, b.envLightMultiplier, t, 0.8),
    envShadowMultiplier: lerpScalar(a.envShadowMultiplier, b.envShadowMultiplier, t, 0.8),
    rampBias: lerpScalar(a.rampBias, b.rampBias, t, -0.4),
    contrast: lerpScalar(a.contrast, b.contrast, t, 0.8),
    intensity: lerpScalar(a.intensity, b.intensity, t, 0.9),
    specularIntensity: lerpScalar(a.specularIntensity, b.specularIntensity, t, 1),
    lightColor: lerpVec3(a.lightColor, b.lightColor, t, [1, 1, 1]),
    skinLightColor: lerpVec3(a.skinLightColor, b.skinLightColor, t, [1, 1, 1]),
    shadowTintColor: lerpVec3(a.shadowTintColor, b.shadowTintColor, t, [1, 1, 1]),
    skinShadowTintColor: lerpVec3(a.skinShadowTintColor, b.skinShadowTintColor, t, [1, 1, 1]),
    eyeBaseLight: lerpScalar(a.eyeBaseLight, b.eyeBaseLight, t, 0),
    eyeHighlight: lerpScalar(a.eyeHighlight, b.eyeHighlight, t, 0),
    eyeScatterLight: lerpScalar(a.eyeScatterLight, b.eyeScatterLight, t, 0),
    ignoreSceneEnv: b.ignoreSceneEnv ?? a.ignoreSceneEnv,
    ignoreSceneShadow: b.ignoreSceneShadow ?? a.ignoreSceneShadow,
    ambientBaseIntensity: lerpScalar(a.ambientBaseIntensity, b.ambientBaseIntensity, t, 0.5),
    ambientDirIntensity: lerpScalar(a.ambientDirIntensity, b.ambientDirIntensity, t, 0),
    ambientDirParam: lerpScalar(a.ambientDirParam, b.ambientDirParam, t, 0),
    ambientCustomDir: lerpVec2(a.ambientCustomDir, b.ambientCustomDir, t, [0, 0]),
  };
}
