import type { AnimatedModel } from '@animation/rig';
import type { MeshRenderComponent } from '@ecs/components/rendering/render/MeshRenderComponent';
import type { WuwaPreset } from '../formats/preset';

/** A part of a loaded model: the mesh instances its nodes carry. */
export interface WuwaModelPart {
  id: string;
  hideable: boolean;
  instances: readonly number[];
}

/**
 * The preset's parts on `model`, each with the mesh instances of its nodes. Hiding an instance
 * hides every pass drawn from it (outline, stencil, hair-through, face shadow), since each is a
 * draw of the same RenderData. A node the model lacks is reported and left out.
 */
export function wuwaParts(preset: WuwaPreset, model: AnimatedModel): WuwaModelPart[] {
  const byNode = new Map<string, number[]>();
  model.instances.forEach((instance, index) => {
    const name = model.nodes?.[instance.node]?.name;
    if (name === undefined) return;
    const list = byNode.get(name);
    if (list) list.push(index);
    else byNode.set(name, [index]);
  });
  if (!preset.parts)
    console.warn(`[wuwa] ${preset.character}: preset.json has no parts: re-cook it`);
  return (preset.parts ?? []).map((part) => {
    const instances: number[] = [];
    for (const node of part.nodes) {
      const found = byNode.get(node);
      if (found) instances.push(...found);
      else console.warn(`[wuwa] ${preset.character}: part ${part.id} names no mesh node ${node}`);
    }
    return { id: part.id, hideable: part.hideable, instances };
  });
}

/** Shows or hides a part on the entity drawing the model; a part that is not hideable refuses. */
export function setWuwaPartVisible(
  render: MeshRenderComponent,
  part: WuwaModelPart,
  visible: boolean,
): void {
  if (!visible && !part.hideable) throw new Error(`[wuwa] part ${part.id} cannot be hidden`);
  drawWuwaPart(render, part, visible);
}

/**
 * Draws a part or not, whether or not a viewer may hide it: a part an outfit mesh draws in its
 * place (wuwaReplacedParts) is off the carrier while that mesh shows, the face and eyes too.
 */
export function drawWuwaPart(render: MeshRenderComponent, part: WuwaModelPart, drawn: boolean) {
  for (const instance of part.instances) render.setInstanceVisible(instance, drawn);
}
