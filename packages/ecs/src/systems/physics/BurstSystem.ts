import { Physics } from '@physics';
import { BlastComponent } from '../../components/physics/BlastComponent';
import { ImpulseComponent } from '../../components/physics/ImpulseComponent';
import { ShatterComponent } from '../../components/physics/ShatterComponent';
import { Transform3DComponent } from '../../components/physics/Transform3DComponent';
import { dealAction, WorldActionsComponent } from '../../components/physics/WorldActionsComponent';
import { SystemPriorities } from '../../constants/systemPriorities';
import type { Entity } from '../../core/ecs/Entity';
import { System } from '../../core/ecs/System';
import { createWaveEntity } from '../../entities/areaEffects/wave';
import { impactBlast } from '../combat/castPushes';

/**
 * Sets off what acts on the world at one moment, whatever laid it, and removes it: each blast
 * (BlastComponent) pushes the air out at once and sets a wave running through the ground and one
 * through the air (wave entities), and each impulse (ImpulseComponent) is dealt to the props in
 * its region, as what shatters (ShatterComponent) is to the bodies there, through the scene's
 * WorldActionsComponent. Runs after everything that lays them and
 * ahead of what gathers the actions, so one acts in the frame it was laid.
 */
export class BurstSystem extends System {
  static readonly systemName = 'BurstSystem';

  constructor() {
    super(BurstSystem.systemName, SystemPriorities.BURSTS, 'render');
  }

  update(): void {
    const out = this.world
      .getEntitiesWithComponents([WorldActionsComponent])[0]
      ?.tryGetComponent(WorldActionsComponent);
    for (const entity of this.world.getEntitiesWithComponents([
      BlastComponent,
      Transform3DComponent,
    ])) {
      if (out) this.blast(out, entity);
      this.world.removeEntity(entity);
    }
    for (const entity of this.world.getEntitiesWithComponents([
      ImpulseComponent,
      Transform3DComponent,
    ])) {
      if (out) this.impulse(out, entity);
      this.world.removeEntity(entity);
    }
    for (const entity of this.world.getEntitiesWithComponents([
      ShatterComponent,
      Transform3DComponent,
    ])) {
      const { region, energy } = entity.getComponent<ShatterComponent>(
        ShatterComponent.componentName,
      );
      if (out) {
        const shape = Physics.Volume.translate(region, placeOf(entity));
        dealAction(out, { kind: 'shatter', shape, energy });
      }
      this.world.removeEntity(entity);
    }
  }

  // The ground's wave throws what lies on it; the air's, as wide as the blast, blows out along it
  private blast(out: WorldActionsComponent, entity: Entity): void {
    const { energy, ground } = entity.getComponent<BlastComponent>(BlastComponent.componentName);
    const center = placeOf(entity);
    const { unit } = out;
    const share = Math.min(1, Math.max(0, ground));
    createWaveEntity(this.world, { center, medium: 'ground', energy: energy * share });
    const left = energy * (1 - share);
    const blast = impactBlast([center[0] / unit, center[1] / unit, center[2] / unit], left);
    if (!blast) return;
    dealAction(out, {
      kind: 'blast',
      shape: Physics.Volume.rescale(blast.shape, [0, 0, 0], 1 / unit) as Physics.Volume.Cylinder,
      impulse: blast.impulse,
      speed: blast.speed,
    });
    createWaveEntity(this.world, {
      center,
      medium: 'air',
      energy: left,
      width: blast.shape.radius,
    });
  }

  private impulse(out: WorldActionsComponent, entity: Entity): void {
    const { region, velocity, spread, ballistic } = entity.getComponent<ImpulseComponent>(
      ImpulseComponent.componentName,
    );
    dealAction(out, {
      kind: 'kick',
      shape: Physics.Volume.translate(region, placeOf(entity)),
      velocity,
      spread,
      ballistic,
    });
  }
}

function placeOf(entity: Entity): Physics.Vec3 {
  const { position } = entity.getComponent<Transform3DComponent>(
    Transform3DComponent.componentName,
  );
  return [position[0], position[1], position[2]];
}
