import { systemBundle, type SystemBundle } from '../../core/ecs/SystemBundle';
import { AttackComboSystem } from './AttackComboSystem';
import { CombatModeSystem } from './CombatModeSystem';
import { MediumForceSystem } from './MediumForceSystem';
import { MotionImpulseSystem } from './MotionImpulseSystem';
import { SkillSpawnSystem } from './SkillSpawnSystem';
import { SkillWeaponSystem } from './SkillWeaponSystem';
import { StateSkillSystem } from './StateSkillSystem';

export function combatSystems(): SystemBundle {
  return systemBundle('combat', [
    new CombatModeSystem(),
    new AttackComboSystem(),
    new StateSkillSystem(),
    new SkillSpawnSystem(),
    new SkillWeaponSystem(),
    new MotionImpulseSystem(),
    new MediumForceSystem(),
  ]);
}
