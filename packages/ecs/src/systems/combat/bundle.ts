import { systemBundle, type SystemBundle } from '../../core/ecs/SystemBundle';
import { AttackComboSystem } from './AttackComboSystem';
import { CombatModeSystem } from './CombatModeSystem';
import { ForceFieldSystem } from './ForceFieldSystem';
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
    new TimeDilationSystem(),
    new SkillSpawnSystem(),
    new SkillWeaponSystem(),
    new ForceFieldSystem(),
    new MotionEffectSystem(),
  ]);
}
