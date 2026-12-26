import { SkillCastComponent } from '../../components/combat/SkillCastComponent';
import { AnimGraphComponent } from '../../components/rendering/AnimGraphComponent';
import { EntityRenderVfxComponent } from '../../components/rendering/EntityRenderVfxComponent';
import {
  type CastVisibility,
  ParameterToggleComponent,
} from '../../components/rendering/ParameterToggleComponent';
import { SkeletonComponent } from '../../components/rendering/SkeletonComponent';
import { SocketComponent } from '../../components/rendering/SocketComponent';
import { MeshRenderComponent } from '../../components/rendering/render/MeshRenderComponent';
import { SystemPriorities } from '../../constants/systemPriorities';
import type { Entity } from '../../core/ecs/Entity';
import { System } from '../../core/ecs/System';
import { sampleClipParameter } from '@animation/clip/parameters';
import { clipTimeAt } from '@animation/clip/pose';
import { clipTagged } from '@animation/clip/tags';
import { toggleDrawn, type ToggleEvent } from './parameterToggle';

/**
 * Runs every ParameterToggleComponent's state machine over its driver's clip play, sets the
 * entity's own visibility from it and plays its transition effects. While the driver casts a
 * skill whose timeline says whether the entity shows (`bySkill`), that says it. An entity the machine puts
 * away rests on its socket's stow place (SocketComponent.stow) where it has one. The machine
 * replays the clip at a fixed step from the clip itself, so a paused or sought clip shows the
 * state its play reaches. Drawn only once the driver has a pose, which whatever carries the
 * entity is placed by.
 */
export class ParameterToggleSystem extends System {
  constructor() {
    super('ParameterToggleSystem', SystemPriorities.PARAMETER_TOGGLE, 'render');
  }

  update(): void {
    for (const entity of this.world.getEntitiesWithComponents([
      ParameterToggleComponent,
      MeshRenderComponent,
    ])) {
      const toggle = entity.getComponent<ParameterToggleComponent>(
        ParameterToggleComponent.componentName,
      );
      const render = entity.getComponent<MeshRenderComponent>(MeshRenderComponent.componentName);
      const driver = this.world.getEntityById(toggle.driver);
      const skeleton = driver?.tryGetComponent(SkeletonComponent);
      const playing = driver?.tryGetComponent(AnimGraphComponent)?.current;
      if (!skeleton || !playing) {
        render.visible = false;
        continue;
      }
      const { clip, loop, speed } = playing;
      const ignored = clipTagged(clip, toggle.ignoredIn);
      const undriven = clipTagged(clip, toggle.shownUndrivenIn);
      const { timeline } = toggle;
      const { restarted, events } = timeline.update(
        {
          clip,
          elapsed: playing.elapsed,
          value: (played) =>
            ignored
              ? undefined
              : sampleClipParameter(
                  clip.parameters,
                  toggle.parameter,
                  clipTimeAt(clip, played * speed, loop),
                ),
          undriven,
        },
        toggle.disappearDuration,
        toggle.shownAtMost,
      );
      playTransitions(entity, toggle, restarted, events);
      const cast = driver?.tryGetComponent(SkillCastComponent);
      const said =
        cast?.skill === undefined
          ? undefined
          : castSays(toggle.bySkill.get(cast.skill), cast.elapsed);
      const wanted = said ?? (timeline.driven ? toggleDrawn(timeline.state) : undriven);
      // Put away where it has somewhere to rest (a weapon on the back), hidden where it has not;
      // a cast that hides it takes it out of the scene (an ultimate's own blade in its place), and
      // so does a clip it is absent in
      const socket = entity.tryGetComponent(SocketComponent);
      const absent = clipTagged(clip, toggle.absentIn);
      const stowed = !wanted && said === undefined && !absent && socket?.stow !== undefined;
      if (socket) socket.stowed = stowed;
      render.visible = toggle.enabled && skeleton.initialized && (wanted || stowed);
    }
  }
}

// The visibility the last entry a cast `elapsed` seconds in has reached sets; undefined before any
function castSays(
  entries: readonly CastVisibility[] | undefined,
  elapsed: number,
): boolean | undefined {
  let said: boolean | undefined;
  for (const entry of entries ?? []) if (entry.start <= elapsed) said = entry.visible;
  return said;
}

/**
 * The effect side of the machine (the prop's appear / disappear effects), on the machine's clock:
 * every transition stops both effect lists, then plays the one it names. A restarted machine drops
 * the calls it made before.
 */
function playTransitions(
  entity: Entity,
  toggle: ParameterToggleComponent,
  restarted: boolean,
  events: readonly ToggleEvent[],
): void {
  const vfx = entity.tryGetComponent(EntityRenderVfxComponent);
  if (!vfx) return;
  if (restarted) vfx.clear();
  vfx.elapsed = toggle.timeline.time;
  for (const { at, transition } of events) {
    for (const name of toggle.appear) vfx.stop(name, at);
    for (const name of toggle.disappear) vfx.stop(name, at);
    const play =
      transition.play === 'appear'
        ? toggle.appear
        : transition.play === 'disappear'
          ? toggle.disappear
          : [];
    for (const name of play) vfx.play(name, at);
  }
}
