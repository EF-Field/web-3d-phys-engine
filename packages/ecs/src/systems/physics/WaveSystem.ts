import { Physics } from '@physics';
import { WaveComponent, waveFront } from '../../components/physics/WaveComponent';
import { Transform3DComponent } from '../../components/physics/Transform3DComponent';
import { dealAction, WorldActionsComponent } from '../../components/physics/WorldActionsComponent';
import { SystemPriorities } from '../../constants/systemPriorities';
import { System } from '../../core/ecs/System';

// m: how high over the ground what lies on it reaches, for the ground's wave to throw it
const GROUND_REACH = 0.3;
// Of the ground's speed in its wave, the part it moves outward with, the rest up (a surface
// wave's ground goes round an upright ellipse, taller than it is long)
const OUTWARD = 0.3;

/**
 * Runs the waves on (WaveComponent), each frame: each ages, and one that has run its reach is
 * removed. A wave through the ground throws what rests on the ring of ground its front ran over
 * since the last frame, as fast as the ground moves in the wave there, partly away from where it
 * set off (a kick with a jolt): every place the front passes is in exactly one frame's ring, so it
 * is thrown once. A wave through the air blows its air out where its front is, which what the air
 * moves reads off the wave itself (PropActionSystem). Runs ahead of the impacts, so a wave set
 * off this frame first runs on the next.
 */
export class WaveSystem extends System {
  static readonly systemName = 'WaveSystem';

  constructor() {
    super(WaveSystem.systemName, SystemPriorities.WAVES, 'render');
  }

  update(deltaTime: number): void {
    if (!(deltaTime > 0)) return;
    const out = this.world
      .getEntitiesWithComponents([WorldActionsComponent])[0]
      ?.tryGetComponent(WorldActionsComponent);
    for (const entity of this.world.getEntitiesWithComponents([
      WaveComponent,
      Transform3DComponent,
    ])) {
      const wave = entity.getComponent<WaveComponent>(WaveComponent.componentName);
      const from = waveFront(wave);
      wave.age += deltaTime;
      const to = Math.min(waveFront(wave), wave.reach);
      if (out && wave.medium === 'ground' && to > from) {
        const center = entity
          .getComponent<Transform3DComponent>(Transform3DComponent.componentName)
          .getPosition();
        const speed = Physics.Wave.speedAt(wave.energy, (from + to) / 2, wave.law);
        dealAction(out, {
          kind: 'kick',
          shape: ringOver(center, from, to, out.unit),
          velocity: [0, speed, 0],
          spread: 0,
          ballistic: false,
          jolt: { outward: OUTWARD, center: [center[0], center[1], center[2]] },
        });
      }
      if (to >= wave.reach) this.world.removeEntity(entity);
    }
  }
}

// The ring of ground between `inner` and `outer` m about `center` (world units), up to what
// rests on it, in world units
function ringOver(
  center: ArrayLike<number>,
  inner: number,
  outer: number,
  unit: number,
): Physics.Volume.Compound {
  return {
    kind: 'compound',
    at: [center[0], center[1], center[2]],
    rotation: [0, 0, 0, 1],
    parts: [
      {
        at: [0, (-GROUND_REACH / 2) * unit, 0],
        rotation: [0, 0, 0, 1],
        solid: {
          kind: 'sector',
          radius: outer * unit,
          inner: inner * unit,
          height: 1.5 * GROUND_REACH * unit,
        },
      },
    ],
  };
}
