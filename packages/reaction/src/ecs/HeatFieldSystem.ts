import { SystemPriorities } from '@ecs/constants/systemPriorities';
import { System } from '@ecs/core/ecs/System';
import { actingHeat, type BathSource, heatReaches } from './heat';
import { ReactionMediumComponent } from './ReactionMediumComponent';
import { ReactiveBodyComponent } from './ReactiveBodyComponent';

/**
 * Gives every reactive body the heat laid where it lies (HeatFieldComponent) as sources of its
 * next step (ReactiveBodyComponent.laid): a bath at the heat's temperature for as long as the
 * body's place is within it, the hottest of the heats laid there.
 */
export class HeatFieldSystem extends System {
  static readonly systemName = 'HeatFieldSystem';

  constructor() {
    super(HeatFieldSystem.systemName, SystemPriorities.REACTION_HEAT, 'logic');
  }

  update(): void {
    const scene = this.world
      .getEntitiesWithComponents([ReactionMediumComponent])[0]
      ?.tryGetComponent(ReactionMediumComponent);
    if (!scene) return;
    const heats = actingHeat(this.world);
    const { unit, offset } = scene.placement;
    for (const entity of this.world.getEntitiesWithComponents([ReactiveBodyComponent])) {
      const reactive = entity.tryGetComponent(ReactiveBodyComponent);
      if (!reactive) continue;
      // Coarse probe: with no heat laid there is nothing to find, only what was laid to clear
      if (heats.length === 0) {
        if (reactive.laid.length > 0) reactive.laid = [];
        continue;
      }
      const { base, room } = reactive;
      // A heap is where the middle of its room is: its props lie about, some under its base
      const at: [number, number, number] = [
        offset[0] + base[0] * unit,
        offset[1] + (base[1] + (room ? room[1] / 2 : 0)) * unit,
        offset[2] + base[2] * unit,
      ];
      // Heats laid over one another are one body of hot gas, as hot as the hottest of them
      let hottest: BathSource | undefined;
      for (const heat of heats) {
        if (!heatReaches(heat, at)) continue;
        if (!hottest || heat.source.temperature > hottest.temperature) hottest = heat.source;
      }
      reactive.laid = hottest ? [hottest] : [];
    }
  }
}
