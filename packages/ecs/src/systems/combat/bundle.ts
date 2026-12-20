import { systemBundle, type SystemBundle } from '../../core/ecs/SystemBundle';
import { AttackComboSystem } from './AttackComboSystem';
import { CastEffectSystem } from './CastEffectSystem';
import { CombatModeSystem } from './CombatModeSystem';
import { CombatStatesSystem } from './CombatStatesSystem';
import { MotionEffectSystem } from './MotionEffectSystem';
import { SkillSpawnSystem } from './SkillSpawnSystem';
import { SkillWeaponSystem } from './SkillWeaponSystem';
import { StateSkillSystem } from './StateSkillSystem';
import { TimeDilationSystem } from './TimeDilationSystem';

export function combatSystems(): SystemBundle {
  return systemBundle('combat', [
    new CombatModeSystem(),
    new AttackComboSystem(),
    new StateSkillSystem(),
    new CombatStatesSystem(),
    new TimeDilationSystem(),
    new SkillSpawnSystem(),
    new SkillWeaponSystem(),
    new CastEffectSystem(),
    new MotionEffectSystem(),
  ]);
}
