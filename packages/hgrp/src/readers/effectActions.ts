import { quat } from 'gl-matrix';
import type {
  SkillEffectAction,
  SkillEffectFrame,
  SkillEffectPlacement,
} from '@ecs/components/rendering/SkillEffectsComponent';
import type { HGRPEffect, HGRPSkillAction } from '../formats/battle';
import { frameOf, type HGRPMounts, type Skip, Skips, targetName } from './context';

// Effect actions (EffectAction, and the effect lists of a projectile) read into
// SkillEffectSystem's terms, on the host that plays them: a character, its MountPoints on its
// glb, or an entity its skills spawned, whose model is not in the export, standing on its root.
//
// An action is read for the cases the viewer can stand for (where its effect mounts, how it is
// placed and when it lets go; one that follows the camera stands in its view); an action it
// cannot (a target other than the host, a value from a blackboard, ...) is left out and
// counted, never guessed.

// The targets that name the host itself: for a character every one the viewer can stand for (it
// has no other entity to target); for an entity a skill spawned, its owner alone (its source is
// the character)
export const SELF_TARGETS = {
  character: ['source', 'owner', 'mainCharacter'],
  spawned: ['owner'],
} as const;

/** Reads effect actions into SkillEffectSystem's terms, counting what it leaves out by reason. */
export class EffectActionReader {
  constructor(
    private readonly mounts: HGRPMounts,
    private readonly selfTargets: readonly string[],
    readonly skips = new Skips(),
  ) {}

  /** An EffectAction of a skill's timeline. */
  read(
    action: Extract<HGRPSkillAction, { kind: 'effect' }>,
    frameRate: number,
  ): SkillEffectAction | undefined {
    for (const target of [action.target, action.source]) {
      if (!this.selfTargets.includes(target.kind)) {
        return this.skips.add(`targets ${targetName(target)}, not the host`);
      }
    }
    return this.readEffect(action.effect, action.start / frameRate, action.end / frameRate);
  }

  /** An effect played from `start` to `end` seconds of the host's cast. */
  readEffect(effect: HGRPEffect, start: number, end: number): SkillEffectAction | undefined {
    if (!effect.name) return this.skips.add('no effect name');
    const placement = this.placement(effect);
    if (typeof placement === 'string') return this.skips.add(placement);
    const { release } = effect;
    return {
      effect: effect.name,
      start,
      end,
      placement,
      release: {
        byAction: release.byAction,
        interruptTime: release.interruptTime,
        unpackPosition: release.unpackPosition,
        unpackRotation: release.unpackRotation,
      },
      wornBy: effect.type === 'weaponVfx' ? 'weapon' : 'host',
    };
  }

  // The placement, or why the effect is left out
  private placement(effect: HGRPEffect): SkillEffectPlacement | Skip {
    if (effect.asset !== 'prefab') return 'no effect prefab (entity VFX or no asset)';
    if (effect.fromBlackboard) return 'a value from a blackboard';
    if (effect.viewport) return 'anchored to the camera viewport';

    const { type, move } = effect;
    // A weapon effect follows its mount whatever its move type, looking along world +z
    const weapon = type === 'weaponVfx';
    if (!weapon && type !== 'normal') return `effect type ${type}`;
    if (!weapon && !['stationary', 'followTarget', 'followSource', 'followCamera'].includes(move)) {
      return `move type ${move}`;
    }
    const follow = weapon || move !== 'stationary';
    // An effect that follows the camera stands in its view; its follow target is the camera
    const onCamera = !weapon && move === 'followCamera';
    let mount: SkillEffectFrame;
    if (onCamera) mount = 'camera';
    else {
      const resolved = frameOf(this.mounts, effect.mount);
      if (typeof resolved === 'string') return resolved;
      mount = resolved;
    }

    const rotation: SkillEffectPlacement['rotation'] =
      follow && effect.useTargetRotation
        ? 'mount'
        : effect.rotation === 'followTarget'
          ? 'rotationMount'
          : 'spawn';
    const looks = effect.direction;
    let direction: SkillEffectPlacement['direction'] | undefined;
    if (weapon || effect.rotation !== 'stationary') direction = 'world';
    else if (looks === 'target' || looks === 'source') direction = 'rotationMount';
    // From the caster to itself: no direction, the look is left as it was
    else if (looks === 'sourceToTarget' || looks === 'targetToSource') direction = 'none';

    const { offset } = effect;
    const hasOffset = offset.some((v) => v !== 0);
    let offsetAlong: SkillEffectPlacement['offsetAlong'] = { kind: 'direction' };
    if (!follow && hasOffset && effect.offsetAlong !== 'self') {
      if (effect.offsetAlong !== 'source' && effect.offsetAlong !== 'target') {
        return `offset along ${effect.offsetAlong}`;
      }
      offsetAlong = { kind: 'forward', of: this.mounts.root };
    }
    const needsDirection =
      rotation === 'spawn' || (!follow && hasOffset && offsetAlong.kind === 'direction');
    if (needsDirection && !direction) return `direction ${looks}`;
    // On the camera, the target its rotation and direction refer to is the camera; the source
    // is still the host
    const rotatesOnHost = !onCamera || looks === 'source';
    let rotationMount = mount;
    if (rotatesOnHost && (rotation === 'rotationMount' || direction === 'rotationMount')) {
      const resolved = frameOf(this.mounts, effect.rotationMount);
      if (typeof resolved === 'string') return `rotation ${resolved}`;
      rotationMount = resolved;
    }

    return {
      follow,
      mount,
      unpackPointAfter: follow ? effect.release.positionDelay : 0,
      unpackRotationAfter: follow ? effect.release.rotationDelay : 0,
      offset: [...offset],
      offsetAlong,
      offsetReversed: effect.offsetReversed,
      grounded: follow ? effect.followGrounded : effect.grounded,
      rotation,
      rotationMount,
      direction: direction ?? 'none',
      directionReversed: effect.directionReversed,
      selfRotation: quat.fromValues(...effect.selfRotation),
      scale: [...effect.scale],
    };
  }
}
