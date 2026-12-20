import { SkillCastComponent } from '../../components/combat/SkillCastComponent';
import {
  type TimeDilationInstance,
  TimeDilationComponent,
} from '../../components/combat/TimeDilationComponent';
import { AnimGraphComponent } from '../../components/rendering/AnimGraphComponent';
import { VisibilityParentComponent } from '../../components/rendering/VisibilityParentComponent';
import { SystemPriorities } from '../../constants/systemPriorities';
import type { Entity } from '../../core/ecs/Entity';
import { System } from '../../core/ecs/System';
import type { World } from '../../core/ecs/World';

/**
 * Starts the time dilations the casts' timelines reach (TimeDilationComponent), ages them on
 * undilated time and resolves each host's time scale for the frame: the latest global one
 * running anywhere, unless it spares this host, times the latest of the host's own. Where the
 * game ranks dilations by a priority table the export does not carry, the latest started wins.
 */
export class TimeDilationSystem extends System {
  // Undilated seconds since the system started, to order the instances by start
  private now = 0;

  constructor() {
    super('TimeDilationSystem', SystemPriorities.TIME_DILATION, 'render');
  }

  update(deltaTime: number): void {
    this.now += deltaTime;
    const hosts = this.world.getEntitiesWithComponents([TimeDilationComponent, SkillCastComponent]);
    let global: { instance: TimeDilationInstance; caster: string } | undefined;
    for (const entity of hosts) {
      const dilation = entity.getComponent<TimeDilationComponent>(
        TimeDilationComponent.componentName,
      );
      const cast = entity.getComponent<SkillCastComponent>(SkillCastComponent.componentName);
      for (const instance of dilation.instances) instance.elapsed += deltaTime;
      dilation.instances = dilation.instances.filter((instance) => runs(instance, cast));
      this.start(dilation, cast);
      for (const instance of dilation.instances) {
        if (instance.window.layer !== 'global') continue;
        if (!global || instance.started >= global.instance.started) {
          global = { instance, caster: entity.id };
        }
      }
    }
    for (const entity of hosts) {
      const dilation = entity.getComponent<TimeDilationComponent>(
        TimeDilationComponent.componentName,
      );
      let own: TimeDilationInstance | undefined;
      for (const instance of dilation.instances) {
        if (instance.window.layer === 'self' && (!own || instance.started >= own.started)) {
          own = instance;
        }
      }
      const spared = global?.instance.window.sparesCaster && global.caster === entity.id;
      dilation.scale =
        (global && !spared ? scaleOf(global.instance) : 1) * (own ? scaleOf(own) : 1);
    }
  }

  // The dilations whose start the cast passed since the timeline was last read
  private start(dilation: TimeDilationComponent, cast: SkillCastComponent): void {
    if (cast.skill === undefined) return;
    const from = cast.cast === dilation.readCast ? dilation.readElapsed : -Infinity;
    dilation.readCast = cast.cast;
    dilation.readElapsed = cast.elapsed;
    for (const window of dilation.bySkill.get(cast.skill) ?? []) {
      if (window.start <= from || window.start > cast.elapsed || cast.skipped(window.start))
        continue;
      dilation.instances.push({ window, cast: cast.cast, elapsed: 0, started: this.now });
    }
  }
}

// Whether an instance still runs: its duration not out, or its action's window not left
function runs(instance: TimeDilationInstance, cast: SkillCastComponent): boolean {
  const { window } = instance;
  if (window.finishesWithAction) {
    return cast.cast === instance.cast && cast.skill !== undefined && cast.elapsed < window.end;
  }
  return instance.elapsed < window.duration;
}

function scaleOf({ window, elapsed }: TimeDilationInstance): number {
  const progress = window.duration > 0 ? Math.min(1, Math.max(0, elapsed / window.duration)) : 1;
  return Math.max(0, window.curve(progress));
}

/**
 * The scale an entity's time runs at this frame: that of the host it is drawn with
 * (VisibilityParentComponent), up the chain, that has a TimeDilationComponent; 1 for one with
 * none. What hangs on a host playing a clip by hand also keeps that playback's pace: it holds
 * while the clip is paused and runs at the clip's speed.
 */
export function entityTimeScale(world: World, entity: Entity): number {
  let pace = 1;
  for (let current: Entity | undefined = entity; current;) {
    const playback = current === entity ? undefined : current.tryGetComponent(AnimGraphComponent);
    if (playback?.pick) pace *= playback.playing ? playback.speed : 0;
    const dilation = current.tryGetComponent(TimeDilationComponent);
    if (dilation) return dilation.scale * pace;
    const link = current.tryGetComponent(VisibilityParentComponent);
    if (!link) return pace;
    current = world.getEntityById(link.parent);
  }
  return pace;
}
