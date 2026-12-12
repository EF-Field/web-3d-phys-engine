import { systemBundle, type SystemBundle } from '../../core/ecs/SystemBundle';
import { AttackComboSystem } from './AttackComboSystem';
import { CastEffectSystem } from './CastEffectSystem';
import { CombatModeSystem } from './CombatModeSystem';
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
    new CastEffectSystem(),
  ]);
}
