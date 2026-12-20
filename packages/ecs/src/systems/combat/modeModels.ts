import { StateSkillsComponent } from '../../components/combat/StateSkillsComponent';
import { AnimGraphComponent } from '../../components/rendering/AnimGraphComponent';
import { ModeModelsComponent } from '../../components/rendering/ModeModelsComponent';
import { MeshRenderComponent } from '../../components/rendering/render/MeshRenderComponent';
import type { Entity } from '../../core/ecs/Entity';
import type { World } from '../../core/ecs/World';

/**
 * Draws the character with `mode`'s model in place of its body, until what it returns is called;
 * undefined for a mode that has no model.
 */
export function drawMode(world: World, entity: Entity, mode: string): (() => void) | undefined {
  const looks = entity.tryGetComponent(ModeModelsComponent);
  if (!looks?.models.some((row) => row.mode === mode)) return undefined;
  looks.drawing.push(mode);
  showDrawn(world, entity, looks);
  return () => {
    const index = looks.drawing.indexOf(mode);
    if (index >= 0) looks.drawing.splice(index, 1);
    showDrawn(world, entity, looks);
  };
}

/**
 * Draws a character playing a clip by hand, in or out of control, with the model of the mode the
 * clip's skill has opened by the clip's time. Such a clip is no act of the character's, so no
 * combat state enters the mode; and it may play on past its skill's part, with the look it reached.
 * Read off the clip's time alone, so it holds wherever the playhead is put.
 */
export function stepShownMode(world: World, entity: Entity): void {
  const looks = entity.getComponent<ModeModelsComponent>(ModeModelsComponent.componentName);
  const mode = shownMode(entity, looks);
  if (mode === looks.shown) return;
  if (looks.shown !== undefined) looks.drawing.splice(looks.drawing.indexOf(looks.shown), 1);
  if (mode !== undefined) looks.drawing.push(mode);
  looks.shown = mode;
  showDrawn(world, entity, looks);
}

function shownMode(entity: Entity, looks: ModeModelsComponent): string | undefined {
  const playback = entity.tryGetComponent(AnimGraphComponent);
  const time = playback?.current?.time;
  if (!playback?.pick || time === undefined) return undefined;
  let mode: string | undefined;
  const parts = entity.tryGetComponent(StateSkillsComponent)?.byClip[playback.pick.clip] ?? [];
  for (const { skill, from, to, offset, speed } of parts) {
    if (time < from) continue;
    const reached = offset + (Math.min(time, to) - from) / speed;
    for (const opening of looks.openings.get(skill) ?? []) {
      if (opening.at >= offset && opening.at <= reached) mode = opening.mode;
    }
  }
  return mode;
}

function showDrawn(world: World, entity: Entity, looks: ModeModelsComponent): void {
  const drawn = new Set(
    looks.models.filter((row) => looks.drawing.includes(row.mode)).map((row) => row.entity),
  );
  for (const id of new Set(looks.models.map((row) => row.entity))) {
    const render = world.getEntityById(id)?.tryGetComponent(MeshRenderComponent);
    if (render) render.visible = drawn.has(id);
  }
  const body = entity.tryGetComponent(MeshRenderComponent);
  for (const instance of looks.body) body?.setInstanceVisible(instance, drawn.size === 0);
}
